"""수집 파이프라인 진입점.

    python collector/run.py                 # auto: 현재 시각으로 슬롯 결정
    python collector/run.py --slot close    # 장 마감: 일별 데이터 + 매크로 갱신
    python collector/run.py --slot pre      # 장전: 매크로 갱신 (밤사이 미국 지표)
    python collector/run.py --demo          # 가짜 데이터로 사이트 미리보기

슬롯 (KST): 15:40 이전이면 pre, 이후면 close
"""
from __future__ import annotations

import argparse
from datetime import timedelta
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import backtest  # noqa: E402
import build  # noqa: E402
import econ_calendar  # noqa: E402
import flows  # noqa: E402
import events  # noqa: E402
import fundamentals  # noqa: E402
import profiles  # noqa: E402
import rotation  # noqa: E402
import shorts  # noqa: E402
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


def krx_diag() -> None:
    """KRX 로그인 응답을 직접 받아 상태만 기록 (비밀번호는 남기지 않음). 로그인 실패 원인 확인용."""
    import os
    import requests
    try:
        from pykrx.website.comm import auth
        s = requests.Session()
        auth.warmup_krx_session(s)
        r = s.post(auth.LOGIN_URL, data={"mbrNm": "", "telNo": "", "di": "", "certType": "", "mbrId": os.getenv("KRX_ID", ""), "pw": os.getenv("KRX_PW", "")},
                   headers={"User-Agent": auth.USER_AGENT, "Referer": auth.LOGIN_PAGE}, timeout=15)
        body = " ".join(r.text.split())[:300]
        log(f"KRX 로그인 응답: HTTP {r.status_code} · {r.headers.get('content-type')} · 최종 주소 {r.url} · 본문 {body!r}")
    except Exception as e:  # noqa: BLE001
        log(f"KRX 진단 실패: {e}")


def run_daily_retry(today: str, tries: int = 3, wait: int = 240) -> None:
    """KRX 로그인이 잠깐 HTML 을 돌려주는 경우가 있어 몇 분 간격으로 다시 시도한다."""
    import time
    for k in range(tries):
        try:
            return run_daily(today)
        except Exception as e:  # noqa: BLE001
            msg = f"{type(e).__name__}: {e}"
            if "JSONDecodeError" not in msg and "Expecting value" not in msg or k == tries - 1:
                if "Expecting value" in msg:
                    krx_diag()
                raise
            log(f"국내 마감 {k + 1}회째 실패({msg}) → {wait // 60}분 뒤 다시 시도")
            krx_diag()
            try:
                from pykrx.website.comm import auth
                auth.set_auth_session(None)
            except Exception:  # noqa: BLE001
                pass
            time.sleep(wait)


def refresh_macro():
    macro = {**sources.ecos(), **sources.fred()}
    if macro:
        write_json("macro.json", macro)
    return macro or read_json("macro.json", {})


def run_calendar():
    """경제·시장 일정 → calendar.json. 매크로 뒤에 돌아야 직전 값을 붙일 수 있다."""
    cal = econ_calendar.build()
    if cal["events"]:
        write_json("calendar.json", cal)


def write_charts(charts: dict, market: str = "KR", folder: str = "charts", only: set | None = None) -> None:
    """data/{folder}/{code}.json — 같은 시장에서 빠진 종목(상장폐지·지수 제외) 파일은 지운다.
    국내 코드는 숫자로, 미국 티커는 영문자로 시작한다. only 가 있으면 그 종목만 다시 쓴다."""
    d = OUT / folder
    d.mkdir(parents=True, exist_ok=True)
    for f in d.glob("*.json"):
        same = f.stem[:1].isalpha() == (market == "US")
        if same and f.stem not in charts:
            f.unlink()
    n = 0
    for code, row in charts.items():
        if only is not None and code not in only and (d / f"{code}.json").exists():
            continue
        write_json(f"{folder}/{code}.json", row)
        n += 1
    log(f"{folder}: {market} {n}개 저장")


def arch_targets(market: str, first_date: str, codes: list[str], events: list[dict] | None = None) -> set | None:
    """과거 차트 파일을 다시 쓸 종목. None = 전부.
    월요일, 패널 시작일이 바뀌었을 때(과거 백필), 파일이 없는 종목, 최근 10일 안에 분할·병합이 있었던 종목."""
    meta = read_json("_arch.json", {})
    if now_kst().weekday() == 0 or meta.get(market) != first_date:
        meta[market] = first_date
        write_json("_arch.json", meta)
        return None
    recent = (now_kst() - timedelta(days=10)).strftime("%Y-%m-%d")
    return {e["code"] for e in (events or []) if e["date"] >= recent}


