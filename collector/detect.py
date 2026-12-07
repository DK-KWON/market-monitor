"""기술 신호 탐지 — 2021~26 백테스트에서 같은 조건의 무작위 날보다 나았던 신호만.

한국
- 볼린저 하단 복귀: 200일선 위 종목이 전날 볼린저 하단(20일, 2σ) 밖에서 마감했다가 오늘 안으로 복귀.
  60일 평균 +1.4% (200일선 위 무작위 −0.8%), 승률 41% (38%). 며칠짜리 반등 매매로는 효과 없음 → 몇 주 이상 보유용.
- 볼린저 스퀴즈 돌파: 200일선 위, 최근 5일 안에 밴드 폭이 6개월 최저, 오늘 처음 상단 위 마감.
  60일 평균 +0.6% (−0.8%), 승률 40% (38%).
미국
- MACD 강세 다이버전스: 가격은 이전 저점보다 낮은데 MACD 히스토그램 저점은 높고, 히스토그램이 다시 오르기 시작.
  60일 평균 +7.4% (무작위 +4.1%), 승률 66% (58%). 여덟 신호 중 가장 좋았음.
- 볼린저 하단 복귀: 종가가 20일선 위로 올라오면 청산(최대 20일) → 평균 +1.0%, 승률 72%, 보유 10일 (무작위 +0.3%).
- RSI(2) 과매도(코너스): 200일선 위, 2일 RSI 10 미만으로 처음 내려온 날. 5일선 위 마감 때 청산 → 평균 +0.5%, 승률 68%, 4일.
제외(무작위보다 못하거나 같음): TTM 스퀴즈, 앵커드 VWAP, 터틀 55일 돌파, 한국 RSI(2)·MACD 다이버전스, 미국 볼린저 스퀴즈.
청산선: 한국은 샹들리에(22일 최고가 − 3×ATR)가 20일선보다 나았고, 미국은 50일선이 가장 나았다.
투자 권유가 아니다.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

RULES = {
    "bb_lower": {"name": "볼린저 하단 복귀", "style": "평균 회귀", "kind": "진입"},
    "bb_squeeze": {"name": "볼린저 스퀴즈 돌파", "style": "존 볼린저", "kind": "진입"},
    "macd_div": {"name": "MACD 강세 다이버전스", "style": "알렉산더 엘더", "kind": "진입"},
    "rsi2": {"name": "RSI(2) 과매도", "style": "래리 코너스", "kind": "단기"},
}
USE = {"KR": ["bb_lower", "bb_squeeze"], "US": ["macd_div", "bb_lower", "rsi2"]}
BT = {  # 백테스트 요약 (화면 설명용)
    "KR": {"bb_lower": {"hold": "60일", "avg": 1.4, "base": -0.8, "win": 41, "base_win": 38, "n": 5354},
           "bb_squeeze": {"hold": "60일", "avg": 0.6, "base": -0.8, "win": 40, "base_win": 38, "n": 1227}},
    "US": {"macd_div": {"hold": "60일", "avg": 7.4, "base": 4.1, "win": 66, "base_win": 58, "n": 3849},
           "bb_lower": {"hold": "20일선 회복까지(평균 10일)", "avg": 1.0, "base": 0.3, "win": 72, "base_win": 62, "n": 4047},
           "rsi2": {"hold": "5일선 회복까지(평균 4일)", "avg": 0.5, "base": 0.2, "win": 68, "base_win": 64, "n": 11198}},
}
EXIT = {"KR": {"name": "샹들리에", "desc": "22일 최고가 − 3×ATR(22) 아래 마감"}, "US": {"name": "50일선", "desc": "종가가 50일선 아래로 마감"}}
DAYS = 3


def build(close: pd.DataFrame, high: pd.DataFrame | None, low: pd.DataFrame | None, stocks: list[dict],
          market: str = "KR", min_val20: float = 0.0) -> tuple[dict, dict]:
    """(화면용 JSON, {종목: {ch|m50: 청산선}})"""
    by = {r["c"]: r for r in stocks}
    cols = [c for c in close.columns if c in by]
    c = close[cols].iloc[-300:]
    hi = (high.reindex(index=c.index, columns=cols) if high is not None else c).fillna(c)
    lo = (low.reindex(index=c.index, columns=cols) if low is not None else c).fillna(c)
    ma20, ma50, ma200 = (c.rolling(n).mean() for n in (20, 50, 200))
    sd = c.rolling(20).std()
    up, dn = ma20 + 2 * sd, ma20 - 2 * sd
    a200 = c > ma200
    sig = {}
    sig["bb_lower"] = (c.shift() < dn.shift()) & (c > dn) & a200
    bw = (up - dn) / ma20
    sq = (bw <= bw.rolling(126, min_periods=100).min() * 1.0001).rolling(5).max().fillna(0).astype(bool)
    sig["bb_squeeze"] = sq & (c > up) & (c.shift() <= up.shift()) & a200
    e12, e26 = c.ewm(span=12, adjust=False).mean(), c.ewm(span=26, adjust=False).mean()
    m = e12 - e26
    hist = m - m.ewm(span=9, adjust=False).mean()
    sig["macd_div"] = ((c.rolling(5).min() < c.shift(20).rolling(40).min()) & (c <= c.rolling(20).min()).rolling(5).max().fillna(0).astype(bool)
                       & (hist.rolling(5).min() > hist.shift(20).rolling(40).min()) & (hist > hist.shift()) & (hist.shift() <= hist.shift(2)) & (hist < 0))
    d = c.diff()
    g = d.clip(lower=0).ewm(alpha=0.5, adjust=False).mean()
    l_ = (-d.clip(upper=0)).ewm(alpha=0.5, adjust=False).mean()
    rsi2 = 100 - 100 / (1 + g / l_.replace(0, np.nan))
    sig["rsi2"] = (rsi2 < 10) & (rsi2.shift() >= 10) & a200

    tr = pd.concat([hi - lo, (hi - c.shift()).abs(), (lo - c.shift()).abs()]).groupby(level=0).max().reindex(c.index)
    atr = tr.rolling(22).mean()
    chand = hi.rolling(22).max() - 3 * atr

    rows = []
    dates = c.index
    for key in USE[market]:
        s = sig[key].iloc[-DAYS:]
        for k in cols:
            if (by[k].get("val20") or 0) < min_val20:
                continue
            hits = np.nonzero(s[k].fillna(False).to_numpy())[0]
            if not len(hits):
                continue
            t = len(c) - DAYS + int(hits[-1])
            r = by[k]
            extra = {}
            if key == "bb_lower":
                extra = {"band": round(float(dn[k].iloc[t]), 2), "ma20": round(float(ma20[k].iloc[-1]), 2)}
            elif key == "bb_squeeze":
                extra = {"band": round(float(up[k].iloc[t]), 2), "bw": round(float(bw[k].iloc[t] * 100), 1)}
            elif key == "rsi2":
                extra = {"rsi2": round(float(rsi2[k].iloc[t]), 1)}
            rows.append({"k": key, "c": k, "n": r["n"], "m": r.get("m"), "s": r.get("s"), "p": float(c[k].iloc[-1]), "r1d": r.get("r1d"),
                         "rs": r.get("rs"), "cap": r.get("cap"), "date": dates[t].strftime("%Y-%m-%d"), "ago": len(c) - 1 - t, **extra})
    rows.sort(key=lambda x: (x["ago"], USE[market].index(x["k"]), -(x.get("rs") or 0)))
    lv = {}
    last_ch, last_50 = chand.iloc[-1], ma50.iloc[-1]
    for k in cols:
        x = {}
        if market == "KR" and pd.notna(last_ch.get(k)):
            x["ch"] = round(float(last_ch[k]), 2)
        if pd.notna(last_50.get(k)):
            x["m50"] = round(float(last_50[k]), 2)
        if x:
            lv[k] = x
    return ({"asof": dates[-1].strftime("%Y-%m-%d"), "market": market, "days": DAYS,
             "rules": {k: {**RULES[k], "bt": BT[market][k]} for k in USE[market]}, "exit": EXIT[market], "rows": rows}, lv)
