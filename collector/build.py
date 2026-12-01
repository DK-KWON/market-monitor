"""패널 → 사이트용 JSON 계산. 순수 계산만 하므로 데모 데이터로도 그대로 검증된다."""
from __future__ import annotations

import numpy as np
import pandas as pd

PERIODS = {"1일": 1, "1주": 5, "1개월": 21, "3개월": 63, "6개월": 126, "1년": 252}
EOK = 1e8  # 억원


def _ret(close: pd.DataFrame, n: int, shift: int = 0) -> pd.Series:
    """n 거래일 수익률(%). shift 만큼 과거 시점 기준."""
    if len(close) <= n + shift:
        return pd.Series(np.nan, index=close.columns)
    end = close.iloc[-1 - shift]
    start = close.iloc[-1 - shift - n]
    return (end / start - 1) * 100


def _pct_rank(s: pd.Series) -> pd.Series:
    """1~99 백분위 점수."""
    r = s.rank(pct=True)
    return (r * 98 + 1).round()


def _ibd_raw(close: pd.DataFrame, shift: int = 0) -> pd.Series:
    """IBD 방식 가중 상대강도: 최근 분기에 2배 가중. 이력이 짧으면 가능한 구간만 쓴다."""
    parts, weights = [], []
    for n, w in ((63, 2), (126, 1), (189, 1), (252, 1)):
        if len(close) > n + shift:
            parts.append(close.iloc[-1 - shift] / close.iloc[-1 - shift - n] * w)
            weights.append(w)
    if not parts:
        return pd.Series(np.nan, index=close.columns)
    return sum(parts) / sum(weights)


def build_stocks(panel: dict, info: dict, sectors: dict[str, str]) -> list[dict]:
    close = panel["close"].sort_index()
    value = panel["value"].sort_index()
    mcap = panel["mcap"].sort_index()
    markets, names = info.get("markets", {}), info.get("names", {})

    # 최신일에 시세가 있는 종목만 (상장폐지 제외)
    live = close.columns[close.iloc[-1].notna()]
    close, value, mcap = close[live], value.reindex(columns=live), mcap.reindex(columns=live)
    hist = close.notna().sum()

    df = pd.DataFrame(index=live)
    df["p"] = close.iloc[-1]
    for k, n in PERIODS.items():
        df[k] = _ret(close, n)
    df["cap"] = mcap.iloc[-1] / EOK
    df["val20"] = value.iloc[-20:].mean() / EOK

    rs_now = _pct_rank(_ibd_raw(close).where(hist > 63))
    rs_1w = _pct_rank(_ibd_raw(close, 5).where(hist > 68))
    df["rs"] = rs_now
    df["rs_chg"] = rs_now - rs_1w
    for n in (21, 63, 126):
        df[f"rs{n}"] = _pct_rank(_ret(close, n).where(hist > n))

    hi = close.iloc[-252:].max()
    df["hi52"] = (close.iloc[-1] / hi - 1) * 100
    for n in (50, 200):
        ma = close.iloc[-n:].mean() if len(close) >= n else pd.Series(np.nan, index=live)
        df[f"ma{n}"] = (close.iloc[-1] / ma - 1) * 100

    rows = []
    for code, r in df.iterrows():
        rows.append({"c": code, "n": names.get(code, code), "m": markets.get(code, ""), "s": sectors.get(code, "기타"),
                     "p": r["p"], "r1d": r["1일"], "r1w": r["1주"], "r1m": r["1개월"], "r3m": r["3개월"],
                     "r6m": r["6개월"], "r1y": r["1년"], "cap": r["cap"], "val20": r["val20"],
                     "rs": r["rs"], "rs_chg": r["rs_chg"], "rs21": r["rs21"], "rs63": r["rs63"], "rs126": r["rs126"],
                     "hi52": r["hi52"], "ma50": r["ma50"], "ma200": r["ma200"]})
    rows.sort(key=lambda x: -(x["cap"] or 0))
    return rows


