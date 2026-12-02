"""백테스트 놀이터용 월말 스냅샷.

매월 마지막 거래일마다 유동성 있는 종목의 팩터 값과 '다음 달 수익률'을 저장한다.
브라우저가 조건(RS·고점 근처·200일선·모멘텀·변동성·거래대금)을 바꿔 가며 월간 리밸런싱 성과를 즉석에서 계산한다.

열(정수로 저장해 파일을 작게):
  i    종목 번호 (codes 목록의 위치)
  rs   RS 백분위 (0~99)          m12  12-1개월 모멘텀 %
  r3   3개월 수익률 %            hi   52주 고점 대비 % (0 이하)
  ma   200일선 대비 % (없으면 null)  vo   60일 변동성(연율) %
  va   20일 평균 거래대금 (억 / 백만$)
  f    다음 달 수익률 ×10 (%, 소수 1자리). 마지막 달은 null
"""
from __future__ import annotations

import numpy as np
import pandas as pd

COLS = ["i", "rs", "m12", "r3", "hi", "ma", "vo", "va", "f"]


def _rs_pct(close: pd.DataFrame, t: int) -> pd.Series:
    def r(n):
        return close.iloc[t] / close.iloc[t - n] - 1 if t - n >= 0 else pd.Series(np.nan, index=close.columns)
    score = 0.4 * r(63) + 0.2 * r(126) + 0.2 * r(189) + 0.2 * r(252)
    if t < 252:   # 1년이 안 되면 있는 기간만
        score = r(min(63, t))
    return (score.rank(pct=True) * 99).round()


def build(close: pd.DataFrame, value: pd.DataFrame, min_val: float, unit: float, names: dict[str, str],
          min_days: int = 130, min_price: float = 0) -> dict:
    """close: 수정주가 패널, value: 거래대금 패널(원 또는 달러). min_val: 최소 20일 평균 거래대금(unit 단위)."""
    close = close.sort_index()
    value = value.reindex(index=close.index, columns=close.columns)
    idx = close.index
    ends = [i for i in range(len(idx) - 1) if idx[i].month != idx[i + 1].month] + [len(idx) - 1]
    ends = [i for i in ends if i >= min_days]
    if len(ends) < 2:
        return {}
    ff = close.ffill()                       # 상장폐지 종목은 마지막 가격으로 청산한 것으로 본다
    ret = close.pct_change(fill_method=None)
    vol = ret.rolling(60, min_periods=40).std() * np.sqrt(252) * 100
    ma200 = close.rolling(200, min_periods=200).mean()
    hi = close.rolling(252, min_periods=min(252, min_days)).max()
    va20 = value.rolling(20, min_periods=15).mean() / unit
    codes: list[str] = []
    pos: dict[str, int] = {}
    months = []
    for k, t in enumerate(ends):
        p = close.iloc[t]
        ok = p.notna() & (va20.iloc[t] >= min_val) & (p >= min_price)
        cols = p.index[ok]
        if len(cols) < 20:
            continue
        rs = _rs_pct(close[cols], t)
        m12 = (close[cols].iloc[t - 21] / close[cols].iloc[t - 252] - 1) * 100 if t >= 252 else pd.Series(np.nan, index=cols)
        r3 = (p[cols] / close[cols].iloc[t - 63] - 1) * 100
        h = (p[cols] / hi[cols].iloc[t] - 1) * 100
        m = (p[cols] / ma200[cols].iloc[t] - 1) * 100
        nxt = ends[k + 1] if k + 1 < len(ends) else None
        f = (ff[cols].iloc[nxt] / p[cols] - 1) * 100 if nxt is not None else pd.Series(np.nan, index=cols)
        rows = []
        for c in cols:
            if c not in pos:
                pos[c] = len(codes)
                codes.append(c)

            def iv(x, mul=1):
                return None if x is None or pd.isna(x) or np.isinf(x) else int(round(float(x) * mul))
            rows.append([pos[c], iv(rs[c]), iv(m12[c]), iv(r3[c]), iv(h[c]), iv(m[c]), iv(vol[c].iloc[t] if c in vol else None),
                         iv(va20[c].iloc[t]), iv(f[c], 10)])
        months.append({"d": idx[t].strftime("%Y-%m-%d"), "rows": rows})
    return {"cols": COLS, "codes": codes, "names": [names.get(c, c) for c in codes], "months": months}
