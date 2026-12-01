"""외부 데이터 수집. 각 함수는 실패해도 파이프라인 전체가 멈추지 않도록 예외를 호출부에서 처리한다.

- KRX (pykrx, KRX 로그인 필요: KRX_ID / KRX_PW)
- WICS 섹터 분류 (FnGuide wiseindex)
- 한국은행 ECOS, FRED
- 네이버 뉴스 검색 API
- 한국투자증권 KIS Open API (장중 지수)
"""
from __future__ import annotations

import html
import re
import time
from datetime import datetime, timedelta

import pandas as pd
import requests

from common import PANEL, env, log, now_kst

UA = {"User-Agent": "Mozilla/5.0 (market-monitor)"}

# ───────────────────────── KRX 종목 패널 ─────────────────────────
PANEL_FIELDS = ["close", "value", "mcap"]   # 종가, 거래대금, 시가총액
KEEP_DAYS = 400                              # 패널에 유지할 거래일 수 (52주 + 여유)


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


def _krx_day(date: str) -> pd.DataFrame | None:
    """하루치 전종목 (종가·거래대금·시가총액·시장). 휴장일이면 None."""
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
    return pd.concat(frames)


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
        markets = df["시장"].to_dict()  # 가장 최근 날짜 기준이 남는다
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


def krx_index_history(years: int = 3) -> dict:
    """KOSPI(1001)·KOSDAQ(2001) 지수 종가 이력."""
    from pykrx import stock

    end = now_kst().strftime("%Y%m%d")
    start = (now_kst() - timedelta(days=365 * years + 10)).strftime("%Y%m%d")
    out = {}
    for name, code in (("KOSPI", "1001"), ("KOSDAQ", "2001")):
        df = stock.get_index_ohlcv_by_date(start, end, code)
        out[name] = {"d": [x.strftime("%Y-%m-%d") for x in df.index], "v": df["종가"].astype(float).tolist()}
        time.sleep(0.4)
    return out


# ───────────────────────── WICS 섹터 ─────────────────────────
WICS_L1 = ["G10", "G15", "G20", "G25", "G30", "G35", "G40", "G45", "G50", "G55"]


def wics_sectors(date: str) -> dict[str, str]:
    """{종목코드: 섹터명}. WICS 대분류 10개 기준."""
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


# ───────────────────────── 매크로 ─────────────────────────
# (표시명, 통계표코드, 주기, 항목코드, 단위)
ECOS_SERIES = [
    ("기준금리", "722Y001", "D", "0101000", "%"),
    ("국고채 3년", "817Y002", "D", "010200000", "%"),
    ("국고채 10년", "817Y002", "D", "010210000", "%"),
    ("원/달러", "731Y001", "D", "0000001", "원"),
    ("원/100엔", "731Y001", "D", "0000002", "원"),
]
FRED_SERIES = [
    ("미 국채 2년", "DGS2", "%"),
    ("미 국채 10년", "DGS10", "%"),
    ("VIX", "VIXCLS", ""),
    ("S&P 500", "SP500", ""),
    ("나스닥 종합", "NASDAQCOM", ""),
    ("WTI", "DCOILWTICO", "$"),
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
                         "v": [float(r["DATA_VALUE"]) for r in rows], "unit": unit, "src": "한국은행 ECOS"}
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
    for name, sid, unit in FRED_SERIES:
        url = ("https://api.stlouisfed.org/fred/series/observations"
               f"?series_id={sid}&api_key={key}&file_type=json&observation_start={start}")
        try:
            obs = [o for o in requests.get(url, timeout=20).json()["observations"] if o["value"] != "."]
            out[name] = {"d": [o["date"] for o in obs], "v": [float(o["value"]) for o in obs], "unit": unit, "src": "FRED"}
        except Exception as e:  # noqa: BLE001
            log(f"FRED {name} 실패: {e}")
    return out


# ───────────────────────── 뉴스 ─────────────────────────
NEWS_QUERIES = ["코스피", "코스닥", "증시 외국인", "환율 금리"]


def naver_news(limit_per_query: int = 15) -> list[dict]:
    cid, sec = env("NAVER_CLIENT_ID"), env("NAVER_CLIENT_SECRET")
    if not (cid and sec):
        log("네이버 API 키 없음 → 뉴스 없이 진행")
        return []
    seen, out = set(), []
    for q in NEWS_QUERIES:
        try:
            r = requests.get("https://openapi.naver.com/v1/search/news.json",
                             params={"query": q, "display": limit_per_query, "sort": "date"},
                             headers={"X-Naver-Client-Id": cid, "X-Naver-Client-Secret": sec}, timeout=15)
            for it in r.json().get("items", []):
                title = html.unescape(re.sub(r"<[^>]+>", "", it["title"]))
                if title in seen:
                    continue
                seen.add(title)
                out.append({"title": title,
                            "desc": html.unescape(re.sub(r"<[^>]+>", "", it.get("description", "")))[:160],
                            "link": it.get("originallink") or it.get("link"), "pub": it.get("pubDate")})
        except Exception as e:  # noqa: BLE001
            log(f"뉴스 '{q}' 실패: {e}")
    return out


# ───────────────────────── KIS (장중 지수) ─────────────────────────
KIS_BASE = "https://openapi.koreainvestment.com:9443"
KIS_INDEX = {"KOSPI": "0001", "KOSDAQ": "1001", "KOSPI200": "2001"}


def kis_indices() -> dict:
    """장중 지수 스냅샷. 키가 없거나 실패하면 빈 dict."""
    key, secret = env("KIS_APP_KEY"), env("KIS_APP_SECRET")
    if not (key and secret):
        return {}
    try:
        tok = requests.post(f"{KIS_BASE}/oauth2/tokenP", timeout=15,
                            json={"grant_type": "client_credentials", "appkey": key, "appsecret": secret}).json()["access_token"]
        out = {}
        for name, code in KIS_INDEX.items():
            o = requests.get(f"{KIS_BASE}/uapi/domestic-stock/v1/quotations/inquire-index-price", timeout=15,
                             params={"FID_COND_MRKT_DIV_CODE": "U", "FID_INPUT_ISCD": code},
                             headers={"authorization": f"Bearer {tok}", "appkey": key, "appsecret": secret,
                                      "tr_id": "FHPUP02100000", "custtype": "P"}).json()["output"]
            out[name] = {"value": float(o["bstp_nmix_prpr"]), "chg_pct": float(o["bstp_nmix_prdy_ctrt"]),
                         "up": int(o.get("ascn_issu_cnt") or 0), "down": int(o.get("down_issu_cnt") or 0),
                         "value_krw_mil": float(o.get("acml_tr_pbmn") or 0)}
            time.sleep(0.1)
        return out
    except Exception as e:  # noqa: BLE001
        log(f"KIS 지수 실패: {e}")
        return {}
