"""미국 시장: S&P 500 + 나스닥 100 종목, 주요 지수, 섹터 ETF.

- 가격: Yahoo Finance (yfinance, 수정주가). 비공식이라 막히면 직전 데이터를 그대로 쓴다.
- 실적: Yahoo Finance 분기 손익계산서·재무상태표 (최근 4~5분기). 하루 120종목씩 나눠 받는다.
"""
from __future__ import annotations

import io
import time

import numpy as np
import pandas as pd
import requests

from common import PANEL, log, now_kst, read_json, write_json

UA = {"User-Agent": "Mozilla/5.0 (market-monitor)"}
N_Q = 8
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
def download(tickers: list[str], period: str = "5y") -> dict[str, pd.DataFrame]:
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


# ───────────────────────── 실적 (Yahoo Finance) ─────────────────────────
# SEC EDGAR 는 GitHub Actions(클라우드) IP 를 403 으로 막아서 쓰지 않는다.
FIN_BATCH = 120          # 하루에 새로 받는 종목 수 (나머지는 캐시) → 약 5일이면 전체가 한 바퀴 갱신
ROWS = {"rev": ["Total Revenue", "Operating Revenue"], "op": ["Operating Income", "Total Operating Income As Reported"],
        "ni": ["Net Income", "Net Income Common Stockholders"], "eps": ["Diluted EPS", "Basic EPS"]}
EQUITY = ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"]
LIAB = ["Total Liabilities Net Minority Interest", "Total Liabilities"]
INFO_BATCH = 250         # 주식수·밸류가 비어 있는 종목은 하루 이만큼 추가로 채운다 (info 한 번만 호출)


def _info(ticker: str) -> dict:
    """주식수·PER·PBR·배당 등 (분기 EPS 가 비어 있는 종목이 많아 PER·PBR·시총 계산에 쓴다)."""
    import yfinance as yf

    i = yf.Ticker(ticker).info or {}
    out = {"sh": i.get("sharesOutstanding") or i.get("impliedSharesOutstanding"), "tpe": i.get("trailingPE"), "fpe": i.get("forwardPE"),
           "pb": i.get("priceToBook"), "teps": i.get("trailingEps"), "dy": i.get("dividendYield"), "de": i.get("debtToEquity")}
    return {k: (round(float(v), 4) if isinstance(v, (int, float)) else v) for k, v in out.items() if v is not None}


def _one(ticker: str) -> dict | None:
    import yfinance as yf

    tk = yf.Ticker(ticker)
    inc = tk.quarterly_income_stmt
    if inc is None or inc.empty:
        return None
    cols = sorted(inc.columns)[-N_Q:]                      # 오래된 분기부터
    row = {"q": [f"{str(d.year)[2:]}.{(d.month - 1) // 3 + 1}Q" for d in cols]}
    for k, names in ROWS.items():
        name = next((n for n in names if n in inc.index), None)
        vals = []
        for d in cols:
            v = inc.at[name, d] if name else None
            v = float(v) if v is not None and pd.notna(v) else None
            vals.append(round(v, 2) if k == "eps" and v is not None else (round(v / 1e6, 1) if v is not None else None))
        row[k] = vals
    try:
        bs = tk.quarterly_balance_sheet
        for key, names in (("equity", EQUITY), ("liab", LIAB)):
            name = next((n for n in names if bs is not None and n in bs.index), None)
            if name:
                v = bs.loc[name].dropna()
                if len(v):
                    row[key] = round(float(v.sort_index().iloc[-1]) / 1e6, 1)
    except Exception:  # noqa: BLE001
        pass
    try:
        row["info"] = _info(ticker)
    except Exception:  # noqa: BLE001
        pass
    return row


