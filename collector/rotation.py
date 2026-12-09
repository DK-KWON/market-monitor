"""업종 순환 지도 (RRG: Relative Rotation Graph, 단순화판).

업종 지수(시총가중) ÷ 시장 지수 = 상대강도(RS).
- RS-Ratio    : RS 가 최근 평균보다 얼마나 높은가 → 100 위면 시장보다 강함
- RS-Momentum : RS-Ratio 가 최근에 오르는 중인가 → 100 위면 강해지는 중
주간(5거래일) 간격, 꼬리 8주.

4분면: 선도(강함·강해짐) → 약화(강함·약해짐) → 후퇴(약함·약해짐) → 개선(약함·강해짐) → 다시 선도 (시계 방향으로 도는 경향)
"""
from __future__ import annotations

import numpy as np
import pandas as pd

WIN = 10     # RS 평균 기간 (주)
MOM = 4      # 모멘텀 비교 간격 (주)
TAIL = 6     # 그릴 꼬리 길이 (주)


def _quad(x: float, y: float) -> str:
    if x >= 100 and y >= 100:
        return "선도"
    if x >= 100:
        return "약화"
    if y >= 100:
        return "개선"
    return "후퇴"


def _rrg(levels: pd.DataFrame, bench: pd.Series) -> dict:
    wk = levels.iloc[::-1].iloc[::5].iloc[::-1]          # 마지막 날 기준 5거래일 간격
    b = bench.reindex(wk.index)
    rs = (wk.div(b, axis=0) * 100).ewm(span=3).mean()      # 주간 잡음 완화
    ratio = (100 * rs / rs.rolling(WIN).mean()).ewm(span=2).mean()
    mom = 100 * ratio / ratio.shift(MOM)
    # 축 범위를 비슷하게: 모멘텀 편차를 비율 편차 크기로 맞춤
    dx = (ratio - 100).abs().stack().median() or 1
    dy = (mom - 100).abs().stack().median() or 1
    mom = 100 + (mom - 100) * (dx / dy)
    out = []
    for name in wk.columns:
        x, y = ratio[name].dropna(), mom[name].dropna()
        idx = x.index.intersection(y.index)[-TAIL:]
        if len(idx) < 2:
            continue
        tail = [[round(float(x[d]), 2), round(float(y[d]), 2), d.strftime("%Y-%m-%d")] for d in idx]
        lx, ly = tail[-1][0], tail[-1][1]
        px, py = tail[-2][0], tail[-2][1]
        out.append({"name": name, "tail": tail, "quad": _quad(lx, ly),
                    "heading": round(float(np.degrees(np.arctan2(ly - py, lx - px))), 0),
                    "r4w": round(float((levels[name].iloc[-1] / levels[name].iloc[-21] - 1) * 100), 2) if len(levels) > 21 else None})
    return {"asof": wk.index[-1].strftime("%Y-%m-%d"), "rows": out}


def _kr_levels(close: pd.DataFrame, mcap: pd.DataFrame, sector_map: dict[str, str], days: int = 260):
    """업종별 시총가중 지수와 시장 지수 (일간)."""
    close = close.iloc[-(days + 1):]
    mcap = mcap.reindex(index=close.index, columns=close.columns)
    ret = close.pct_change(fill_method=None).clip(-0.3, 0.3)
    w = mcap.shift(1)
    sec = pd.Series(sector_map).reindex(close.columns)
    lv = {}
    for name in sorted(set(sec.dropna())):
        cols = sec.index[sec == name]
        if len(cols) < 5:
            continue
        r = (ret[cols] * w[cols]).sum(axis=1) / w[cols].where(ret[cols].notna()).sum(axis=1)
        lv[name] = (1 + r.fillna(0)).cumprod()
    levels = pd.DataFrame(lv).iloc[1:]
    rm = (ret * w).sum(axis=1) / w.where(ret.notna()).sum(axis=1)
    bench = (1 + rm.fillna(0)).cumprod().iloc[1:]
    return levels, bench


def kr(close: pd.DataFrame, mcap: pd.DataFrame, sector_map: dict[str, str], days: int = 260) -> dict:
    """close: 수정주가(보통주), mcap: 시가총액. 업종별 시총가중 일간 수익률로 지수를 만든다."""
    levels, bench = _kr_levels(close, mcap, sector_map, days)
    return _rrg(levels, bench)


PEERS, LEADS = 6, 5


