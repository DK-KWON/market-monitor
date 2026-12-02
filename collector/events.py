"""공시·실적 일정.

- 국내: OpenDART 공시 목록(list.json). 주요사항보고(B)·거래소공시(I) 중 투자에 영향이 큰 것만 분류해 최근 45일 보관.
- 미국: 나스닥 실적 캘린더. 앞으로 21일(미국 날짜) 동안 우리 종목의 실적 발표일.
캐시: cache/_dart_list.json (접수번호별), 결과: out/events.json
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

import requests

from common import env, log, now_kst, read_json, write_json

DART = "https://opendart.fss.or.kr/api"
KEEP_DAYS = 45
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36"}

# (분류, 공시명에 들어가는 말, 성격: + 호재 경향 / - 악재 경향 / 0 중립)
RULES = [
    ("실적", ("영업(잠정)실적", "잠정)실적"), "0"),
    ("자사주 소각", ("주식소각결정",), "+"),
    ("자사주 매입", ("자기주식취득결정", "자기주식취득신탁계약체결결정"), "+"),
    ("자사주 처분", ("자기주식처분결정",), "-"),
    ("유상증자", ("유상증자결정",), "-"),
    ("무상증자", ("무상증자결정",), "+"),
    ("전환사채", ("전환사채권발행결정", "신주인수권부사채권발행결정", "교환사채권발행결정"), "-"),
    ("공급계약", ("단일판매ㆍ공급계약체결", "단일판매·공급계약체결"), "+"),
    ("배당", ("현금ㆍ현물배당결정", "현금·현물배당결정", "분기배당결정", "중간배당결정"), "+"),
    ("밸류업", ("기업가치제고계획",), "+"),
    ("최대주주 변경", ("최대주주변경",), "0"),
    ("합병·분할", ("회사합병결정", "회사분할결정", "회사분할합병결정"), "0"),
    ("지분 취득", ("타법인주식및출자증권취득결정",), "0"),
    ("소송", ("소송등의제기", "소송등의판결"), "-"),
    ("거래정지", ("매매거래정지",), "-"),
]


def _cat(title: str):
    t = title.replace(" ", "")
    if "정정" in t[:6] or "기재정정" in t:
        fix = True
    else:
        fix = False
    for cat, keys, tone in RULES:
        if any(k.replace(" ", "") in t for k in keys):
            return cat, tone, fix
    return None, None, fix


def _dart_day(key: str, day: str) -> list[dict]:
    out = []
    for ty in ("A", "B", "I"):     # A 정기공시(사업·분기보고서), B 주요사항, I 거래소공시
        page = 1
        while True:
            r = requests.get(f"{DART}/list.json", params={"crtfc_key": key, "bgn_de": day, "end_de": day, "pblntf_ty": ty,
                                                          "page_no": page, "page_count": 100}, timeout=30).json()
            if r.get("status") not in ("000",):
                break
            out += r.get("list", [])
            if page >= int(r.get("total_page", 1)):
                break
            page += 1
            time.sleep(0.15)
    return out


def kr_disclosures(codes: set[str]) -> list[dict]:
    key = env("OPENDART_API_KEY")
    if not key:
        log("OPENDART_API_KEY 없음 → 공시 건너뜀")
        return []
    cache = read_json("_dart_list.json", {})
    items: dict = cache.get("items", {})
    done: dict = cache.get("days2", {})      # days2: 정기공시(A)까지 받는 방식으로 바뀐 뒤 다시 한 바퀴
    today = now_kst()
    days = [(today - timedelta(days=i)).strftime("%Y%m%d") for i in range(KEEP_DAYS)]
    # 오늘·어제·그제는 늘 다시, 나머지는 안 받은 날만 (처음 실행이면 최대 45일)
    todo = [d for d in days if d >= days[2] or d not in done]
    n = 0
    periodic = []
    for d in todo:
        if datetime.strptime(d, "%Y%m%d").weekday() >= 5:
            done[d] = 1
            continue
        try:
            rows = _dart_day(key, d)
        except Exception as e:  # noqa: BLE001
            log(f"  DART 공시 {d} 실패: {e}")
            continue
        periodic += [x for x in rows if "보고서" in (x.get("report_nm") or "")]
        for x in rows:
            sc = (x.get("stock_code") or "").strip()
            if not sc:
                continue
            cat, tone, fix = _cat(x.get("report_nm", ""))
            if not cat:
                continue
            items[x["rcept_no"]] = {"d": x["rcept_dt"], "c": sc, "n": x.get("corp_name"), "cat": cat, "tone": tone,
                                    "t": " ".join(x.get("report_nm", "").split()), "fix": fix}
            n += 1
        done[d] = 1
    cut = days[-1]
    items = {k: v for k, v in items.items() if v["d"] >= cut}
    done = {k: v for k, v in done.items() if k >= cut}
    write_json("_dart_list.json", {"items": items, "days2": done})
    try:
        import profiles
        profiles.periodic_reports(sorted(periodic, key=lambda x: x["rcept_dt"]))
    except Exception as e:  # noqa: BLE001
        log(f"정기보고서 저장 실패: {e}")
    log(f"DART 공시: {len(todo)}일 확인, 새/갱신 {n}건, 보관 {len(items)}건")
    out = []
    for no, v in items.items():
        if v["c"] not in codes:
            continue
        d = v["d"]
        out.append({"d": f"{d[:4]}-{d[4:6]}-{d[6:]}", "c": v["c"], "n": v["n"], "cat": v["cat"], "tone": v["tone"], "t": v["t"],
                    "fix": v["fix"], "no": no})
    out.sort(key=lambda x: (x["d"], x["no"]), reverse=True)
    return out


def us_earnings(tickers: set[str], days: int = 21) -> list[dict]:
    """나스닥 실적 캘린더에서 우리 종목만. 미국 날짜 기준."""
    timing = {"time-pre-market": "장 전", "time-after-hours": "장 후"}
    start = (now_kst() - timedelta(hours=14)).date()          # 미국 동부 기준 오늘
    out = []
    for i in range(days + 1):
        d = start + timedelta(days=i)
        if d.weekday() >= 5:
            continue
        try:
            data = requests.get(f"https://api.nasdaq.com/api/calendar/earnings?date={d:%Y-%m-%d}", headers=UA, timeout=20).json()
        except Exception as e:  # noqa: BLE001
            log(f"  나스닥 실적 일정 {d} 실패: {e}")
            continue
        for r in ((data.get("data") or {}).get("rows") or []):
            sym = (r.get("symbol") or "").replace(".", "-")
            if sym in tickers:
                out.append({"d": f"{d:%Y-%m-%d}", "c": sym, "n": r.get("name"), "when": timing.get(r.get("time"), ""),
                            "eps": r.get("epsForecast") or None, "q": r.get("fiscalQuarterEnding") or None})
        time.sleep(0.3)
    log(f"미국 실적 일정: 앞으로 {days}일 {len(out)}건")
    return out