def us_financials(tickers: list[str]) -> dict[str, dict]:
    """{티커: {"q": [...], "rev", "op", "ni" (백만달러), "eps": [...], "equity"}}.
    매일 FIN_BATCH 종목만 새로 받고(오래된 것부터), 나머지는 캐시를 쓴다."""
    cache = read_json("_us_fin.json", {}).get("data", {})
    today = now_kst().strftime("%Y%m%d")
    order = sorted(tickers, key=lambda t: cache.get(t, {}).get("updated", ""))
    todo = [t for t in order if cache.get(t, {}).get("updated", "") < today][:FIN_BATCH]
    ok = fail = 0
    for t in todo:
        try:
            row = _one(t)
            if row:
                row["updated"] = today
                cache[t] = row
                ok += 1
            else:
                cache.setdefault(t, {})["updated"] = today   # 데이터 없는 종목도 다음 순번으로 미룬다
        except Exception as e:  # noqa: BLE001
            fail += 1
            if "Rate" in type(e).__name__ or "Too Many" in str(e):
                log(f"  야후 실적 호출 제한 → 오늘은 여기까지 ({ok}개 받음)")
                break
        time.sleep(0.6)
    # 주식수(info)가 없는 종목은 info 만 따로 빠르게 채운다
    filled = 0
    for t in [t for t in tickers if cache.get(t, {}).get("rev") and not cache[t].get("info", {}).get("sh")][:INFO_BATCH]:
        try:
            cache[t]["info"] = _info(t)
            filled += 1
        except Exception as e:  # noqa: BLE001
            if "Rate" in type(e).__name__ or "Too Many" in str(e):
                log(f"  야후 info 호출 제한 → 오늘은 여기까지 ({filled}개)")
                break
        time.sleep(0.4)
    if filled:
        log(f"미국 주식수·밸류 보충: {filled}개")
    write_json("_us_fin.json", {"date": today, "data": cache})
    have = {t: v for t, v in cache.items() if v.get("rev")}
    log(f"미국 실적: 오늘 {ok}개 갱신 (실패 {fail}), 보유 {len(have)}개")
    return have


def valuation(fin: dict, price: float | None) -> dict:
    """최근 4분기 EPS·순이익으로 PER, 자본·주식수로 PBR, ROE 를 근사한다."""
    if not fin or not price:
        return {}
    eps4 = [x for x in fin.get("eps", [])[-4:] if x is not None]
    ni4 = [x for x in fin.get("ni", [])[-4:] if x is not None]
    info = fin.get("info") or {}
    sh = info.get("sh") / 1e6 if info.get("sh") else None      # 백만 주
    out = {}
    ni = sum(ni4) if len(ni4) == 4 else None
    if len(eps4) == 4 and sum(eps4) > 0:
        out["eps"] = round(sum(eps4), 2)
    elif ni is not None and sh:
        out["eps"] = round(ni / sh, 2)                  # 분기 EPS 가 비면 최근 4분기 순이익 ÷ 주식수
    elif info.get("teps"):
        out["eps"] = round(info["teps"], 2)
    if out.get("eps", 0) > 0:
        out["per"] = round(price / out["eps"], 1)
    eq = fin.get("equity")
    if ni is not None and eq:
        out["roe"] = round(ni / eq * 100, 1) if eq > 0 else None
    if not sh and ni is not None and out.get("eps", 0) > 0 and len(eps4) == 4:
        sh = ni / out["eps"]
    if sh and sh > 0:
        out["cap"] = round(price * sh, 0)               # 백만달러
        if eq and eq > 0:
            out["pbr"] = round(price * sh / eq, 2)
    if not out.get("pbr") and info.get("pb"):
        out["pbr"] = round(info["pb"], 2)
    if info.get("dy") is not None:
        out["div"] = round(info["dy"] if info["dy"] > 0.5 else info["dy"] * 100, 2)   # yfinance 버전에 따라 0.012 또는 1.2
    if fin.get("liab") is not None and eq and eq > 0:
        out["debt"] = round(fin["liab"] / eq * 100, 1)
    return out


