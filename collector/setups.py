"""진입 자리 스캐너 — 2022~26 백테스트에서 근거가 확인된 자리만.

1) 예상 진입: 추세 템플릿 통과 + 20일 고점 5% 안 + 최근 5일 고저 범위 6% 이하 + 오늘 거래대금이 50일 평균보다 적음.
   한국에서 60일 평균 +3.1%, 승률 35% (돌파 매수는 +1.6%, 18%).
2) 눌림 반전: 200일선 위 · 50일선 > 200일선 · RS 70 이상 종목이 52주 고점 대비 −10~25%에서
   5일 신저가를 찍고 고가 근처(종가 위치 0.7 이상)로 마감. 미국에서 60일 평균 +6.7%로 가장 좋았음.
3) 초기 전환: 가격 조건(이평선 위 · 저점 +25% · 고점 −25% 안 · RS 70)은 됐는데 느린 이평선 배열만 덜 된 종목,
   200일선이 오르는 중일 때만. 템플릿 8개를 다 채운 종목과 성과가 비슷하거나 나았음.
4) 과열 표시(한국): 5일 안 거래대금 5배 이상, 상승일 거래 쏠림(매집 비율) 상위 20%, 200일선 +50% 이상,
   돌파 시도 뒤 윗꼬리 마감. 한국에서는 이런 종목의 다음 60일 성과가 가장 나빴음.
5) 와인스타인 단계: 150일선과 그 20일 기울기(±2%)로 1~4단계. 3단계(선 위인데 평평)는 두 시장 모두 가장 나빴음.
투자 권유가 아니다.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

ANT_RANGE, ANT_WATCH_RANGE, ANT_NEAR = 0.06, 0.08, 0.95
PB_MIN, PB_MAX, PB_CLV, PB_DAYS = -0.25, -0.10, 0.7, 5
HEAT_VOL, HEAT_EXT, HEAT_ACC = 5.0, 1.5, 0.8
EARLY_MAX = 80


def _stage(p, m150, m150p) -> pd.Series:
    slope = m150 / m150p - 1
    above = p > m150
    g = pd.Series(np.select([above & (slope > 0.02), above, ~above & (slope < -0.02)], [2, 3, 4], 1), index=p.index)
    return g.where(m150.notna() & m150p.notna())


def build(close: pd.DataFrame, high: pd.DataFrame | None, low: pd.DataFrame | None, value: pd.DataFrame,
          stocks: list[dict], market: str = "KR", min_val20: float = 0.0) -> dict:
    by = {r["c"]: r for r in stocks}
    cols = [c for c in close.columns if c in by and (by[c].get("val20") or 0) >= min_val20]
    c = close[cols].iloc[-300:]
    if len(c) < 230:
        return {}
    hi = (high.reindex(index=c.index, columns=cols) if high is not None else c).fillna(c)
    lo = (low.reindex(index=c.index, columns=cols) if low is not None else c).fillna(c)
    v = value.reindex(index=c.index, columns=cols)
    ma = {n: c.rolling(n).mean() for n in (20, 50, 150, 200)}
    p = c.iloc[-1]
    m20, m50, m150, m200 = (ma[n].iloc[-1] for n in (20, 50, 150, 200))
    m200p, m150p = ma[200].iloc[-22], ma[150].iloc[-21]
    hi252 = c.iloc[-252:].max()
    lo252 = c.iloc[-252:].min()
    rs = pd.Series({k: by[k].get("rs") for k in cols}, dtype=float)
    price_ok = (p > m50) & (p > m150) & (p > m200) & (p >= lo252 * 1.25) & (p >= hi252 * 0.75) & (rs >= 70)
    slow = {"150일선 > 200일선": m150 > m200, "50일선 > 150일선": m50 > m150, "50일선 > 200일선": m50 > m200, "200일선 상승": m200 > m200p}
    slow_ok = pd.concat(slow, axis=1).all(axis=1)
    tt = price_ok & slow_ok
    stage = _stage(p, m150, m150p)

    h20 = hi.rolling(20).max().shift(1)
    v50 = v.rolling(50, min_periods=30).mean()
    clv = ((c - lo) / (hi - lo).replace(0, np.nan)).fillna(0.5)
    ud_up = v.where(c > c.shift(1)).iloc[-50:].sum()
    ud_dn = v.where(c < c.shift(1)).iloc[-50:].sum()
    acc = (ud_up / ud_dn.replace(0, np.nan))
    acc_rank = acc.where(p > m200).rank(pct=True)          # 200일선 위 종목끼리 비교

    # 과열 (한국)
    heat: dict[str, list[str]] = {}
    if market == "KR":
        vm5 = (v.iloc[-5:] / v50.shift(1).iloc[-5:]).max()
        wick = ((hi > h20) & (clv < 0.5)).iloc[-3:].any()
        flags = {"거래대금 5배 폭발": vm5 >= HEAT_VOL, "상승일 거래 쏠림 상위 20%": acc_rank >= HEAT_ACC,
                 "200일선 +50% 이상": p >= m200 * HEAT_EXT, "돌파 시도 뒤 윗꼬리": wick}
        for k in cols:
            f = [name for name, s in flags.items() if bool(s.get(k, False))]
            if f:
                heat[k] = f

    def base(k):
        r = by[k]
        return {"c": k, "n": r["n"], "m": r.get("m"), "s": r.get("s"), "p": float(p[k]), "rs": r.get("rs"), "cap": r.get("cap"),
                "r1d": r.get("r1d"), "stg": int(stage[k]) if pd.notna(stage.get(k)) else None, "heat": heat.get(k, [])}

    # 1) 예상 진입
    rng5 = (hi.iloc[-5:].max() - lo.iloc[-5:].min()) / p
    near = (p >= h20.iloc[-1] * ANT_NEAR) & (p <= h20.iloc[-1])
    vq = v.iloc[-1] / v50.iloc[-1]
    ant = []
    for k in cols:
        if not (tt[k] and near[k] and rng5[k] <= ANT_WATCH_RANGE):
            continue
        full = rng5[k] <= ANT_RANGE and vq[k] < 1
        stop = float(lo[k].iloc[-5:].min())
        ant.append({**base(k), "tier": "확인" if full else "관찰",
                    "miss": [x for x, ok in (("5일 범위 6% 이하", rng5[k] <= ANT_RANGE), ("조용한 날", vq[k] < 1)) if not ok],
                    "pivot": float(h20[k].iloc[-1]), "to_pivot": round(float((h20[k].iloc[-1] / p[k] - 1) * 100), 2),
                    "rng5": round(float(rng5[k] * 100), 1), "vq": round(float(vq[k] * 100)) if pd.notna(vq[k]) else None,
                    "stop": stop, "stop_pct": round((stop / float(p[k]) - 1) * 100, 1)})
    ant.sort(key=lambda x: (x["tier"] != "확인", bool(x["heat"]), x["to_pivot"], -(x["rs"] or 0)))

    # 2) 눌림 반전 (최근 3거래일 안에 나온 신호)
    relaxed = (p > m200) & (m50 > m200) & (rs >= 70)
    dd = c / c.rolling(252, min_periods=200).max() - 1
    newlow = lo < lo.rolling(5).min().shift(1)
    sig = (dd >= PB_MIN) & (dd <= PB_MAX) & newlow & (clv >= PB_CLV)
    pb = []
    dates = c.index
    for k in cols:
        if not relaxed[k]:
            continue
        hits = np.nonzero(sig[k].iloc[-PB_DAYS:].to_numpy())[0]
        if not len(hits):
            continue
        t = len(c) - PB_DAYS + int(hits[-1])
        stop = float(lo[k].iloc[t])
        if p[k] <= stop or p[k] > float(hi[k].iloc[t]) * 1.05:
            continue                                     # 신호일 저가를 깼거나, 신호일 고가보다 5% 넘게 달아났으면 제외
        pb.append({**base(k), "date": dates[t].strftime("%Y-%m-%d"), "ago": len(c) - 1 - t, "dd": round(float(dd[k].iloc[t] * 100), 1),
                   "clv": round(float(clv[k].iloc[t]), 2), "stop": stop, "stop_pct": round((stop / float(p[k]) - 1) * 100, 1),
                   "ma50": round(float((p[k] / m50[k] - 1) * 100), 1)})
    pb.sort(key=lambda x: (x["ago"], -(x["rs"] or 0)))

    # 3) 초기 전환
    early = []
    brk = (p > h20.iloc[-1]) & (v.iloc[-1] >= v50.shift(1).iloc[-1])
    for k in cols:
        if not (price_ok[k] and not slow_ok[k] and slow["200일선 상승"][k]):
            continue
        early.append({**base(k), "need": [n for n, s in slow.items() if not bool(s[k])], "brk": bool(brk[k]),
                      "ma200": round(float((p[k] / m200[k] - 1) * 100), 1), "hi52": by[k].get("hi52")})
    early.sort(key=lambda x: (not x["brk"], -(x["rs"] or 0)))

    stage_n = {str(g): int((stage == g).sum()) for g in (1, 2, 3, 4)}
    return {"asof": c.index[-1].strftime("%Y-%m-%d"), "market": market, "universe": len(cols),
            "anticip": ant, "pullback": pb, "early": early[:EARLY_MAX], "early_total": len(early),
            "tt": int(tt.sum()), "stage_n": stage_n, "heat_n": len(heat),
            "acc_q80": round(float(acc.where(p > m200).quantile(HEAT_ACC)), 3) if acc.where(p > m200).notna().any() else None,
            "rules": {"ant_range": ANT_RANGE * 100, "ant_watch": ANT_WATCH_RANGE * 100, "ant_near": round((1 - ANT_NEAR) * 100),
                      "pb_min": PB_MIN * 100, "pb_max": PB_MAX * 100, "pb_clv": PB_CLV, "pb_days": PB_DAYS, "min_val20": min_val20}}
