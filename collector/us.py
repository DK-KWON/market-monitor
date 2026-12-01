"""미국 시장: S&P 500 + 나스닥 100 종목, 주요 지수, 섹터 ETF.

- 가격: Yahoo Finance (yfinance, 수정주가). 비공식이라 막히면 직전 데이터를 그대로 쓴다.
- 실적: SEC EDGAR XBRL frames API (무료, 키 불필요). 분기 매출·영업이익·순이익·EPS·자본.
"""
from __future__ import annotations

import io
import time
from datetime import datetime

import numpy as np
import pandas as pd
import requests

from common import PANEL, log, now_kst, read_json, write_json

UA = {"User-Agent": "Dongkyu Kwon dongkyu5326@naver.com", "Accept-Encoding": "gzip, deflate"}   # SEC 는 이름·연락처가 담긴 User-Agent 를 요구
INDICES = {"S&P 500": "^GSPC", "나스닥": "^IXIC", "다우": "^DJI", "러셀 2000": "^RUT"}
SECTOR_ETF = {"XLK": "기술", "XLC": "커뮤니케이션", "XLY": "경기소비재", "XLP": "필수소비재", "XLV": "헬스케어",
              "XLF": "금융", "XLI": "산업재", "XLE": "에너지", "XLB": "소재", "XLU": "유틸리티", "XLRE": "부동산",
              "SMH": "반도체", "IGV": "소프트웨어"}
SECTOR_KO = {"Information Technology": "기술", "Communication Services": "커뮤니케이션", "Consumer Discretionary": "경기소비재",
             "Consumer Staples": "필수소비재", "Health Care": "헬스케어", "Financials": "금융", "Industrials": "산업재",
             "Energy": "에너지", "Materials": "소재", "Utilities": "유틸리티", "Real Estate": "부동산"}


# ───────────────────────── 종목 목록 ─────────────────────────
def universe() -> pd.DataFrame:
    """S&P 500 + 나스닥 100. 열: ticker(야후 표기), name, sector. 매주 월요일에만 새로 받는다."""
    cached = read_json("_us_universe.json")
    if cached and cached["rows"] and "cik" in cached["rows"][0] and (
            now_kst().weekday() != 0 or cached.get("date") == now_kst().strftime("%Y%m%d")):
        return pd.DataFrame(cached["rows"])
    rows = {}
    try:
        sp = pd.read_csv("https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv")
        for _, r in sp.iterrows():
            cik = r.get("CIK")
            rows[r["Symbol"]] = {"name": r["Security"], "sector": SECTOR_KO.get(r["GICS Sector"], r["GICS Sector"]),
                                 "cik": int(cik) if pd.notna(cik) else None}
    except Exception as e:  # noqa: BLE001
        log(f"S&P 500 목록 실패: {e}")
    try:
        html = requests.get("https://en.wikipedia.org/wiki/Nasdaq-100", headers=UA, timeout=30).text
        for t in pd.read_html(io.StringIO(html)):
            cols = {c.lower(): c for c in t.columns.astype(str)}
            tk = cols.get("ticker") or cols.get("symbol")
            if tk and len(t) > 90:
                sec = cols.get("gics sector")
                comp = cols.get("company") or cols.get("security")
                for _, r in t.iterrows():
                    s = str(r[tk]).strip()
                    if s not in rows:
                        rows[s] = {"name": str(r[comp]) if comp else s,
                                   "sector": SECTOR_KO.get(str(r[sec]), str(r[sec])) if sec else "기타", "cik": None}
                break
    except Exception as e:  # noqa: BLE001
        log(f"나스닥 100 목록 실패: {e}")
    if not rows:
        return pd.DataFrame(cached["rows"]) if cached else pd.DataFrame(columns=["ticker", "name", "sector"])
    df = pd.DataFrame([{"ticker": k.replace(".", "-"), **v} for k, v in rows.items()])
    write_json("_us_universe.json", {"date": now_kst().strftime("%Y%m%d"), "rows": df.to_dict("records")})
    return df


