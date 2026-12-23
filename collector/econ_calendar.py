"""경제·시장 일정 → calendar.json (앞으로 30일)

- 미국: FRED 발표 일정(release/dates). CPI·고용·PCE·GDP·PPI·소매판매·JOLTS.
  FRED 가 주는 건 날짜뿐이라 발표 시각(미 동부)은 아래 표에 적어 두고 한국 시각으로 바꾼다.
- FOMC: FRED 의 'FOMC Press Release'(101)는 기준금리 시리즈가 매일 갱신돼 날짜가 매일 찍힌다 → 쓰지 않고,
  연준이 발표한 회의 일정(FOMC_DATES, 결정 발표일)을 직접 적는다. 매년 말 다음 해 일정을 추가.
- 국내: 규칙으로 계산하는 일정. 월간 수출입 동향(1일), 관세청 수출 잠정치(11일·21일, 주말이면 다음 월요일),
  옵션 만기(둘째 목요일), 선물·옵션 동시 만기(3·6·9·12월 둘째 목요일). 공휴일은 반영하지 않는다.
- 국내 수동 일정: KR_MANUAL 에 직접 적는다 (금통위 등. 한국은행 '통화정책방향 결정회의' 일정을 보고 채우기).
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import requests

from common import KST, env, log, read_json

ET = ZoneInfo("America/New_York")

# (FRED release_id, 표시명, 미 동부 발표 시각, 중요도 1~3, 직전 값으로 보여줄 macro.json 이름)
US_RELEASES = [
    (10, "CPI", "08:30", 3, "CPI (전년비)"),
    (50, "고용보고서", "08:30", 3, "비농업 고용 (전월비, 천명)"),
    (54, "PCE 물가", "08:30", 2, "근원 PCE (전년비)"),
    (53, "GDP", "08:30", 2, None),
    (46, "PPI", "08:30", 2, None),
    (9, "소매판매", "08:30", 2, None),
    (192, "JOLTS 구인", "10:00", 1, None),
]

# FOMC 결정 발표일(회의 둘째 날, 미 동부 14:00). 출처: federalreserve.gov FOMC 회의 일정. 2027년은 연준이 '잠정'으로 표시
FOMC_DATES = [
    "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
    "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-10-27", "2027-11-17",
]
MAX_DATES_PER_RELEASE = 3   # 30일 안에 이보다 많이 나오면 매일 갱신되는 발표로 보고 버림

# 직접 적는 국내 일정: {"d": "YYYY-MM-DD", "t": "HH:MM", "name": "...", "imp": 1~3}
KR_MANUAL: list[dict] = [
    # {"d": "2027-01-15", "t": "10:00", "name": "금통위 기준금리 결정", "imp": 3},   ← 예시. 한국은행 발표 일정 확인 후 채우기
]


def _prev(macro: dict, name: str | None):
    s = macro.get(name) if name else None
    if not s or not s.get("v"):
        return None
    return {"v": s["v"][-1], "d": s["d"][-1], "unit": s.get("unit", "")}


def us_events(today: date, until: date, macro: dict) -> list[dict]:
    key = env("FRED_API_KEY")
    if not key:
        log("FRED_API_KEY 없음 → 미국 일정 건너뜀")
        return []
    out = []
    for rid, name, et_time, imp, prev in US_RELEASES:
        try:
            r = requests.get("https://api.stlouisfed.org/fred/release/dates", timeout=20, params={
                "release_id": rid, "api_key": key, "file_type": "json", "realtime_start": today.isoformat(),
                "include_release_dates_with_no_data": "true", "sort_order": "asc", "limit": 20})
            dates = r.json().get("release_dates", [])
        except Exception as e:  # noqa: BLE001
            log(f"  FRED 일정 {rid} {name} 실패: {e}")
            continue
        dates = [x for x in dates if today <= date.fromisoformat(x["date"]) <= until]
        if len(dates) > MAX_DATES_PER_RELEASE:
            log(f"  FRED 일정 {rid} {name}: 30일에 {len(dates)}건 → 매일 갱신되는 발표로 보고 건너뜀")
            continue
        for x in dates:
            d = date.fromisoformat(x["date"])
            hh, mm = map(int, et_time.split(":"))
            k = datetime.combine(d, time(hh, mm), ET).astimezone(KST)
            if k.date() < today:
                continue
            out.append({"d": k.date().isoformat(), "t": k.strftime("%H:%M"), "name": name, "region": "미국", "imp": imp,
                        "src": f"FRED · {x.get('release_name') or f'release_id {rid}'}", "prev": _prev(macro, prev)})
    for ds in FOMC_DATES:
        k = datetime.combine(date.fromisoformat(ds), time(14, 0), ET).astimezone(KST)
        if today <= k.date() <= until:
            out.append({"d": k.date().isoformat(), "t": k.strftime("%H:%M"), "name": "FOMC 금리 결정", "region": "미국", "imp": 3,
                        "src": "연준 FOMC 회의 일정 · 직접 입력", "prev": _prev(macro, "미 기준금리 (상단)")})
    log(f"미국 일정: {len(out)}건")
    return out


def _nth_weekday(y: int, m: int, weekday: int, n: int) -> date:
    d = date(y, m, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def _weekday_or_next(d: date) -> date:
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def kr_events(today: date, until: date) -> list[dict]:
    out = []
    y, m = today.year, today.month
    for _ in range(3):                                   # 이번 달 + 다음 두 달
        out.append({"d": date(y, m, 1).isoformat(), "t": "09:00", "name": "월간 수출입 동향", "region": "국내", "imp": 2})
        for day, label in ((11, "1~10일"), (21, "1~20일")):
            out.append({"d": _weekday_or_next(date(y, m, day)).isoformat(), "t": "09:00", "name": f"관세청 {label} 수출 잠정치",
                        "region": "국내", "imp": 1})
        exp = _nth_weekday(y, m, 3, 2)                   # 둘째 목요일
        quad = m in (3, 6, 9, 12)
        out.append({"d": exp.isoformat(), "t": "15:20", "name": "선물·옵션 동시 만기" if quad else "옵션 만기",
                    "region": "국내", "imp": 2 if quad else 1})
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    for x in out:
        x["src"] = "규칙 계산 · 휴일이면 바뀔 수 있음"
    out += [{**x, "region": "국내", "src": "직접 입력"} for x in KR_MANUAL]
    return [x for x in out if today.isoformat() <= x["d"] <= until.isoformat()]


def build(days: int = 30) -> dict:
    today = datetime.now(KST).date()
    until = today + timedelta(days=days)
    macro = read_json("macro.json", {}) or {}
    ev = us_events(today, until, macro) + kr_events(today, until)
    seen = set()                                          # 같은 날·같은 이름은 한 번만
    ev = [x for x in ev if (x["d"], x["name"]) not in seen and not seen.add((x["d"], x["name"]))]
    ev.sort(key=lambda x: (x["d"], x.get("t", "")))
    return {"asof": datetime.now(KST).strftime("%Y-%m-%d %H:%M"), "days": days, "events": ev}