def run_backfill():
    """국내 패널 과거 백필 (장전 슬롯에서 조금씩)."""
    if not (env("KRX_ID") and env("KRX_PW")):
        return
    try:
        panel = sources.load_panel()
        panel, n = sources.backfill_old(panel)
        if n:
            sources.save_panel(panel)
            log(f"과거 백필 {n}거래일 추가 → 패널 {len(panel['close'])}거래일")
    except Exception as e:  # noqa: BLE001
        log(f"과거 백필 실패: {e}")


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

    # 수급(외국인·기관 순매수): 빠진 날만 KRX 에서 채움
    fl = {}
    try:
        fl = flows.update(flows.load(), panel["close"].index)
        flows.save(fl)
    except Exception as e:  # noqa: BLE001
        log(f"수급 수집 실패: {e}")
    sh = {}
    try:
        sh = shorts.update(shorts.load(), panel["close"].index)
        shorts.save(sh)
    except Exception as e:  # noqa: BLE001
        log(f"공매도 수집 실패: {e}")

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

    # 기업 정보: KRX 밸류(매일) + DART 분기 실적·재무(캐시)
    val, fin = {}, {}
    try:
        val = fundamentals.krx_valuation(panel["close"].index.max().strftime("%Y%m%d"))
        log(f"KRX 밸류: {len(val)}종목")
    except Exception as e:  # noqa: BLE001
        log(f"KRX 밸류 실패: {e}")
    try:
        fin = fundamentals.dart_financials([r["c"] for r in stocks])
    except Exception as e:  # noqa: BLE001
        log(f"DART 실패: {e}")
    apply_valuation(stocks, val, fin, panel["mcap"])
    try:
        index_hist = sources.krx_index_history()
    except Exception as e:  # noqa: BLE001
        log(f"지수 이력 실패 → 이전 값 사용: {e}")
        index_hist = (read_json("market.json", {}) or {}).get("index", {})
    market = build.build_market(stocks, index_hist)
    asof = panel["close"].index.max().strftime("%Y-%m-%d")
    for obj in (market, sector):
        obj["asof"] = asof
    try:
        sector["rotation"] = rotation.kr(clean["close"], clean["mcap"], sectors.get("map", {}))
    except Exception as e:  # noqa: BLE001
        log(f"업종 순환 실패: {e}")
    rot_per = {}
    try:
        lv, bench = rotation._kr_levels(clean["close"], clean["mcap"], sectors.get("map", {}))
        rot_page, rot_per = rotation.members(clean["close"], bench, lv, sectors.get("map", {}), {r["c"]: r.get("cap") for r in stocks},
                                             {r["c"]: r["n"] for r in stocks}, [r["c"] for r in stocks])
        write_json("rotation_stocks.json", rot_page)
    except Exception as e:  # noqa: BLE001
        log(f"종목 순환 실패: {e}")
    sim = {}
    try:
        sim = rotation.similar(clean["close"], [r["c"] for r in stocks], [r["c"] for r in stocks if (r.get("val20") or 0) >= MIN_VAL20])
        log(f"닮은 종목: {len(sim)}종목")
    except Exception as e:  # noqa: BLE001
        log(f"닮은 종목 실패: {e}")
    try:
        import detect
        f_ = (adj / panel["close"]).reindex(columns=keep)
        sg, lv = detect.build(clean["close"], None if panel["high"].empty else panel["high"].reindex(columns=keep) * f_,
                              None if panel["low"].empty else panel["low"].reindex(columns=keep) * f_, stocks, "KR", MIN_VAL20)
        for r in stocks:
            if r["c"] in lv:
                r.update(lv[r["c"]])
        write_json("signals.json", sg)
        log(f"기술 신호: {len(sg['rows'])}건")
    except Exception as e:  # noqa: BLE001
        log(f"기술 신호 실패: {e}")
    write_json("stocks.json", {"asof": asof, "rows": stocks})
    write_json("sector.json", sector)
    write_json("market.json", market)
    regime = signals.build_regime(clean["close"], index_hist)
    if regime:
        write_json("regime.json", regime)
    fac = (adj / panel["close"]).reindex(columns=keep)
    vcp = signals.build_vcp(clean["close"], clean["value"], stocks,
                            high=None if panel["high"].empty else panel["high"].reindex(columns=keep) * fac,
                            low=None if panel["low"].empty else panel["low"].reindex(columns=keep) * fac, min_val20=MIN_VAL20)
    write_json("vcp.json", vcp)
    try:
        import setups
        su = setups.build(clean["close"], None if panel["high"].empty else panel["high"].reindex(columns=keep) * fac,
                          None if panel["low"].empty else panel["low"].reindex(columns=keep) * fac, clean["value"], stocks, "KR", MIN_VAL20)
        if su:
            write_json("setups.json", su)
            log(f"진입 자리: 예상 진입 {len(su['anticip'])} · 눌림 반전 {len(su['pullback'])} · 초기 전환 {su['early_total']} · 과열 {su['heat_n']}")
    except Exception as e:  # noqa: BLE001
        log(f"진입 자리 실패: {e}")
    flow_per = {}
    try:
        if fl:
            flow_out, flow_per = flows.build(fl, stocks)
            if flow_out:
                write_json("flows.json", flow_out)
                log(f"수급: {flow_out['days']}거래일, 기준일 {flow_out['asof']}")
    except Exception as e:  # noqa: BLE001
        log(f"수급 집계 실패: {e}")
    short_per = {}
    try:
        if sh:
            short_out, short_per = shorts.build(sh, stocks, MIN_VAL20)
            if short_out:
                write_json("shorts.json", short_out)
                log(f"공매도: 기준일 {short_out['asof']} (잔고 {short_out['asof_bal']})")
    except Exception as e:  # noqa: BLE001
        log(f"공매도 집계 실패: {e}")
    write_strategies("strategy.json", clean["close"], clean["value"], stocks, fin, MIN_VAL20 * 1e8, MIN_VAL20)
    charts = signals.build_charts(panel, adj, [r["c"] for r in stocks])
    sc = company_scores(stocks, fin)
    for code, row in charts.items():
        if code in fin or code in val:
            row["fin"] = {**fin.get(code, {}), "val": val.get(code, {}), **sc.get(code, {})}
        if code in flow_per:
            row["flow"] = flow_per[code]
        if code in short_per:
            row["short"] = short_per[code]
        if code in rot_per:
            row["rrg"] = rot_per[code]
        if code in sim:
            row["peers"] = [{"c": pc, "r": rr, **({"q": rot_per[pc]["mkt"]} if "mkt" in rot_per.get(pc, {}) else {})} for pc, rr in sim[code]]
    try:
        prof = profiles.kr_profiles([r["c"] for r in stocks])
        reps = read_json("_profile_kr_reports.json", {})
        for code, row in charts.items():
            pr = profiles.kr_row(code, prof, reps)
            if pr:
                row["profile"] = pr
    except Exception as e:  # noqa: BLE001
        log(f"국내 기업 소개 실패: {e}")
    write_charts(charts, "KR")
    try:
        bt = backtest.build(clean["close"], clean["value"], MIN_VAL20, 1e8, names)
        if bt:
            write_json("bt_kr.json", bt)
            log(f"백테스트 스냅샷: {len(bt['months'])}개월")
    except Exception as e:  # noqa: BLE001
        log(f"백테스트 스냅샷 실패: {e}")
    arch = signals.build_charts(panel, adj, [r["c"] for r in stocks], part="arch")
    write_charts(arch, "KR", "charts_arch", arch_targets("KR", adj.index[0].strftime("%Y-%m-%d"), list(arch), events))
    log(f"시장 국면 {regime.get('score')} / {regime.get('exposure', {}).get('label')}, VCP 후보 {len(vcp['rows'])}종목")
    log(f"일별 데이터 완료: {len(stocks)}종목, 기준일 {asof}")