# ───────────────────────── 가격 ─────────────────────────
def download(tickers: list[str], period: str = "2y") -> dict[str, pd.DataFrame]:
    """{필드: DataFrame(날짜×티커)} 필드 = open, high, low, close, volume. 100개씩 나눠 받는다."""
    import yfinance as yf

    parts = {f: [] for f in ("Open", "High", "Low", "Close", "Volume")}
    for i in range(0, len(tickers), 100):
        chunk = tickers[i:i + 100]
        for attempt in range(3):
            try:
                df = yf.download(chunk, period=period, interval="1d", auto_adjust=True, group_by="column",
                                 threads=True, progress=False)
                if df is not None and not df.empty:
                    break
            except Exception as e:  # noqa: BLE001
                log(f"  yfinance {i}~ 재시도 {attempt + 1}: {e}")
            time.sleep(5 * (attempt + 1))
        else:
            log(f"  yfinance {i}~ 실패")
            continue
        for f in parts:
            if f in df.columns.get_level_values(0):
                x = df[f]
                if isinstance(x, pd.Series):
                    x = x.to_frame(chunk[0])
                parts[f].append(x)
        time.sleep(2)
    out = {}
    for f, frames in parts.items():
        if frames:
            m = pd.concat(frames, axis=1)
            m = m.loc[:, ~m.columns.duplicated()]
            m.index = pd.to_datetime(m.index).tz_localize(None).normalize()
            out[f.lower()] = m.sort_index()
    return out


def load_or_download(tickers: list[str]) -> dict[str, pd.DataFrame]:
    """받아 오고, 실패하면 저장해 둔 패널을 쓴다."""
    p = PANEL / "us"
    data = {}
    try:
        data = download(tickers)
    except Exception as e:  # noqa: BLE001
        log(f"yfinance 실패: {e}")
    ok = data.get("close") is not None and data["close"].shape[1] >= len(tickers) * 0.6
    if ok:
        p.mkdir(parents=True, exist_ok=True)
        for f, df in data.items():
            df.columns = df.columns.astype(str)
            df.to_parquet(p / f"{f}.parquet")
        log(f"미국 가격: {data['close'].shape[1]}종목 × {data['close'].shape[0]}일")
        return data
    log("미국 가격을 새로 받지 못해 저장된 데이터를 씁니다")
    return {f: pd.read_parquet(p / f"{f}.parquet") for f in ("open", "high", "low", "close", "volume")
            if (p / f"{f}.parquet").exists()}


# ───────────────────────── SEC EDGAR 실적 ─────────────────────────
CONCEPTS = {
    "rev": ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet",
            "RevenuesNetOfInterestExpense"],
    "op": ["OperatingIncomeLoss"],
    "ni": ["NetIncomeLoss"],
    "eps": ["EarningsPerShareDiluted"],
}
N_Q = 8


def _frame(concept: str, unit: str, period: str) -> dict[int, float]:
    url = f"https://data.sec.gov/api/xbrl/frames/us-gaap/{concept}/{unit}/{period}.json"
    for attempt in range(3):
        try:
            r = requests.get(url, headers=UA, timeout=60)
            if r.status_code == 404:
                return {}
            r.raise_for_status()
            return {int(x["cik"]): float(x["val"]) for x in r.json().get("data", [])}
        except Exception as e:  # noqa: BLE001
            if attempt == 2:
                log(f"  EDGAR {concept} {period} 실패: {e}")
            time.sleep(1 + attempt)
    return {}


def _quarters(today: datetime) -> list[tuple[int, int]]:
    """최근 마감된 분기부터 N_Q 개, 오래된 순. 분기 실적은 마감 후 약 45일 뒤에 다 모인다."""
    y, q = today.year, (today.month - 1) // 3 + 1
    q -= 1
    if q == 0:
        y, q = y - 1, 4
    out = []
    for _ in range(N_Q):
        out.append((y, q))
        y, q = (y, q - 1) if q > 1 else (y - 1, 4)
    return out[::-1]