KEY_OF = {"1일": "r1d", "1주": "r1w", "1개월": "r1m", "3개월": "r3m", "6개월": "r6m", "1년": "r1y"}


def build_sectors(stocks: list[dict]) -> dict:
    df = pd.DataFrame(stocks)
    df = df[df["s"] != "기타"]
    rows = []
    for name, g in df.groupby("s"):
        w = g["cap"].fillna(0)
        row = {"name": name, "n": len(g), "cap": w.sum(),
               "up_ratio": float((g["r1d"] > 0).mean() * 100),
               "leaders": g.nlargest(3, "cap")[["c", "n"]].to_dict("records")}
        for label, k in KEY_OF.items():
            v = g[k]
            m = v.notna() & (w > 0)
            row[label] = float(np.average(v[m], weights=w[m])) if m.any() else None
        rows.append(row)
    rows.sort(key=lambda r: -(r["cap"] or 0))
    return {"periods": list(PERIODS), "rows": rows}


def build_market(stocks: list[dict], index_hist: dict) -> dict:
    df = pd.DataFrame(stocks)
    breadth = {}
    for m in ("KOSPI", "KOSDAQ"):
        g = df[df["m"] == m]
        breadth[m] = {"up": int((g["r1d"] > 0).sum()), "down": int((g["r1d"] < 0).sum()),
                      "flat": int((g["r1d"] == 0).sum()),
                      "new_high": int((g["hi52"] >= -0.01).sum()),
                      "above_ma200": float((g["ma200"] > 0).mean() * 100) if len(g) else None}
    big = df[df["cap"] >= 1000]  # 시총 1,000억 이상만 (잡주 노이즈 제거)
    cols = ["c", "n", "m", "s", "p", "r1d", "cap", "val20"]
    movers = {
        "gainers": big.nlargest(10, "r1d")[cols].to_dict("records"),
        "losers": big.nsmallest(10, "r1d")[cols].to_dict("records"),
        "rs_up": big[big["rs"] >= 70].nlargest(10, "rs_chg")[cols + ["rs", "rs_chg"]].to_dict("records"),
    }
    return {"index": index_hist, "breadth": breadth, "movers": movers}


def brief_context(market: dict, sectors: dict, macro: dict, live: dict) -> dict:
    """Claude 에게 넘길 '사실' 묶음. 숫자는 전부 여기서 나오고, 모델은 해석만 한다."""
    def last(series, n=1):
        if not series or not series.get("v"):
            return None
        v = series["v"]
        return {"date": series["d"][-1], "value": v[-1],
                "chg_1d": round(v[-1] - v[-2], 3) if len(v) > 1 else None}

    idx = {k: last(v) for k, v in (market.get("index") or {}).items()}
    for k, v in idx.items():
        s = market["index"][k]["v"]
        if v and len(s) > 1:
            v["chg_pct_1d"] = round((s[-1] / s[-2] - 1) * 100, 2)
    sec = sorted(sectors.get("rows", []), key=lambda r: -(r.get("1일") or 0))
    pick = lambda r: {"섹터": r["name"], "1일": r.get("1일"), "1주": r.get("1주"), "1개월": r.get("1개월")}  # noqa: E731
    return {
        "live_indices": live or None,
        "close_indices": idx,
        "breadth": market.get("breadth"),
        "sector_top": [pick(r) for r in sec[:3]],
        "sector_bottom": [pick(r) for r in sec[-3:]],
        "gainers": [{"종목": x["n"], "코드": x["c"], "등락률": x["r1d"], "섹터": x["s"]} for x in market["movers"]["gainers"][:8]],
        "losers": [{"종목": x["n"], "코드": x["c"], "등락률": x["r1d"], "섹터": x["s"]} for x in market["movers"]["losers"][:8]],
        "macro": {k: last(v) for k, v in (macro or {}).items()},
    }