def apply_valuation(stocks, val, fin, mcap):
    """PER·PBR 을 최근 4분기 실적 기준으로 다시 계산한다.
    KRX 가 주는 PER·PBR 은 '직전 사업연도' EPS·BPS 기준이라, 올해 이익이 크게 바뀐 회사는 실제와 크게 어긋난다
    (예: 이익이 몇 배로 늘면 PER 이 실제보다 몇 배 높게 나옴).
    시총은 보통주 + 우선주를 합친 값, 이익·자본은 DART 연결 기준(비지배지분 포함)이라 근사치다."""
    last = mcap.iloc[-1].dropna() / 1e8                       # 억원
    total = last.groupby(last.index.str[:5]).sum()            # 같은 회사의 보통주·우선주 합
    n_ttm = 0
    for r in stocks:
        code = r["c"]
        v = val.setdefault(code, {})
        v["per_krx"], v["pbr_krx"] = v.get("per"), v.get("pbr")
        f = fin.get(code) or {}
        cap = float(total.get(code[:5], r.get("cap") or 0)) or None
        ni = [x for x in (f.get("ni") or [])[-4:] if x is not None]
        eq = f.get("equity")
        if cap and len(ni) == 4:
            ttm = sum(ni)
            v["per"] = round(cap / ttm, 1) if ttm > 0 else None    # 적자면 PER 없음
            v["loss"] = ttm <= 0
            v["basis"] = "ttm"
            n_ttm += 1
        if cap and eq and eq > 0:
            v["pbr"] = round(cap / eq, 2)
        r.update({"per": v.get("per"), "pbr": v.get("pbr"), "div": v.get("div")})
    log(f"PER·PBR 최근 4분기 기준 재계산: {n_ttm}종목")