def edgar_financials(tickers: list[str], ciks: dict[str, int] | None = None) -> dict[str, dict]:
    """{티커: {"q": [...], "rev", "op", "ni" (백만달러), "eps": [...], "equity"}}. 매주 월요일 또는 캐시 없을 때만.
    티커→CIK 는 S&P 500 목록의 CIK 열을 쓰고, 가능하면 SEC 전체 목록으로 보충한다."""
    cached = read_json("_us_fin.json", {})
    today = now_kst()
    if cached.get("data") and today.weekday() != 0:
        return cached["data"]
    t2c = {t: c for t, c in (ciks or {}).items() if c}
    try:
        r = requests.get("https://www.sec.gov/files/company_tickers.json", headers=UA, timeout=60)
        if r.status_code == 200:
            for v in r.json().values():
                t2c.setdefault(v["ticker"].replace(".", "-"), int(v["cik_str"]))
        else:
            log(f"SEC 티커 목록 HTTP {r.status_code} → S&P 500 목록의 CIK 만 사용 ({len(t2c)}개)")
    except Exception as e:  # noqa: BLE001
        log(f"SEC 티커 목록 실패 → S&P 500 목록의 CIK 만 사용: {e}")
    if not t2c:
        return cached.get("data", {})
    probe = requests.get("https://data.sec.gov/api/xbrl/frames/us-gaap/NetIncomeLoss/USD/CY2025Q1.json", headers=UA, timeout=60)
    if probe.status_code != 200:
        log(f"EDGAR frames HTTP {probe.status_code} → 미국 실적 건너뜀")
        return cached.get("data", {})
    qs = _quarters(today)
    years = sorted({y for y, _ in qs})
    frames: dict[tuple, dict[int, float]] = {}
    for k, names in CONCEPTS.items():
        unit = "USD-per-shares" if k == "eps" else "USD"
        for y, q in qs:
            merged: dict[int, float] = {}
            for c in names:   # 앞의 개념이 우선, 없는 회사만 다음 개념으로 채운다
                for cik, v in _frame(c, unit, f"CY{y}Q{q}").items():
                    merged.setdefault(cik, v)
                time.sleep(0.12)
            frames[(k, y, q)] = merged
        for y in years:
            merged = {}
            for c in names:
                for cik, v in _frame(c, unit, f"CY{y}").items():
                    merged.setdefault(cik, v)
                time.sleep(0.12)
            frames[(k, y, "FY")] = merged
    eq = {}
    for y, q in reversed(qs):
        eq = _frame("StockholdersEquity", "USD", f"CY{y}Q{q}I")
        if len(eq) > 1000:
            break

    out = {}
    for t in tickers:
        cik = t2c.get(t)
        if cik is None:
            continue
        row = {"q": [f"{str(y)[2:]}.{q}Q" for y, q in qs]}
        for k in CONCEPTS:
            arr = []
            for y, q in qs:
                v = frames[(k, y, q)].get(cik)
                if v is None and q == 4 and k != "eps":   # 4분기 단독이 없으면 연간 - 1~3분기
                    fy = frames[(k, y, "FY")].get(cik)
                    parts = [frames[(k, y, qq)].get(cik) for qq in (1, 2, 3)]
                    if fy is not None and all(p is not None for p in parts):
                        v = fy - sum(parts)
                if v is not None and k != "eps":
                    v = round(v / 1e6, 1)
                arr.append(v)
            row[k] = arr
        if eq.get(cik) is not None:
            row["equity"] = round(eq[cik] / 1e6, 1)
        if any(x is not None for x in row["rev"] + row["ni"]):
            out[t] = row
    write_json("_us_fin.json", {"date": today.strftime("%Y%m%d"), "data": out})
    log(f"EDGAR 실적: {len(out)}개사")
    return out


def valuation(fin: dict, price: float | None) -> dict:
    """최근 4분기 EPS·순이익으로 PER, 자본·주식수로 PBR, ROE 를 근사한다."""
    if not fin or not price:
        return {}
    eps4 = [x for x in fin.get("eps", [])[-4:] if x is not None]
    ni4 = [x for x in fin.get("ni", [])[-4:] if x is not None]
    out = {}
    if len(eps4) == 4 and sum(eps4) > 0:
        out["eps"] = round(sum(eps4), 2)
        out["per"] = round(price / sum(eps4), 1)
    if len(ni4) == 4 and fin.get("equity"):
        ni = sum(ni4)
        out["roe"] = round(ni / fin["equity"] * 100, 1) if fin["equity"] > 0 else None
        if "eps" in out and out["eps"] > 0:
            shares = ni / out["eps"]                    # 백만 주 (순이익 ÷ EPS)
            if shares > 0:
                out["cap"] = round(price * shares, 0)   # 백만달러
                out["pbr"] = round(price * shares / fin["equity"], 2) if fin["equity"] > 0 else None
    return out


