"""투자자별 순매수(수급): 외국인·기관합계의 종목별 일별 순매수 대금.

KRX(pykrx) 하루 2번 호출(외국인, 기관합계 × 전체 시장)로 전종목을 받는다.
store 패널(panel/flow_frgn.parquet, flow_inst.parquet)에 쌓아 두고, 빠진 날만 채운다.
값 단위: 억원.
"""
from __future__ import annotations

import time

import pandas as pd

from common import PANEL, log

INVESTORS = {"frgn": "외국인", "inst": "기관합계"}
LABEL = {"frgn": "외국인", "inst": "기관"}
KEEP = 250          # 보관 거래일
BACKFILL = 60       # 처음/빠진 날 채울 범위
PERIODS = {"1일": 1, "5일": 5, "20일": 20, "60일": 60}
TOP = 30


def load() -> dict[str, pd.DataFrame]:
    out = {}
    for k in INVESTORS:
        p = PANEL / f"flow_{k}.parquet"
        out[k] = pd.read_parquet(p) if p.exists() else pd.DataFrame()
    return out


def save(fl: dict[str, pd.DataFrame]) -> None:
    PANEL.mkdir(parents=True, exist_ok=True)
    for k, df in fl.items():
        if df.empty:
            continue
        df = df.sort_index().iloc[-KEEP:]
        df.columns = df.columns.astype(str)
        df.to_parquet(PANEL / f"flow_{k}.parquet")


def _day(ds: str, investor: str) -> pd.Series | None:
    from pykrx import stock

    df = stock.get_market_net_purchases_of_equities(ds, ds, "ALL", investor)
    if df is None or df.empty or "순매수거래대금" not in df:
        return None
    return (df["순매수거래대금"].astype(float) / 1e8).round(2)


def update(fl: dict[str, pd.DataFrame], dates: pd.DatetimeIndex, max_new: int = 80) -> dict[str, pd.DataFrame]:
    """거래일 목록(dates, 종가 패널 기준) 중 최근 BACKFILL일에서 빠진 날을 채운다."""
    want = list(dates.sort_values()[-BACKFILL:])
    have = set(fl["frgn"].index) & set(fl["inst"].index) if not fl["frgn"].empty and not fl["inst"].empty else set()
    todo = [d for d in want if d not in have][-max_new:]
    if not todo:
        return fl
    log(f"수급 수집: {len(todo)}일 ({todo[0]:%Y-%m-%d} ~ {todo[-1]:%Y-%m-%d})")
    rows = {k: {} for k in INVESTORS}
    for d in todo:
        ds = d.strftime("%Y%m%d")
        for k, inv in INVESTORS.items():
            try:
                s = _day(ds, inv)
            except Exception as e:  # noqa: BLE001
                log(f"  {ds} {inv} 실패: {e}")
                s = None
            if s is not None and s.abs().sum() > 0:
                rows[k][d] = s
            time.sleep(0.4)
    for k in INVESTORS:
        if rows[k]:
            new = pd.DataFrame(rows[k]).T
            new.columns = new.columns.astype(str)
            fl[k] = new if fl[k].empty else pd.concat([fl[k], new]).groupby(level=0).last().sort_index()
    return fl


def _streak(col: pd.Series) -> int:
    """마지막 날 부호가 이어진 일수. 순매수면 +, 순매도면 -."""
    v = col.dropna().values
    if not len(v) or v[-1] == 0:
        return 0
    sign, n = (1 if v[-1] > 0 else -1), 0
    for x in v[::-1]:
        if (x > 0) == (sign > 0) and x != 0:
            n += 1
        else:
            break
    return sign * n


def build(fl: dict[str, pd.DataFrame], stocks: list[dict]) -> tuple[dict, dict]:
    """flows.json 과 종목 차트에 붙일 일별 수급 {code: {d, f, i}} 를 만든다."""
    if fl["frgn"].empty or fl["inst"].empty:
        return {}, {}
    days = fl["frgn"].index.intersection(fl["inst"].index).sort_values()
    by = {r["c"]: r for r in stocks}
    codes = [c for c in by if c in fl["frgn"].columns or c in fl["inst"].columns]
    F = fl["frgn"].reindex(index=days, columns=codes).fillna(0)
    I = fl["inst"].reindex(index=days, columns=codes).fillna(0)

    streak = {"frgn": {c: _streak(F[c]) for c in codes}, "inst": {c: _streak(I[c]) for c in codes}}

    def row(c, v, extra=None):
        r = by[c]
        cap = r.get("cap") or 0
        return {"c": c, "n": r["n"], "m": r["m"], "s": r.get("s"), "p": r.get("p"), "r1d": r.get("r1d"), "rs": r.get("rs"),
                "v": round(float(v), 1), "pc": round(float(v) / cap * 100, 3) if cap else None,
                "sf": streak["frgn"].get(c, 0), "si": streak["inst"].get(c, 0), **(extra or {})}

    rank = {}
    for label, n in PERIODS.items():
        if len(days) < n:
            continue
        f, i = F.iloc[-n:].sum(), I.iloc[-n:].sum()
        out = {}
        for key, s in (("frgn", f), ("inst", i)):
            s = s[s != 0]
            out[LABEL[key]] = {"buy": [row(c, v) for c, v in s.nlargest(TOP).items() if v > 0],
                               "sell": [row(c, v) for c, v in s.nsmallest(TOP).items() if v < 0]}
        both = (f + i)[(f > 0) & (i > 0)]
        both_s = (f + i)[(f < 0) & (i < 0)]
        out["동반"] = {"buy": [row(c, v, {"f": round(float(f[c]), 1), "i": round(float(i[c]), 1)}) for c, v in both.nlargest(TOP).items()],
                      "sell": [row(c, v, {"f": round(float(f[c]), 1), "i": round(float(i[c]), 1)}) for c, v in both_s.nsmallest(TOP).items()]}
        # 시장 전체 합계 (외국인·기관)
        out["합계"] = {"외국인": round(float(f.sum()), 0), "기관": round(float(i.sum()), 0)}
        rank[label] = out

    # 날짜별 시장 전체 순매수 (최근 60일)
    tot = {"d": [d.strftime("%Y-%m-%d") for d in days[-60:]],
           "f": [round(float(x)) for x in F.iloc[-60:].sum(axis=1)],
           "i": [round(float(x)) for x in I.iloc[-60:].sum(axis=1)]}

    last = days[-60:]
    per = {}
    for c in codes:
        f_, i_ = F[c].iloc[-60:], I[c].iloc[-60:]
        if not (f_.abs().sum() or i_.abs().sum()):
            continue
        per[c] = {"d": [d.strftime("%Y-%m-%d") for d in last], "f": [round(float(x), 1) for x in f_], "i": [round(float(x), 1) for x in i_],
                  "sf": streak["frgn"][c], "si": streak["inst"][c]}
    out = {"asof": days[-1].strftime("%Y-%m-%d"), "days": len(days), "rank": rank, "total": tot}
    return out, per