# ───────────────────────── 계산 ─────────────────────────
def build(signals, build_mod, strat=None, scorer=None) -> dict:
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
    fin = us_financials(tick)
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
        r.update({k: v.get(k) for k in ("per", "pbr", "roe", "eps", "div")})
    regime = signals.build_regime(c, {"S&P 500": idx.get("S&P 500", {}), "나스닥": idx.get("나스닥", {})}, main="S&P 500")
    vcp = signals.build_vcp(c, value, stocks, high=px["high"].reindex(columns=tick), low=px["low"].reindex(columns=tick))
    asof = c.index[-1].strftime("%Y-%m-%d")
    try:
        import rotation
        rot = rotation.us(close, SECTOR_ETF)
    except Exception as e:  # noqa: BLE001
        log(f"미국 업종 순환 실패: {e}")
        rot = {}
    rot_per = {}
    try:
        etf = close[[t for t in SECTOR_ETF if t in close.columns]].ffill().iloc[-261:].rename(columns=SECTOR_ETF)
        bench = close["SPY"].ffill().reindex(etf.index)
        rot_page, rot_per = rotation.members(c.reindex(etf.index), bench, etf, {r["c"]: r.get("s") for r in stocks},
                                             {r["c"]: r.get("cap") for r in stocks}, {r["c"]: r["n"] for r in stocks}, [r["c"] for r in stocks])
        write_json("us_rotation_stocks.json", rot_page)
    except Exception as e:  # noqa: BLE001
        log(f"미국 종목 순환 실패: {e}")
    write_json("us_market.json", {"asof": asof, "index": idx, "sectors": sectors, "periods": list(build_mod.PERIODS), "rotation": rot})
    try:
        import detect
        sg, lv = detect.build(c, px["high"].reindex(columns=tick), px["low"].reindex(columns=tick), stocks, "US", 0)
        for r in stocks:
            if r["c"] in lv:
                r.update(lv[r["c"]])
        write_json("us_signals.json", sg)
    except Exception as e:  # noqa: BLE001
        log(f"미국 기술 신호 실패: {e}")
    write_json("us_stocks.json", {"asof": asof, "rows": stocks})
    if regime:
        write_json("us_regime.json", regime)
    write_json("us_vcp.json", vcp)
    try:
        import setups
        su = setups.build(c, px["high"].reindex(columns=tick), px["low"].reindex(columns=tick), value, stocks, "US", 0)
        if su:
            write_json("us_setups.json", su)
    except Exception as e:  # noqa: BLE001
        log(f"미국 진입 자리 실패: {e}")
    if strat:
        strat("us_strategy.json", c, value, stocks, fin, 0, 0)
    try:
        import backtest
        bt = backtest.build(c, value, 0, 1e6, {r["c"]: r["n"] for r in stocks})
        if bt:
            write_json("bt_us.json", bt)
    except Exception as e:  # noqa: BLE001
        log(f"미국 백테스트 스냅샷 실패: {e}")

    panel = {"close": c, "open": px["open"].reindex(columns=tick), "high": px["high"].reindex(columns=tick),
             "low": px["low"].reindex(columns=tick), "value": value, "mcap": mcap}
    charts = signals.build_charts(panel, c, tick)
    try:
        sim = rotation.similar(c, tick, tick)
    except Exception as e:  # noqa: BLE001
        log(f"미국 닮은 종목 실패: {e}")
        sim = {}
    for t, row in charts.items():
        if t in rot_per:
            row["rrg"] = rot_per[t]
        if t in sim:
            row["peers"] = [{"c": pc, "r": rr, **({"q": rot_per[pc]["mkt"]} if "mkt" in rot_per.get(pc, {}) else {})} for pc, rr in sim[t]]
    arch = signals.build_charts(panel, c, tick, part="arch")
    for row in list(charts.values()) + list(arch.values()):
        if row.get("a"):
            row["a"] = [round(x * 100, 1) if x is not None else None for x in row["a"]]   # 억달러 → 백만달러
    try:
        import profiles
        prof = profiles.us_profiles(tick)
        for t, row in charts.items():
            pr = profiles.us_row(t, prof)
            if pr:
                row["profile"] = pr
    except Exception as e:  # noqa: BLE001
        log(f"미국 기업 소개 실패: {e}")
    sc = scorer(stocks, fin) if scorer else {}
    for t, row in charts.items():
        if t in fin:
            row["fin"] = {**fin[t], "val": valuation(fin[t], row["c"][-1]), **sc.get(t, {})}
    log(f"미국: {len(stocks)}종목, 국면 {regime.get('score') if regime else None}, VCP {len(vcp['rows'])}")
    return {"stocks": stocks, "charts": charts, "arch": arch}
