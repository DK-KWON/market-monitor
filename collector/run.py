"""수집 파이프라인 진입점.

    python collector/run.py                 # auto: 현재 시각으로 슬롯 결정
    python collector/run.py --slot close    # 장 마감: 일별 데이터 + 매크로 갱신
    python collector/run.py --slot pre      # 장전: 매크로 갱신 (밤사이 미국 지표)
    python collector/run.py --demo          # 가짜 데이터로 사이트 미리보기

슬롯 (KST): 15:40 이전이면 pre, 이후면 close
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build  # noqa: E402
import signals  # noqa: E402
import sources  # noqa: E402
from common import OUT, ROOT, STORE, env, log, now_kst, read_json, write_json  # noqa: E402

def pick_slot() -> str:
    t = now_kst()
    hm = t.hour * 100 + t.minute
    return "pre" if hm < 1540 else "close"


def is_trading_day(today: str) -> bool:
    if now_kst().weekday() >= 5:
        return False
    try:
        from pykrx import stock
        return stock.get_nearest_business_day_in_a_week(today, prev=True) == today
    except Exception as e:  # noqa: BLE001
        log(f"영업일 확인 실패 → 영업일로 간주: {e}")
        return True


def refresh_macro():
    macro = {**sources.ecos(), **sources.fred()}
    if macro:
        write_json("macro.json", macro)
    return macro or read_json("macro.json", {})


def write_charts(charts: dict) -> None:
    """data/charts/{code}.json — 상장폐지 등으로 빠진 종목 파일은 지운다."""
    d = OUT / "charts"
    d.mkdir(parents=True, exist_ok=True)
    for f in d.glob("*.json"):
        if f.stem not in charts:
            f.unlink()
    for code, row in charts.items():
        write_json(f"charts/{code}.json", row)
    log(f"종목 차트 {len(charts)}개 저장")


def run_daily(today: str):
    if not (env("KRX_ID") and env("KRX_PW")):
        raise SystemExit("KRX_ID / KRX_PW 가 없습니다. pykrx 는 KRX 로그인이 필요합니다 (README 참고).")
    panel = sources.load_panel()
    info_prev = read_json("_info.json", {})
    panel, info = sources.update_panel(panel, today, known_names=info_prev.get("names"))
    if panel["close"].empty:
        raise SystemExit("패널이 비어 있음: KRX 로그인(KRX_ID/KRX_PW)을 확인하세요.")
    if not info["markets"]:  # 새 날짜가 없으면 이전 정보 재사용
        info = info_prev
    write_json("_info.json", info)
    sources.save_panel(panel)

    sectors = read_json("_wics.json", {})
    if len(sectors.get("map") or {}) < 100 or sectors.get("asof", "")[:6] != today[:6] or now_kst().weekday() == 0:
        try:
            sectors = {"asof": today, "map": sources.wics_sectors(panel["close"].index.max().strftime("%Y%m%d"))}
            write_json("_wics.json", sectors)
        except Exception as e:  # noqa: BLE001
            log(f"WICS 실패 → 이전 분류 사용: {e}")

    # 수정주가 보정 + 보통주만
    adj, events = signals.adjust_close(panel["close"], panel["mcap"])
    if events:
        log(f"수정주가 보정: {len(events)}건 (예: {events[-1]})")
    write_json("_events.json", events)
    names = info.get("names", {})
    keep = [c for c in adj.columns if signals.is_common(c, names.get(c, ""))]
    log(f"보통주 필터: {adj.shape[1]} → {len(keep)}종목")
    clean = {"close": adj[keep], "value": panel["value"].reindex(columns=keep), "mcap": panel["mcap"].reindex(columns=keep)}

    stocks = build.build_stocks(clean, info, sectors.get("map", {}))
    sector = build.build_sectors(stocks)
    try:
        index_hist = sources.krx_index_history()
    except Exception as e:  # noqa: BLE001
        log(f"지수 이력 실패 → 이전 값 사용: {e}")
        index_hist = (read_json("market.json", {}) or {}).get("index", {})
    market = build.build_market(stocks, index_hist)
    asof = panel["close"].index.max().strftime("%Y-%m-%d")
    for obj in (market, sector):
        obj["asof"] = asof
    write_json("stocks.json", {"asof": asof, "rows": stocks})
    write_json("sector.json", sector)
    write_json("market.json", market)
    regime = signals.build_regime(clean["close"], index_hist)
    if regime:
        write_json("regime.json", regime)
    vcp = signals.build_vcp(clean["close"], clean["value"], stocks)
    write_json("vcp.json", vcp)
    write_charts(signals.build_charts(panel, adj, [r["c"] for r in stocks]))
    log(f"시장 국면 {regime.get('score')} / {regime.get('exposure', {}).get('label')}, VCP 후보 {len(vcp['rows'])}종목")
    log(f"일별 데이터 완료: {len(stocks)}종목, 기준일 {asof}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--slot", choices=["auto", "pre", "close"], default="auto")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--force", action="store_true", help="휴장일에도 실행")
    a = ap.parse_args()

    if a.demo:
        import demo
        demo.run()
        publish()
        return

    slot = pick_slot() if a.slot == "auto" else a.slot
    today = now_kst().strftime("%Y%m%d")
    log(f"슬롯={slot}, 오늘={today}, STORE={STORE}")
    if not a.force and not is_trading_day(today):
        log("휴장일 → 종료")
    else:
        if slot in ("pre", "close"):
            refresh_macro()
        if slot == "close":
            run_daily(today)

    write_json("meta.json", {"generated": now_kst().strftime("%Y-%m-%d %H:%M"), "slot": slot})
    publish()


def publish():
    """store/out → site/data 복사 (로컬 미리보기·배포 공통)."""
    import shutil
    dst = ROOT / "site" / "data"
    dst.mkdir(parents=True, exist_ok=True)
    if OUT.exists():
        shutil.copytree(OUT, dst, dirs_exist_ok=True)


if __name__ == "__main__":
    main()