# ───────────────────────── 계산 ─────────────────────────
def build(signals, build_mod) -> dict:
    """미국 데이터 전체를 받아 JSON 들을 쓴다. 반환: {"stocks": [...], "charts": {...}}"""
    uni = universe()
    if uni.empty:
        log("미국 종목 목록이 없어 건너뜀")
        return {}
    extra = list(INDICES.values()) + list(SECTOR_ETF) + ["SPY", "QQQ"]
    px = load_or_download(sorted(set(uni["ticker"]) | set(extra)))
    if px.get("close") is None or px["close"].empty:
        return {}
    close = px["close"]

    # 지수
    idx = {}
    for name, t in INDICES.items():
        if t in close:
            s = close[t].dropna()
            sl = lambda f: [round(float(x), 2) for x in px[f][t].reindex(s.index).ffill().to_numpy()]  # noqa: E731
            idx[name] = {"d": [d.strftime("%Y-%m-%d") for d in s.index], "v": [round(float(x), 2) for x in s],
                         "o": sl("open"), "h": sl("high"), "l": sl("low"),
                         "a": [float(x) for x in px["volume"][t].reindex(s.index).fillna(0)]}

    # 섹터 ETF 기간 수익률
    sectors = []
    for t, ko in SECTOR_ETF.items():
        if t not in close:
            continue
        s = close[t].dropna()
        row = {"t": t, "name": ko}
        for label, n in build_mod.PERIODS.items():
            row[label] = round((s.iloc[-1] / s.iloc[-1 - n] - 1) * 100, 2) if len(s) > n else None
        sectors.append(row)

    # 개별 종목
    tick = [t for t in uni["ticker"] if t in close]
    c = close[tick]
    vol = px["volume"].reindex(columns=tick)
    value = c * vol   # 달러 거래대금. build_stocks 는 1e8 로 나누므로 cap·val20 은 '억달러' 단위가 된다
    ciks = dict(zip(uni["ticker"], uni["cik"])) if "cik" in uni else {}
    fin = edgar_financials(tick, {t: int(c) for t, c in ciks.items() if pd.notna(c)})
    caps = {}
    for t in tick:
        v = valuation(fin.get(t), float(c[t].dropna().iloc[-1]) if c[t].notna().any() else None)
        if v.get("cap"):
            caps[t] = v["cap"] * 1e6
    mcap = pd.DataFrame(np.nan, index=c.index, columns=tick)
    for t, cap in caps.items():
        last = c[t].dropna()
        if len(last):
            mcap[t] = c[t] / last.iloc[-1] * cap
    info = {"markets": {t: "US" for t in tick},
            "names": dict(zip(uni["ticker"], uni["name"]))}
    sec_map = dict(zip(uni["ticker"], uni["sector"]))
    stocks = build_mod.build_stocks({"close": c, "value": value, "mcap": mcap}, info, sec_map)
    for r in stocks:
        v = valuation(fin.get(r["c"]), r["p"])
        r.update({k: v.get(k) for k in ("per", "pbr", "roe", "eps")})
    regime = signals.build_regime(c, {"S&P 500": idx.get("S&P 500", {}), "나스닥": idx.get("나스닥", {})}, main="S&P 500")
    vcp = signals.build_vcp(c, value, stocks)
    asof = c.index[-1].strftime("%Y-%m-%d")
    write_json("us_market.json", {"asof": asof, "index": idx, "sectors": sectors, "periods": list(build_mod.PERIODS)})
    write_json("us_stocks.json", {"asof": asof, "rows": stocks})
    if regime:
        write_json("us_regime.json", regime)
    write_json("us_vcp.json", vcp)

    panel = {"close": c, "open": px["open"].reindex(columns=tick), "high": px["high"].reindex(columns=tick),
             "low": px["low"].reindex(columns=tick), "value": value, "mcap": mcap}
    charts = signals.build_charts(panel, c, tick)
    for t, row in charts.items():
        if row.get("a"):
            row["a"] = [round(x * 1e8 / 1e6, 1) if x is not None else None for x in row["a"]]   # 백만달러
        if t in fin:
            row["fin"] = {**fin[t], "val": valuation(fin[t], row["c"][-1])}
    log(f"미국: {len(stocks)}종목, 국면 {regime.get('score') if regime else None}, VCP {len(vcp['rows'])}")
    return {"stocks": stocks, "charts": charts}