MIN_VAL20 = 10   # 국내 유동성 기준: 20일 평균 거래대금 10억원 이상


def company_scores(stocks, fin):
    """기업 한눈에 점수 + 업종 중간값 (실패해도 나머지에 영향 없음)."""
    try:
        import scores
        return scores.build(stocks, fin)
    except Exception as e:  # noqa: BLE001
        log(f"기업 점수 실패: {e}")
        return {}


def write_strategies(name, close, value, stocks, fin, min_val, min_val20):
    """추가 스크린 + 전략 성적표 (실패해도 나머지에 영향 없음)."""
    try:
        import strategies
        out = {"asof": close.index.max().strftime("%Y-%m-%d"),
               "score": strategies.scorecard(close, value, min_val),
               **strategies.screens(close, value, stocks, min_val),
               "accel": strategies.earnings_accel(stocks, fin, min_val20),
               "similar": strategies.similar(close, value, min_val)}
        write_json(name, out)
        log(f"{name}: 모멘텀 {len(out['momentum'])} · 저변동성 {len(out['lowvol'])} · 실적 가속 {len(out['accel'])} · 성적표 {len(out['score'].get('rows', []))}개 전략")
    except Exception as e:  # noqa: BLE001
        import traceback
        log(f"{name} 실패: {e}\n{traceback.format_exc()[-600:]}")


def run_us():
    """미국 시장 (실패해도 국내 데이터에는 영향 없음)."""
    try:
        import us
        res = us.build(signals, build, write_strategies, company_scores)
        if res:
            write_charts(res["charts"], "US")
            first = min((r["d"][0] for r in res["arch"].values() if r.get("d")), default="")
            write_charts(res["arch"], "US", "charts_arch", arch_targets("US", first, list(res["arch"])))
    except Exception as e:  # noqa: BLE001
        import traceback
        log(f"미국 시장 실패: {e}\n{traceback.format_exc()[-800:]}")


def run_events():
    """공시(국내)·실적 일정(미국) → events.json. 실패해도 나머지는 계속."""
    kr = {r["c"] for r in (read_json("stocks.json", {}) or {}).get("rows", [])}
    us_ = {r["c"] for r in (read_json("us_stocks.json", {}) or {}).get("rows", [])}
    out = {"asof": now_kst().strftime("%Y-%m-%d %H:%M"), "kr": [], "us": []}
    try:
        out["kr"] = events.kr_disclosures(kr)
    except Exception as e:  # noqa: BLE001
        log(f"공시 실패: {e}")
    try:
        out["us"] = events.us_earnings(us_)
    except Exception as e:  # noqa: BLE001
        log(f"미국 실적 일정 실패: {e}")
    if out["kr"] or out["us"]:
        write_json("events.json", out)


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
    # 장전(pre)은 오늘 시세가 아직 없어 pykrx 로 영업일을 판단할 수 없다(늘 '휴장'으로 나옴).
    # 장전 수집(미국·매크로·백필·공시)은 국내 휴장일에 돌아도 해가 없으니 주말만 거른다.
    if not a.force and (now_kst().weekday() >= 5 if slot == "pre" else not is_trading_day(today)):
        log("휴장일 → 종료")
    else:
        # 한 부분이 실패해도(예: KRX 로그인 서버 장애) 나머지는 계속하고 마지막에 실패로 알린다
        failed = []

        def step(name, fn, *args):
            try:
                fn(*args)
            except BaseException as e:  # noqa: BLE001  (SystemExit 포함)
                log(f"!! {name} 실패: {type(e).__name__}: {e}")
                failed.append(name)

        if slot in ("pre", "close"):
            step("매크로", refresh_macro)
            step("일정", run_calendar)
            step("미국", run_us)
        if slot == "pre":
            step("과거 백필", run_backfill)
        if slot == "close":
            step("국내 마감", run_daily_retry, today)
        if slot in ("pre", "close"):
            step("공시·실적 일정", run_events)
        if failed:
            write_json("meta.json", {"generated": now_kst().strftime("%Y-%m-%d %H:%M"), "slot": slot, "failed": failed})
            publish()
            raise SystemExit(f"일부 실패: {', '.join(failed)}")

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
