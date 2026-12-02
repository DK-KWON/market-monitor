"""추가 스크린(모멘텀 · 저변동성 · 실적 가속)과 전략 성적표.

성적표는 과거 데이터로 5거래일마다 각 전략의 종목을 고르고, 그 뒤 20·60거래일 수익률이
같은 날 유동성 있는 전체 종목 평균보다 얼마나 높았는지(초과수익) 잰다.
매일 다시 계산하므로 "지금 장에서 어떤 방식이 통하는지"를 확인하는 용도다. 투자 권유가 아니다.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

STEP = 5             # 성적표: 5거래일마다 검사
RECENT_CHECKS = 12   # 최근 성적 = 마지막 12번 검사(약 3개월)


def _features(close: pd.DataFrame, value: pd.DataFrame, min_val: float) -> dict:
    """전략 계산에 쓰는 날짜×종목 표들."""
    ret = close.pct_change(fill_method=None)
    val20 = value.reindex_like(close).rolling(20, min_periods=10).mean()
    liq = (val20 >= min_val) & close.notna() & (close.notna().rolling(260, min_periods=1).sum() >= 250)
    ma50, ma150, ma200 = (close.rolling(n).mean() for n in (50, 150, 200))
    hi = close.rolling(252, min_periods=200).max()
    rs_raw = (2 * close / close.shift(63) + close / close.shift(126) + close / close.shift(189) + close / close.shift(252)) / 5
    trend = (close > ma50) & (ma50 > ma150) & (ma150 > ma200) & (ma200 > ma200.shift(21))

    def pr(x):  # 그날 유동성 종목 안에서의 백분위 (0~1)
        return x.where(liq).rank(axis=1, pct=True)

    return {"liq": liq, "ret": ret, "mom": close.shift(21) / close.shift(252) - 1, "rs": pr(rs_raw), "trend": trend,
            "near_hi": close / hi, "vol60": ret.rolling(60, min_periods=40).std() * np.sqrt(252) * 100, "pr": pr,
            "r5": close / close.shift(5) - 1}


def _signals(f: dict) -> dict[str, pd.DataFrame]:
    pr, liq = f["pr"], f["liq"]
    return {
        "모멘텀": pr(f["mom"]) >= 0.9,
        "RS 상위": f["rs"] >= 0.9,
        "추세 + RS": (f["rs"] >= 0.8) & f["trend"] & liq,
        "신고가 근접": (f["near_hi"] >= 0.98) & liq,
        "저변동성": pr(-f["vol60"]) >= 0.8,
        "단기 반전": pr(f["r5"]) <= 0.1,
    }


DESC = {
    "모멘텀": "12개월 수익률(최근 1개월 제외) 상위 10%",
    "RS 상위": "IBD 방식 RS 상위 10%",
    "추세 + RS": "RS 상위 20% + 미너비니 추세 템플릿",
    "신고가 근접": "52주 고점 2% 이내",
    "저변동성": "60일 변동성 하위 20%",
    "단기 반전": "최근 1주 하락 상위 10%",
}


def scorecard(close: pd.DataFrame, value: pd.DataFrame, min_val: float) -> dict:
    """전략별 과거 초과수익 (전체 기간 · 최근)."""
    close = close.sort_index()
    f = _features(close, value, min_val)
    sig = _signals(f)
    liq = f["liq"]
    f20 = close.shift(-20) / close - 1
    f60 = close.shift(-60) / close - 1
    T = len(close)
    d20 = list(range(260, T - 20, STEP))
    d60 = [t for t in d20 if t < T - 60]
    if len(d60) < 4:
        return {}

    def excess(mask, fwd, t):
        m = mask.iloc[t].fillna(False) & liq.iloc[t]
        if not m.any():
            return None
        base = fwd.iloc[t][liq.iloc[t]].mean()
        x = fwd.iloc[t][m]
        return float(x.mean() - base) * 100, float((x > base).mean()) * 100, int(m.sum())

    rows = []
    for name, mask in sig.items():
        e60 = [x for x in (excess(mask, f60, t) for t in d60) if x]
        e20 = [x for x in (excess(mask, f20, t) for t in d20) if x]
        if not e60:
            continue
        a60 = np.array([x[0] for x in e60])
        rec = [x[0] for x in e20[-RECENT_CHECKS:]]
        rows.append({"name": name, "desc": DESC[name], "n": round(float(np.mean([x[2] for x in e60]))),
                     "ex60": round(float(a60.mean()), 2), "win": round(float((a60 > 0).mean() * 100)),
                     "hit": round(float(np.mean([x[1] for x in e60]))),
                     "ex20_recent": round(float(np.mean(rec)), 2) if rec else None,
                     "series": [round(x, 2) for x in a60[-40:].tolist()]})
    rows.sort(key=lambda r: -r["ex60"])
    return {"from": close.index[d60[0]].strftime("%Y-%m-%d"), "to": close.index[d60[-1]].strftime("%Y-%m-%d"),
            "checks": len(d60), "recent_from": close.index[d20[-min(RECENT_CHECKS, len(d20))]].strftime("%Y-%m-%d"),
            "base60": round(float(np.nanmean([f60.iloc[t][liq.iloc[t]].mean() for t in d60]) * 100), 2),
            "min_val": min_val, "rows": rows}


def screens(close: pd.DataFrame, value: pd.DataFrame, stocks: list[dict], min_val: float, limit: int = 100) -> dict:
    """오늘 기준 모멘텀 · 저변동성 종목."""
    close = close.sort_index()
    f = _features(close, value, min_val)
    by = {r["c"]: r for r in stocks}
    liq = f["liq"].iloc[-1]
    mom, vol = f["mom"].iloc[-1], f["vol60"].iloc[-1]
    trend = f["trend"].iloc[-1]

    def base(code):
        r = by[code]
        return {k: r.get(k) for k in ("c", "n", "m", "s", "p", "rs", "cap", "hi52", "r1d", "r3m", "per", "val20")}

    codes = [c for c in close.columns if liq.get(c, False) and c in by]
    m = mom.reindex(codes).dropna().sort_values(ascending=False)
    top = m.iloc[:max(1, len(m) // 10)].iloc[:limit]
    mom_rows = [{**base(c), "mom": round(float(m[c] * 100), 1), "vol": round(float(vol[c]), 1) if pd.notna(vol[c]) else None,
                 "trend": bool(trend.get(c, False))} for c in top.index]
    v = vol.reindex(codes).dropna().sort_values()
    low = v.iloc[:max(1, len(v) // 5)].iloc[:limit]
    low_rows = [{**base(c), "vol": round(float(v[c]), 1), "mom": round(float(mom[c] * 100), 1) if pd.notna(mom.get(c)) else None,
                 "trend": bool(trend.get(c, False))} for c in low.index]
    return {"asof": close.index[-1].strftime("%Y-%m-%d"), "min_val": min_val, "momentum": mom_rows, "lowvol": low_rows}


def earnings_accel(stocks: list[dict], fin: dict[str, dict], min_val20: float = 0.0, min_yoy: float = 20.0) -> list[dict]:
    """실적 가속 (CAN SLIM 의 C·A 단순화).
    최근 분기 영업이익이 1년 전 같은 분기보다 min_yoy% 이상 늘고 매출도 늘었으며, 흑자인 종목.
    직전 분기보다 증가율이 더 높으면 '가속'으로 표시한다."""
    def yoy(a, i):
        if a is None or i < 4 or i >= len(a):
            return None
        x, y = a[i], a[i - 4]
        if x is None or y is None or y <= 0:
            return None
        return (x / y - 1) * 100

    out = []
    for r in stocks:
        f = fin.get(r["c"])
        if not f or not f.get("q") or not f.get("op") or not f.get("rev"):
            continue
        if (r.get("val20") or 0) < min_val20:              # val20 단위는 stocks 와 같음(억원·억달러)
            continue
        i = len(f["q"]) - 1
        op, rev = f["op"], f["rev"]
        if op[i] is None or op[i] <= 0:
            continue
        g, g_prev, rg = yoy(op, i), yoy(op, i - 1), yoy(rev, i)
        if g is None or g < min_yoy or rg is None or rg <= 0:
            continue
        g_prev2 = yoy(op, i - 2)
        accel = g_prev is not None and g > g_prev
        streak = sum(1 for k in range(i, i - 4, -1) if (yoy(op, k) or -1) >= min_yoy)
        out.append({k: r.get(k) for k in ("c", "n", "m", "s", "p", "rs", "cap", "hi52", "r1d", "r3m", "per")} |
                   {"q": f["q"][i], "op_yoy": round(g, 1), "op_yoy_prev": round(g_prev, 1) if g_prev is not None else None,
                    "op_yoy_prev2": round(g_prev2, 1) if g_prev2 is not None else None,
                    "rev_yoy": round(rg, 1), "accel": accel, "streak": streak,
                    "opm": round(op[i] / rev[i] * 100, 1) if rev[i] else None})
    out.sort(key=lambda x: (not x["accel"], -(x["rs"] or 0)))
    return out


def similar(close: pd.DataFrame, value: pd.DataFrame, min_val: float) -> dict:
    """'비슷한 상황에서는?' — 52주 고점 대비 하락 폭 구간별로, 과거에 그 구간에 있던 종목들의
    20·60거래일 뒤 수익률 분포 (5거래일마다 표본)."""
    close = close.sort_index()
    f = _features(close, value, min_val)
    liq = f["liq"]
    dd = (close / close.rolling(252, min_periods=200).max() - 1) * 100
    f20 = (close.shift(-20) / close - 1) * 100
    f60 = (close.shift(-60) / close - 1) * 100
    edges = [0, -10, -25, -40, -55, -100]
    buckets = []
    T = len(close)
    for hi, lo in zip(edges[:-1], edges[1:]):
        s60, s20 = [], []
        for t in range(252, T - 20, STEP):
            m = liq.iloc[t] & (dd.iloc[t] <= hi) & (dd.iloc[t] > lo)
            if t < T - 60:
                s60 += f60.iloc[t][m].dropna().tolist()
            s20 += f20.iloc[t][m].dropna().tolist()
        if len(s60) < 30:
            continue
        a = np.array(s60)
        buckets.append({"hi": hi, "lo": lo, "n": int(len(a)), "med60": round(float(np.median(a)), 1),
                        "pos60": round(float((a > 0).mean() * 100)), "p10": round(float(np.percentile(a, 10)), 1),
                        "p90": round(float(np.percentile(a, 90)), 1), "med20": round(float(np.median(s20)), 1) if s20 else None})
    return {"from": close.index[252].strftime("%Y-%m-%d") if T > 252 else None, "to": close.index[-1].strftime("%Y-%m-%d"),
            "buckets": buckets}
