"""공매도: 종목별 일별 공매도 거래 비중·대금과 공매도 잔고 비중·금액 (KRX, pykrx).

- 거래 비중(%)   : 그날 거래대금 중 공매도 비중. 당일 확정
- 잔고 비중(%)   : 상장주식 중 공매도 잔고 비중. KRX 가 2거래일 늦게 공개 → 빈 날은 다음 실행에서 다시 채움
panel/short_*.parquet 에 쌓고 빠진 날만 받는다.
"""
from __future__ import annotations

import time

import pandas as pd

from common import PANEL, log

FIELDS = ("tr", "tv", "br", "bv")   # 거래 비중(%), 거래대금(억), 잔고 비중(%), 잔고 금액(억)
KEEP = 250
BACKFILL = 60
TOP = 30


def load() -> dict[str, pd.DataFrame]:
    out = {}
    for f in FIELDS:
        p = PANEL / f"short_{f}.parquet"
        out[f] = pd.read_parquet(p) if p.exists() else pd.DataFrame()
    return out


def save(sh: dict[str, pd.DataFrame]) -> None:
    PANEL.mkdir(parents=True, exist_ok=True)
    for f, df in sh.items():
        if df.empty:
            continue
        df = df.sort_index().iloc[-KEEP:]
        df.columns = df.columns.astype(str)
        df.to_parquet(PANEL / f"short_{f}.parquet")


def _trade(ds: str) -> pd.DataFrame | None:
    from pykrx import stock

    frames = []
    for mkt in ("KOSPI", "KOSDAQ"):
        df = stock.get_shorting_value_by_ticker(ds, mkt)
        time.sleep(0.4)
        if df is None or df.empty or df["공매도"].sum() == 0:
            return None
        frames.append(pd.DataFrame({"tr": df["비중"].astype(float), "tv": (df["공매도"].astype(float) / 1e8).round(2)}))
    return pd.concat(frames)


def _balance(ds: str) -> pd.DataFrame | None:
    from pykrx import stock

    frames = []
    for mkt in ("KOSPI", "KOSDAQ"):
        df = stock.get_shorting_balance_by_ticker(ds, mkt)
        time.sleep(0.4)
        if df is None or df.empty or df["공매도금액"].sum() == 0:
            return None
        frames.append(pd.DataFrame({"br": df["비중"].astype(float), "bv": (df["공매도금액"].astype(float) / 1e8).round(2)}))
    return pd.concat(frames)


def _put(sh, d, df):
    for f in df.columns:
        new = df[[f]].T
        new.index = [d]
        new.columns = new.columns.astype(str)
        sh[f] = new if sh[f].empty else pd.concat([sh[f], new]).groupby(level=0).last().sort_index()


def update(sh: dict[str, pd.DataFrame], dates: pd.DatetimeIndex, max_new: int = 80) -> dict[str, pd.DataFrame]:
    want = list(dates.sort_values()[-BACKFILL:])
    have_t = set(sh["tr"].index) if not sh["tr"].empty else set()
    have_b = set(sh["br"].index) if not sh["br"].empty else set()
    todo_t = [d for d in want if d not in have_t][-max_new:]
    todo_b = [d for d in want if d not in have_b][-max_new:]
    if todo_t or todo_b:
        log(f"공매도 수집: 거래 {len(todo_t)}일, 잔고 {len(todo_b)}일")
    for d in todo_t:
        try:
            df = _trade(d.strftime("%Y%m%d"))
            if df is not None:
                _put(sh, d, df)
        except Exception as e:  # noqa: BLE001
            log(f"  공매도 거래 {d:%Y%m%d} 실패: {e}")
    for d in todo_b:
        try:
            df = _balance(d.strftime("%Y%m%d"))
            if df is not None:
                _put(sh, d, df)
        except Exception as e:  # noqa: BLE001
            log(f"  공매도 잔고 {d:%Y%m%d} 실패: {e}")
    return sh


def build(sh: dict[str, pd.DataFrame], stocks: list[dict], min_val20: float = 10) -> tuple[dict, dict]:
    """shorts.json (순위) 과 종목별 60일 시계열 {code: {d, tr, br}}."""
    if sh["tr"].empty:
        return {}, {}
    by = {r["c"]: r for r in stocks}
    codes = [c for c in by if c in sh["tr"].columns]
    TR = sh["tr"].reindex(columns=codes)
    BR = sh["br"].reindex(columns=codes) if not sh["br"].empty else pd.DataFrame(columns=codes)
    BV = sh["bv"].reindex(columns=codes) if not sh["bv"].empty else pd.DataFrame(columns=codes)
    liquid = [c for c in codes if (by[c].get("val20") or 0) >= min_val20]

    def row(c, **extra):
        r = by[c]
        return {"c": c, "n": r["n"], "m": r["m"], "s": r.get("s"), "r1d": r.get("r1d"), "r1m": r.get("r1m"), "rs": r.get("rs"),
                **{k: (round(float(v), 2) if v is not None and pd.notna(v) else None) for k, v in extra.items()}}

    tr1 = TR.iloc[-1]
    tr5 = TR.iloc[-5:].mean()
    lists = {}
    lists["거래 비중"] = [row(c, tr=tr1[c], tr5=tr5[c], br=BR[c].dropna().iloc[-1] if c in BR and BR[c].notna().any() else None)
                       for c in tr5[liquid].dropna().nlargest(TOP).index]
    if not BR.empty and BR.notna().any().any():
        last = BR.ffill().iloc[-1]
        prev = BR.ffill().iloc[-21] if len(BR) > 21 else BR.ffill().iloc[0]
        chg = (last - prev)[liquid].dropna()
        lists["잔고 비중"] = [row(c, br=last[c], dbr=chg.get(c), bv=BV[c].ffill().iloc[-1] if c in BV else None, tr5=tr5.get(c))
                           for c in last[liquid].dropna().nlargest(TOP).index]
        lists["잔고 증가"] = [row(c, br=last[c], dbr=chg[c], tr5=tr5.get(c)) for c in chg.nlargest(TOP).index if chg[c] > 0]
        # 숏커버 후보: 잔고 비중이 줄고 주가가 오른 종목
        cover = [c for c in chg.nsmallest(TOP * 3).index if chg[c] < 0 and (by[c].get("r1m") or 0) > 0][:TOP]
        lists["잔고 감소"] = [row(c, br=last[c], dbr=chg[c], tr5=tr5.get(c)) for c in cover]
    asof_b = BR.dropna(how="all").index[-1].strftime("%Y-%m-%d") if not BR.empty and BR.notna().any().any() else None
    out = {"asof": TR.index[-1].strftime("%Y-%m-%d"), "asof_bal": asof_b, "lists": lists,
           "market": {"d": [d.strftime("%Y-%m-%d") for d in TR.index[-60:]],
                      "tv": [round(float(x)) for x in sh["tv"].reindex(index=TR.index[-60:], columns=codes).sum(axis=1)]}}
    per = {}
    days = TR.index[-60:]
    for c in codes:
        t = TR[c].reindex(days)
        b = BR[c].reindex(days) if c in BR else pd.Series(index=days, dtype=float)
        if t.fillna(0).abs().sum() == 0 and b.fillna(0).abs().sum() == 0:
            continue
        per[c] = {"d": [d.strftime("%Y-%m-%d") for d in days],
                  "tr": [None if pd.isna(x) else round(float(x), 2) for x in t],
                  "br": [None if pd.isna(x) else round(float(x), 3) for x in b]}
    return out, per
