"""외부 데이터 수집. 각 함수는 실패해도 파이프라인 전체가 멈추지 않도록 예외를 호출부에서 처리한다.

- KRX (pykrx, KRX 로그인 필요: KRX_ID / KRX_PW)
- WICS 섹터 분류 (FnGuide wiseindex)
- 한국은행 ECOS, FRED
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

import pandas as pd
import requests

from common import PANEL, env, log, now_kst

UA = {"User-Agent": "Mozilla/5.0 (market-monitor)"}

# ───────────────────────── KRX 종목 패널 ─────────────────────────
PANEL_FIELDS = ["close", "value", "mcap", "open", "high", "low"]   # 종가, 거래대금, 시가총액, 시가, 고가, 저가
KEEP_DAYS = 1300                             # 패널에 유지할 거래일 수 (약 5년, 종목 차트용)


def load_panel() -> dict[str, pd.DataFrame]:
    out = {}
    for f in PANEL_FIELDS:
        p = PANEL / f"{f}.parquet"
        out[f] = pd.read_parquet(p) if p.exists() else pd.DataFrame()
    return out


def save_panel(panel: dict[str, pd.DataFrame]) -> None:
    PANEL.mkdir(parents=True, exist_ok=True)
    for f, df in panel.items():
        df = df.sort_index().iloc[-KEEP_DAYS:]
        df.columns = df.columns.astype(str)
        df.to_parquet(PANEL / f"{f}.parquet")


def _ohlc_day(date: str) -> pd.DataFrame | None:
    """하루치 전종목 시가·고가·저가 (종목 차트용)."""
    from pykrx import stock

    frames = []
    for mkt in ("KOSPI", "KOSDAQ"):
        df = stock.get_market_ohlcv_by_ticker(date, market=mkt)
        if df is None or df.empty or df["종가"].sum() == 0:
            return None
        frames.append(df[["시가", "고가", "저가"]])
        time.sleep(0.4)
    return pd.concat(frames)


def _krx_day(date: str) -> pd.DataFrame | None:
    """하루치 전종목 (종가·거래대금·시가총액·시가·고가·저가·시장). 휴장일이면 None."""
    from pykrx import stock

    frames = []
    for mkt in ("KOSPI", "KOSDAQ"):
        df = stock.get_market_cap_by_ticker(date, market=mkt)
        if df is None or df.empty or df["종가"].sum() == 0:
            return None
        df = df[["종가", "거래대금", "시가총액"]].copy()
        df["시장"] = mkt
        frames.append(df)
        time.sleep(0.4)
    out = pd.concat(frames)
    ohlc = _ohlc_day(date)
    if ohlc is not None:
        out = out.join(ohlc, how="left")
    return out


def backfill_old(panel: dict[str, pd.DataFrame], target: int = 1250, max_days: int = 250) -> tuple[dict, int]:
    """패널 앞쪽(과거)을 채운다. 한 번에 max_days 영업일씩 거슬러 올라가며, target 거래일이 차면 멈춘다."""
    close = panel["close"]
    if close.empty or len(close) >= target:
        return panel, 0
    first = close.index.min()
    days = pd.bdate_range(end=first - timedelta(days=1), periods=max_days)
    log(f"KRX 과거 백필: {days[0]:%Y-%m-%d} ~ {days[-1]:%Y-%m-%d} (현재 {len(close)}거래일)")
    rows = {f: {} for f in PANEL_FIELDS}
    for d in days:
        try:
            df = _krx_day(d.strftime("%Y%m%d"))
        except Exception as e:  # noqa: BLE001
            log(f"  {d:%Y%m%d} 실패: {e}")
            continue
        if df is None:
            continue
        for f, col in (("close", "종가"), ("value", "거래대금"), ("mcap", "시가총액"), ("open", "시가"), ("high", "고가"), ("low", "저가")):
            if col in df:
                rows[f][d] = df[col]
    n = len(rows["close"])
    for f in PANEL_FIELDS:
        if rows[f]:
            new = pd.DataFrame(rows[f]).T
            new.columns = new.columns.astype(str)
            panel[f] = pd.concat([new, panel[f]]).groupby(level=0).last().sort_index() if not panel[f].empty else new.sort_index()
    return panel, n


def update_panel(panel: dict[str, pd.DataFrame], today: str, backfill_days: int = 260,
                 known_names: dict[str, str] | None = None) -> tuple[dict, dict]:
    """패널에 빠진 날짜를 채운다. 처음 실행이면 backfill_days 만큼 과거로 거슬러 받는다.

    반환: (panel, info)  info = {"markets": {code: 시장}, "names": {code: 종목명}}
    """
    from pykrx import stock

    close = panel["close"]
    last = close.index.max() if not close.empty else None
    start = (datetime.strptime(today, "%Y%m%d") - timedelta(days=int(backfill_days * 1.45))).strftime("%Y%m%d") \
        if last is None else (last + timedelta(days=1)).strftime("%Y%m%d")

    days = pd.bdate_range(start, today)
    log(f"KRX 패널 갱신: {len(days)}일 확인 ({start}~{today})")
    rows = {f: {} for f in PANEL_FIELDS}
    markets: dict[str, str] = {}
    for d in days:
        ds = d.strftime("%Y%m%d")
        try:
            df = _krx_day(ds)
        except Exception as e:  # noqa: BLE001
            log(f"  {ds} 실패: {e}")
            continue
        if df is None:
            continue  # 휴장일
        rows["close"][d] = df["종가"]
        rows["value"][d] = df["거래대금"]
        rows["mcap"][d] = df["시가총액"]
        for f, col in (("open", "시가"), ("high", "고가"), ("low", "저가")):
            if col in df:
                rows[f][d] = df[col]
        markets = df["시장"].to_dict()  # 가장 최근 날짜 기준이 남는다

    # 시가·고가·저가는 나중에 추가한 항목이라, 종가는 있는데 OHLC 가 없는 날을 채운다
    have = panel["open"].index if not panel["open"].empty else pd.DatetimeIndex([])
    base = panel["close"].index if not panel["close"].empty else pd.DatetimeIndex([])
    missing = [d for d in base if d not in have and d not in rows["open"]]
    if missing:
        log(f"시가·고가·저가 백필: {len(missing)}일")
    for d in missing:
        try:
            o = _ohlc_day(d.strftime("%Y%m%d"))
        except Exception as e:  # noqa: BLE001
            log(f"  {d:%Y%m%d} OHLC 실패: {e}")
            continue
        if o is not None:
            rows["open"][d], rows["high"][d], rows["low"][d] = o["시가"], o["고가"], o["저가"]
    for f in PANEL_FIELDS:
        if rows[f]:
            new = pd.DataFrame(rows[f]).T
            new.columns = new.columns.astype(str)
            panel[f] = pd.concat([panel[f], new]).groupby(level=0).last().sort_index() if not panel[f].empty else new.sort_index()

    known = known_names or {}
    names = {}
    if markets:
        for code in markets:
            if code in known:  # 이미 아는 종목명은 다시 묻지 않음
                names[code] = known[code]
                continue
            try:
                names[code] = stock.get_market_ticker_name(code)
            except Exception:  # noqa: BLE001
                names[code] = code
    return panel, {"markets": markets, "names": names}


def krx_index_history(years: int = 5) -> dict:
    """KOSPI(1001)·KOSDAQ(2001) 지수 종가·거래대금 이력. 거래대금은 분배일 계산에 쓴다."""
    from pykrx import stock

    end = now_kst().strftime("%Y%m%d")
    start = (now_kst() - timedelta(days=365 * years + 10)).strftime("%Y%m%d")
    out = {}
    for name, code in (("KOSPI", "1001"), ("KOSDAQ", "2001")):
        df = stock.get_index_ohlcv_by_date(start, end, code)
        out[name] = {"d": [x.strftime("%Y-%m-%d") for x in df.index], "v": df["종가"].astype(float).tolist(),
                     "o": df["시가"].astype(float).tolist(), "h": df["고가"].astype(float).tolist(),
                     "l": df["저가"].astype(float).tolist(),
                     "a": df["거래대금"].astype(float).tolist() if "거래대금" in df else []}
        time.sleep(0.4)
    return out


# ───────────────────────── WICS 섹터 ─────────────────────────
WICS_L1 = ["G10", "G15", "G20", "G25", "G30", "G35", "G40", "G45", "G50", "G55"]


def _wics_day(date: str) -> dict[str, str]:
    out = {}
    for sec in WICS_L1:
        url = f"https://www.wiseindex.com/Index/GetIndexComponets?ceil_yn=0&dt={date}&sec_cd={sec}"
        r = requests.get(url, headers=UA, timeout=20)
        r.raise_for_status()
        for it in r.json().get("list", []):
            name = it.get("SEC_NM_KOR") or str(it.get("IDX_NM_KOR", "")).replace("WICS ", "")
            out[str(it["CMP_CD"]).zfill(6)] = name
        time.sleep(0.3)
    return out


def wics_sectors(date: str) -> dict[str, str]:
    """{종목코드: 섹터명}. WICS 대분류 10개 기준.
    WICS 는 당일 분류가 늦게 올라오므로, 비어 있으면 최근 영업일로 하루씩 거슬러 찾는다."""
    d = datetime.strptime(date, "%Y%m%d")
    for _ in range(8):
        if d.weekday() < 5:
            out = _wics_day(d.strftime("%Y%m%d"))
            if out:
                log(f"WICS 분류 {d:%Y-%m-%d} 기준 {len(out)}종목")
                return out
        d -= timedelta(days=1)
    raise RuntimeError("최근 8일 안에 WICS 분류를 찾지 못함")


# ───────────────────────── 매크로 ─────────────────────────
# (표시명, 통계표코드, 주기, 항목코드, 단위)
ECOS_SERIES = [
    ("기준금리", "722Y001", "D", "0101000", "%"),
    ("국고채 3년", "817Y002", "D", "010200000", "%"),
    ("국고채 10년", "817Y002", "D", "010210000", "%"),
    ("원/달러", "731Y001", "D", "0000001", "원"),
    ("원/100엔", "731Y001", "D", "0000002", "원"),
]
# (표시명, FRED 코드, 단위, FRED units 변환, 그룹)  units: lin 원값 · pc1 전년 대비 % · chg 전월 대비 변화
FRED_SERIES = [
    ("미 기준금리 (상단)", "DFEDTARU", "%", "lin", "미국 금리"),
    ("미 국채 2년", "DGS2", "%", "lin", "미국 금리"),
    ("미 국채 10년", "DGS10", "%", "lin", "미국 금리"),
    ("장단기 금리차 (10년-2년)", "T10Y2Y", "%p", "lin", "미국 금리"),
    ("30년 모기지 금리", "MORTGAGE30US", "%", "lin", "미국 금리"),
    ("CPI (전년비)", "CPIAUCSL", "%", "pc1", "미국 물가·고용"),
    ("근원 CPI (전년비)", "CPILFESL", "%", "pc1", "미국 물가·고용"),
    ("근원 PCE (전년비)", "PCEPILFE", "%", "pc1", "미국 물가·고용"),
    ("실업률", "UNRATE", "%", "lin", "미국 물가·고용"),
    ("비농업 고용 (전월비, 천명)", "PAYEMS", "천명", "chg", "미국 물가·고용"),
    ("신규 실업수당 청구", "ICSA", "건", "lin", "미국 물가·고용"),
    ("미시간 소비자심리", "UMCSENT", "", "lin", "미국 물가·고용"),
    ("하이일드 스프레드", "BAMLH0A0HYM2", "%p", "lin", "미국 금융여건"),
    ("달러 인덱스 (광의)", "DTWEXBGS", "", "lin", "미국 금융여건"),
    ("VIX", "VIXCLS", "", "lin", "미국 금융여건"),
    ("S&P 500", "SP500", "", "lin", "미국 금융여건"),
    ("나스닥 종합", "NASDAQCOM", "", "lin", "미국 금융여건"),
    ("WTI", "DCOILWTICO", "$", "lin", "미국 금융여건"),
]


def ecos(years: int = 3) -> dict:
    key = env("ECOS_API_KEY")
    if not key:
        log("ECOS_API_KEY 없음 → 건너뜀")
        return {}
    end = now_kst().strftime("%Y%m%d")
    start = (now_kst() - timedelta(days=365 * years)).strftime("%Y%m%d")
    out = {}
    for name, stat, cycle, item, unit in ECOS_SERIES:
        url = f"https://ecos.bok.or.kr/api/StatisticSearch/{key}/json/kr/1/2000/{stat}/{cycle}/{start}/{end}/{item}"
        try:
            rows = requests.get(url, timeout=20).json()["StatisticSearch"]["row"]
            out[name] = {"d": [f"{r['TIME'][:4]}-{r['TIME'][4:6]}-{r['TIME'][6:8]}" for r in rows],
                         "v": [float(r["DATA_VALUE"]) for r in rows], "unit": unit, "src": "한국은행 ECOS", "group": "국내"}
        except Exception as e:  # noqa: BLE001
            log(f"ECOS {name} 실패: {e}")
    return out


def fred(years: int = 3) -> dict:
    key = env("FRED_API_KEY")
    if not key:
        log("FRED_API_KEY 없음 → 건너뜀")
        return {}
    start = (now_kst() - timedelta(days=365 * years)).strftime("%Y-%m-%d")
    out = {}
    for name, sid, unit, units, group in FRED_SERIES:
        url = ("https://api.stlouisfed.org/fred/series/observations"
               f"?series_id={sid}&api_key={key}&file_type=json&observation_start={start}&units={units}")
        try:
            obs = [o for o in requests.get(url, timeout=20).json()["observations"] if o["value"] != "."]
            out[name] = {"d": [o["date"] for o in obs], "v": [float(o["value"]) for o in obs], "unit": unit, "src": "FRED",
                         "group": group}
        except Exception as e:  # noqa: BLE001
            log(f"FRED {name} 실패: {e}")
        time.sleep(0.2)
    return out