def members(close: pd.DataFrame, bench: pd.Series, sector_levels: pd.DataFrame, sector_map: dict[str, str],
            caps: dict[str, float], names: dict[str, str], codes: list[str], top: int = 15) -> tuple[dict, dict]:
    """종목 순환 지도.
    - 업종 화면용: 업종마다 시총 상위 top 종목을 업종 지수 대비 / 시장 대비로 (같은 업종끼리 축 맞춤)
    - 종목 페이지용: 모든 대상 종목의 {mkt: 시장 대비, sec: 업종 대비}
    돌려주는 값: (업종 화면 JSON, {종목코드: 종목 행에 붙일 dict})"""
    c = close.reindex(columns=[x for x in codes if x in close.columns]).iloc[-len(sector_levels) - 1:]
    c = c.loc[:, c.iloc[-60:].notna().all() & c.iloc[0:1].notna().all()]
    sec = pd.Series(sector_map).reindex(c.columns)
    per: dict[str, dict] = {}
    page: dict[str, dict] = {}
    slim = lambda r: {k: r[k] for k in ("tail", "quad", "heading", "r4w")}
    mk = {r["name"]: r for r in _rrg(c, bench)["rows"]}
    for code, r in mk.items():
        per.setdefault(code, {})["mkt"] = slim(r)
    for name in sector_levels.columns:
        cols = list(sec.index[sec == name])
        if len(cols) < 3:
            continue
        sr = {r["name"]: r for r in _rrg(c[cols], sector_levels[name])["rows"]}
        for code, r in sr.items():
            per.setdefault(code, {})["sec"] = slim(r)
            per[code]["sname"] = name
        topc = sorted(cols, key=lambda x: -(caps.get(x) or 0))[:top]
        page[name] = {"sec": [{**sr[x], "name": names.get(x, x), "c": x} for x in topc if x in sr],
                      "mkt": [{**mk[x], "name": names.get(x, x), "c": x} for x in topc if x in mk]}
    # 종목 페이지 비교용: 최근 120일 일간 수익률 상관이 가장 높은 종목(시장 전체) + 같은 업종 시총 상위
    try:
        rr = c.pct_change(fill_method=None).iloc[-120:].clip(-0.3, 0.3)
        ok = rr.notna().sum() >= 100
        rr = rr.loc[:, ok]
        z = (rr - rr.mean()) / rr.std()
        z = z.fillna(0.0)
        corr = (z.T @ z).to_numpy() / (len(z) - 1)
        colsz = list(rr.columns)
        capv = np.array([caps.get(x) or 0 for x in colsz], float)
        big = capv >= np.nanpercentile(capv, 40)          # 비교 대상은 너무 작은 종목 제외
        for i, code in enumerate(colsz):
            if code not in per:
                continue
            cr = corr[i].copy()
            cr[i] = -9
            cr[~big] = -9
            order = np.argsort(-cr)[:PEERS]
            peers = [{"c": colsz[j], "corr": round(float(cr[j]), 2)} for j in order if cr[j] > 0.3]
            sname = per[code].get("sname")
            lead = []
            if sname:
                same = [x for x in sec.index[sec == sname] if x != code]
                lead = sorted(same, key=lambda x: -(caps.get(x) or 0))[:LEADS]
            ids = list(dict.fromkeys([p_["c"] for p_ in peers] + lead))
            per[code]["peers"] = peers
            per[code]["leads"] = lead
            per[code]["cmp"] = {x: {**per[x]["mkt"], "n": names.get(x, x)} for x in ids if x in per and "mkt" in per[x]}
    except Exception:  # noqa: BLE001
        pass
    return {"asof": c.index[-1].strftime("%Y-%m-%d"), "top": top, "sectors": page}, per


def us(close: pd.DataFrame, etfs: dict[str, str], bench: str = "SPY") -> dict:
    """미국 섹터 ETF 종가 패널(티커 열)."""
    have = [t for t in etfs if t in close.columns]
    if bench not in close.columns or not have:
        return {}
    c = close[have + [bench]].dropna(how="all").ffill().iloc[-261:]
    levels = c[have].rename(columns=etfs)
    return _rrg(levels, c[bench])


def similar(close: pd.DataFrame, codes: list[str], cand: list[str], k: int = 8, days: int = 250, min_obs: int = 180) -> dict[str, list]:
    """닮은 종목: 최근 1년 일간 수익률 상관계수가 가장 높은 종목 k개 (후보는 거래대금이 충분한 종목만).
    업종 분류보다 실제로 같이 움직이는 경쟁사·밸류체인을 잘 잡는다."""
    r = close.reindex(columns=[c for c in close.columns if c in set(codes) | set(cand)]).iloc[-(days + 1):].pct_change(fill_method=None).iloc[1:]
    r = r.clip(-0.3, 0.3)
    ok = r.notna().sum() >= min_obs
    r = r.loc[:, ok]
    z = (r - r.mean()) / r.std(ddof=0)
    z = z.fillna(0.0)
    cols = list(z.columns)
    Z = z.to_numpy()
    n = np.maximum((r.notna().astype(float).T @ r.notna().astype(float)).to_numpy(), 1)
    C = (Z.T @ Z) / n
    ci = [i for i, c in enumerate(cols) if c in set(cand)]
    out = {}
    for i, c in enumerate(cols):
        if c not in set(codes):
            continue
        row = C[i, ci]
        order = np.argsort(-row)
        res = []
        for j in order:
            p = cols[ci[j]]
            if p == c:
                continue
            res.append([p, round(float(row[j]), 2)])
            if len(res) >= k:
                break
        out[c] = res
    return out
