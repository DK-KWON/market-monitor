"""기업 한눈에 점수 (성장 · 수익성 · 재무 안정 · 가격 매력 · 배당) + 같은 업종 중간값.

각 점수는 같은 시장(국내/미국) 전체 종목 안에서의 백분위(0~100, 높을수록 좋음)다.
- 성장: 매출 증가율 (최근 4분기 합 ÷ 그 전 4분기 합, 없으면 최근 분기 전년비)
- 수익성: 영업이익률과 ROE 백분위의 평균
- 재무 안정: 부채비율이 낮을수록 높음 (부채 정보가 없으면 비움)
- 가격 매력: PER 이 낮을수록 높음 (적자면 0)
- 배당: 배당수익률 (배당이 없으면 0)
"""
from __future__ import annotations

import statistics as st


def _ttm(a, k=0):
    """끝에서 k분기 앞까지 4분기 합 (값이 모두 있어야)."""
    if not a:
        return None
    x = a[len(a) - 4 - k: len(a) - k] if len(a) - k >= 4 else []
    return sum(x) if len(x) == 4 and all(v is not None for v in x) else None


def metrics(row: dict, f: dict | None) -> dict:
    f = f or {}
    rev, op, ni = f.get("rev") or [], f.get("op") or [], f.get("ni") or []
    r0, r1 = _ttm(rev), _ttm(rev, 4)
    revg = (r0 / r1 - 1) * 100 if r0 and r1 and r1 > 0 else None
    if revg is None and len(rev) >= 5 and rev[-1] is not None and rev[-5] and rev[-5] > 0:
        revg = (rev[-1] / rev[-5] - 1) * 100
    o0, n0 = _ttm(op), _ttm(ni)
    opm = o0 / r0 * 100 if o0 is not None and r0 and r0 > 0 else None
    eq, liab = f.get("equity"), f.get("liab")
    roe = n0 / eq * 100 if n0 is not None and eq and eq > 0 else (row.get("roe"))
    debt = liab / eq * 100 if liab is not None and eq and eq > 0 else None
    return {"revg": revg, "opm": opm, "roe": roe, "debt": debt,
            "per": row.get("per"), "pbr": row.get("pbr"), "div": row.get("div")}


def _pct(values: list[float], v: float | None) -> float | None:
    if v is None or not values:
        return None
    below = sum(1 for x in values if x < v)
    same = sum(1 for x in values if x == v)
    return round((below + same / 2) / len(values) * 100)


def build(stocks: list[dict], fin: dict[str, dict]) -> dict[str, dict]:
    """{code: {"score": {...}, "m": {...}, "peer": {...}}} — 실적이 있는 종목만."""
    M = {r["c"]: metrics(r, fin.get(r["c"])) for r in stocks if fin.get(r["c"])}
    col = lambda k, cond=lambda x: True: [m[k] for m in M.values() if m[k] is not None and cond(m[k])]
    revg, opm, roe, debt = col("revg"), col("opm"), col("roe"), col("debt")
    per = col("per", lambda x: x > 0)
    div = col("div", lambda x: x > 0)
    sector = {r["c"]: r.get("s") for r in stocks}
    by_sec: dict[str, list[dict]] = {}
    for c, m in M.items():
        by_sec.setdefault(sector.get(c), []).append(m)

    def med(lst, k, cond=lambda x: True):
        x = [m[k] for m in lst if m[k] is not None and cond(m[k])]
        return round(st.median(x), 2) if len(x) >= 3 else None

    peers = {s: {"n": len(lst), "revg": med(lst, "revg"), "opm": med(lst, "opm"), "roe": med(lst, "roe"),
                 "debt": med(lst, "debt"), "per": med(lst, "per", lambda x: 0 < x < 300), "pbr": med(lst, "pbr", lambda x: x > 0)}
             for s, lst in by_sec.items()}
    out = {}
    for c, m in M.items():
        p_opm, p_roe = _pct(opm, m["opm"]), _pct(roe, m["roe"])
        prof = [x for x in (p_opm, p_roe) if x is not None]
        score = {
            "growth": _pct(revg, m["revg"]),
            "profit": round(sum(prof) / len(prof)) if prof else None,
            "stable": 100 - _pct(debt, m["debt"]) if m["debt"] is not None else None,
            "value": (100 - _pct(per, m["per"])) if m["per"] and m["per"] > 0 else (0 if m["per"] is None and (m.get("opm") or 0) < 0 else None),
            "div": _pct(div, m["div"]) if m["div"] and m["div"] > 0 else 0,
        }
        out[c] = {"score": score, "m": {k: (round(v, 2) if isinstance(v, float) else v) for k, v in m.items()},
                  "peer": {**peers.get(sector.get(c), {}), "sector": sector.get(c)}}
    return out
