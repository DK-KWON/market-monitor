"""수집 파이프라인 진입점.

    python collector/run.py                 # auto: 현재 시각으로 슬롯 결정
    python collector/run.py --slot close    # 장 마감: 일별 데이터 갱신 + 브리핑
    python collector/run.py --slot mid      # 장중 브리핑만
    python collector/run.py --slot pre      # 장전: 매크로 갱신 + 브리핑
    python collector/run.py --demo          # 가짜 데이터로 사이트 미리보기

슬롯 (KST): pre < 09:00 ≤ mid < 15:40 ≤ close
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build  # noqa: E402
import sources  # noqa: E402
from common import OUT, ROOT, STORE, env, log, now_kst, read_json, write_json  # noqa: E402

BRIEF_HISTORY = 60


def pick_slot() -> str:
    t = now_kst()
    hm = t.hour * 100 + t.minute
    return "pre" if hm < 900 else "mid" if hm < 1540 else "close"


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
    if not sectors.get("map") or sectors.get("asof", "")[:6] != today[:6] or now_kst().weekday() == 0:
        try:
            sectors = {"asof": today, "map": sources.wics_sectors(panel["close"].index.max().strftime("%Y%m%d"))}
            write_json("_wics.json", sectors)
        except Exception as e:  # noqa: BLE001
            log(f"WICS 실패 → 이전 분류 사용: {e}")

    stocks = build.build_stocks(panel, info, sectors.get("map", {}))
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
    log(f"일별 데이터 완료: {len(stocks)}종목, 기준일 {asof}")


def run_brief(slot: str):
    market, sector = read_json("market.json"), read_json("sector.json", {})
    if not market:
        log("market.json 없음 → 브리핑 건너뜀 (먼저 close 슬롯을 한 번 실행하세요)")
        return
    live = sources.kis_indices() if slot != "pre" else {}
    ctx = build.brief_context(market, sector, read_json("macro.json", {}), live)
    news = sources.naver_news()
    b = __import__("brief").generate(slot, ctx, news)
    if not b:
        return
    hist = read_json("briefs.json", {"items": []})
    hist["items"] = ([b] + hist.get("items", []))[:BRIEF_HISTORY]
    write_json("briefs.json", hist)
    log(f"브리핑 저장: {b.get('headline')}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--slot", choices=["auto", "pre", "mid", "close"], default="auto")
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
        if env("ANTHROPIC_API_KEY"):
            run_brief(slot)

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
