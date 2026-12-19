"""API 키 없이 사이트를 미리 보기 위한 가짜 데이터. 모든 값은 무작위로 만든 예시다."""
from __future__ import annotations

from datetime import timedelta

import numpy as np
import pandas as pd

import build
import signals
from common import now_kst, write_json

SECTORS = ["IT", "산업재", "소재", "금융", "건강관리", "경기관련소비재", "커뮤니케이션서비스", "필수소비재", "에너지", "유틸리티"]


def _vcp_path(rng, days: int) -> np.ndarray:
    """VCP 모양 예시 경로: 1년 상승 후 진폭이 18% → 10% → 5% 로 줄어드는 횡보."""
    up = np.cumsum(rng.normal(0.0035, 0.012, days - 60))
    base = up[-1]
    segs = []
    for depth in (0.18, 0.10, 0.05):
        t = np.linspace(0, np.pi, 20)
        segs.append(base + np.log(1 - depth * np.sin(t)))
    return np.exp(np.concatenate([up, *segs]))


def run(n_stocks: int = 600, days: int = 300, seed: int = 7):
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(end=now_kst().date(), periods=days)
    codes = [f"{100000 + i * 10:06d}" for i in range(n_stocks)]
    sec_of = {c: SECTORS[min(int(rng.exponential(2.5)), 9)] for c in codes}
    drift = {s: rng.normal(0.0004, 0.0008) for s in SECTORS}
    rets = np.column_stack([rng.normal(drift[sec_of[c]], rng.uniform(0.012, 0.035), days) for c in codes])
    close = pd.DataFrame(1000 * rng.lognormal(3, 1, n_stocks) * np.exp(np.cumsum(rets, axis=0)), index=dates, columns=codes)
    names = {c: f"예시종목{i + 1:03d}" for i, c in enumerate(codes)}
    # VCP 예시 3종목
    for k, c in enumerate(codes[:3]):
        close[c] = 20000 * (k + 1) * _vcp_path(rng, days)
    shares = pd.DataFrame(np.tile(rng.lognormal(17, 1.2, n_stocks), (days, 1)), index=dates, columns=codes)
    # 액면분할 예시: 10번째 종목이 200일째에 1:5 분할
    c = codes[10]
    close.loc[dates[200]:, c] /= 5
    shares.loc[dates[200]:, c] *= 5
    names[c] = "예시분할종목"
    # 걸러져야 할 종목: 우선주 2, 스팩 1
    for code, nm in (("100005", "예시종목001우"), ("100007", "예시종목002우B"), ("100020", "예시제1호스팩")):
        if code in close:
            continue
        close[code] = close[codes[0]] * 0.6
        shares[code] = 1e6
        names[code] = nm
        sec_of[code] = "IT"
    mcap = close * shares
    value = mcap * rng.uniform(0.002, 0.02, close.shape)
    value[codes[:3]] *= np.r_[np.ones(days - 10), np.full(10, 0.5)][:, None]   # VCP 예시는 최근 거래대금 감소
    c0 = close.round(0)
    prev = c0.shift(1).fillna(c0)
    prev.loc[dates[200], codes[10]] = c0.loc[dates[200], codes[10]]   # 분할일 시가는 분할 후 가격 기준
    op = (prev * (1 + rng.normal(0, 0.006, close.shape))).round(0)
    hi = np.maximum(op, c0) * (1 + np.abs(rng.normal(0, 0.008, close.shape)))
    lo = np.minimum(op, c0) * (1 - np.abs(rng.normal(0, 0.008, close.shape)))
    panel = {"close": c0, "value": value, "mcap": mcap, "open": op, "high": hi.round(0), "low": lo.round(0)}
    info = {"markets": {c: ("KOSPI" if i % 3 else "KOSDAQ") for i, c in enumerate(close.columns)}, "names": names}

    adj, events = signals.adjust_close(panel["close"], panel["mcap"])
    keep = [c for c in adj.columns if signals.is_common(c, names.get(c, ""))]
    clean = {"close": adj[keep], "value": panel["value"][keep], "mcap": panel["mcap"][keep]}
    print(f"수정주가 이벤트 {len(events)}건 {events[:2]}, 보통주 {len(keep)}/{adj.shape[1]}")

    stocks = build.build_stocks(clean, info, sec_of)
    sector = build.build_sectors(stocks)

    d3 = pd.bdate_range(end=now_kst().date(), periods=750)
    walk = lambda base, vol: (base * np.exp(np.cumsum(rng.normal(0.0003, vol, len(d3))))).round(2).tolist()  # noqa: E731
    ds = [d.strftime("%Y-%m-%d") for d in d3]
    amt = lambda: (rng.lognormal(0, 0.25, len(d3)) * 1e13).round(-8).tolist()  # noqa: E731
    index = {"KOSPI": {"d": ds, "v": walk(2500, 0.011), "a": amt()}, "KOSDAQ": {"d": ds, "v": walk(800, 0.014), "a": amt()}}
    market = build.build_market(stocks, index)
    asof = dates[-1].strftime("%Y-%m-%d")
    market["asof"] = sector["asof"] = asof
    regime = signals.build_regime(clean["close"], index)
    vcp = signals.build_vcp(clean["close"], clean["value"], stocks)
    print(f"국면 점수 {regime['score']:.1f} {regime['exposure']}, 분배일 {[len(x) for x in regime['distribution'].values()]}, FTD {regime['ftd']['state']}, VCP {len(vcp['rows'])}")

    def series(base, vol, unit, src):
        return {"d": ds, "v": (base + np.cumsum(rng.normal(0, vol, len(d3)))).round(3).tolist(), "unit": unit, "src": src}
    macro = {
        "기준금리": {"d": ds, "v": [3.5] * 300 + [3.25] * 200 + [3.0] * 250, "unit": "%", "src": "예시"},
        "국고채 3년": series(3.0, 0.02, "%", "예시"), "국고채 10년": series(3.2, 0.02, "%", "예시"),
        "원/달러": series(1350, 4, "원", "예시"), "원/100엔": series(920, 3, "원", "예시"),
        "미 국채 2년": series(4.2, 0.03, "%", "예시"), "미 국채 10년": series(4.3, 0.03, "%", "예시"),
        "CPI (전년비)": {**series(3.0, 0.03, "%", "예시"), "group": "미국 물가·고용"},
        "실업률": {**series(4.1, 0.02, "%", "예시"), "group": "미국 물가·고용"},
        "하이일드 스프레드": {**series(3.2, 0.03, "%p", "예시"), "group": "미국 금융여건"},
        "VIX": {"d": ds, "v": np.clip(16 + np.cumsum(rng.normal(0, 0.6, len(d3))), 10, 45).round(2).tolist(), "unit": "", "src": "예시"},
        "S&P 500": {"d": ds, "v": walk(4800, 0.009), "unit": "", "src": "예시"},
        "나스닥 종합": {"d": ds, "v": walk(15000, 0.012), "unit": "", "src": "예시"},
        "WTI": series(75, 0.8, "$", "예시"),
    }

    write_json("stocks.json", {"asof": asof, "rows": stocks})
    write_json("sector.json", sector)
    write_json("market.json", market)
    write_json("macro.json", macro)
    write_json("regime.json", regime)
    qs = ["24.4Q", "25.1Q", "25.2Q", "25.3Q", "25.4Q", "26.1Q", "26.2Q", "26.3Q"]
    for r in stocks:
        r.update({"per": round(float(rng.uniform(5, 40)), 1), "pbr": round(float(rng.uniform(0.4, 5)), 2), "div": round(float(rng.uniform(0, 4)), 2)})
    for code, row in signals.build_charts(panel, adj, [r["c"] for r in stocks]).items():
        base = float(rng.uniform(500, 50000))
        rev = [round(base * (1 + 0.04 * i + float(rng.normal(0, 0.05))), 1) for i in range(8)]
        op = [round(x * float(rng.uniform(-0.05, 0.2)), 1) for x in rev]
        row["fin"] = {"q": qs, "rev": rev, "op": op, "ni": [round(x * 0.75, 1) for x in op],
                      "assets": round(base * 6, 1), "liab": round(base * 2.5, 1), "equity": round(base * 3.5, 1), "asof": "26.3Q",
                      "val": {"per": 12.3, "pbr": 1.1, "eps": 3120, "bps": 41000, "div": 1.8, "dps": 900}}
        write_json(f"charts/{code}.json", row)
    _demo_us(rng, signals, build, d3, walk)
    write_json("vcp.json", vcp)
    import econ_calendar
    today = now_kst().date()
    demo_us = [{"d": (today + timedelta(days=k)).isoformat(), "t": t, "name": n, "region": "미국", "imp": i, "src": "데모",
                "prev": {"v": pv, "d": "2026-11-01", "unit": u} if pv is not None else None}
               for k, t, n, i, pv, u in ((2, "22:30", "CPI", 3, 2.7, "%"), (5, "04:00", "FOMC 금리 결정", 3, 3.75, "%"), (9, "22:30", "PPI", 2, None, ""))]
    write_json("calendar.json", {"asof": now_kst().strftime("%Y-%m-%d %H:%M"), "days": 30,
                                 "events": sorted(demo_us + econ_calendar.kr_events(today, today + timedelta(days=30)), key=lambda x: (x["d"], x["t"]))})
    write_json("meta.json", {"generated": now_kst().strftime("%Y-%m-%d %H:%M"), "slot": "demo", "demo": True})
    print(f"데모 데이터 생성 완료: {len(stocks)}종목, {len(sector['rows'])}섹터")


def _demo_us(rng, signals, build, d3, walk):
    """미국 예시 데이터: 지수 4개, 섹터 ETF, 60종목."""
    import string
    days = 300
    dates = pd.bdate_range(end=now_kst().date(), periods=days)
    ds = [d.strftime("%Y-%m-%d") for d in dates]
    def ohlc(base, vol):
        c = base * np.exp(np.cumsum(rng.normal(0.0004, vol, days)))
        o = np.r_[c[0], c[:-1]] * (1 + rng.normal(0, vol / 3, days))
        hi = np.maximum(o, c) * (1 + np.abs(rng.normal(0, vol / 2, days)))
        lo = np.minimum(o, c) * (1 - np.abs(rng.normal(0, vol / 2, days)))
        return c, o, hi, lo
    idx = {}
    for name, base in (("S&P 500", 6000), ("나스닥", 19000), ("다우", 44000), ("러셀 2000", 2300)):
        c, o, hi, lo = ohlc(base, 0.01)
        idx[name] = {"d": ds, "v": c.round(2).tolist(), "o": o.round(2).tolist(), "h": hi.round(2).tolist(),
                     "l": lo.round(2).tolist(), "a": (rng.lognormal(0, 0.2, days) * 4e9).tolist()}
    sectors = []
    for t, ko in (("XLK", "기술"), ("XLF", "금융"), ("XLV", "헬스케어"), ("XLE", "에너지"), ("XLI", "산업재"), ("SMH", "반도체")):
        row = {"t": t, "name": ko}
        for label in build.PERIODS:
            row[label] = round(float(rng.normal(1, 6)), 2)
        sectors.append(row)
    tick = ["".join(rng.choice(list(string.ascii_uppercase), 3)) for _ in range(60)]
    tick = list(dict.fromkeys(tick))
    secs = ["기술", "금융", "헬스케어", "에너지", "산업재", "커뮤니케이션"]
    cl, op, hh, ll = {}, {}, {}, {}
    for t in tick:
        c, o, hi, lo = ohlc(float(rng.uniform(20, 600)), float(rng.uniform(0.012, 0.03)))
        cl[t], op[t], hh[t], ll[t] = c, o, hi, lo
    close = pd.DataFrame(cl, index=dates)
    vol = pd.DataFrame(rng.lognormal(15, 1, close.shape), index=dates, columns=tick)
    value = close * vol
    mcap = close * pd.Series(rng.lognormal(20, 1, len(tick)), index=tick)
    info = {"markets": {t: "US" for t in tick}, "names": {t: f"US 예시 {t}" for t in tick}}
    stocks = build.build_stocks({"close": close, "value": value, "mcap": mcap}, info, {t: secs[i % 6] for i, t in enumerate(tick)})
    for r in stocks:
        r.update({"per": round(float(rng.uniform(10, 50)), 1), "pbr": round(float(rng.uniform(1, 12)), 2)})
    regime = signals.build_regime(close, {"S&P 500": idx["S&P 500"], "나스닥": idx["나스닥"]}, main="S&P 500")
    write_json("us_market.json", {"asof": ds[-1], "index": idx, "sectors": sectors, "periods": list(build.PERIODS)})
    write_json("us_stocks.json", {"asof": ds[-1], "rows": stocks})
    write_json("us_regime.json", regime)
    write_json("us_vcp.json", signals.build_vcp(close, value, stocks))
    panel = {"close": close, "open": pd.DataFrame(op, index=dates), "high": pd.DataFrame(hh, index=dates),
             "low": pd.DataFrame(ll, index=dates), "value": value, "mcap": mcap}
    qs = ["24.4Q", "25.1Q", "25.2Q", "25.3Q", "25.4Q", "26.1Q", "26.2Q", "26.3Q"]
    for t, row in signals.build_charts(panel, close, tick).items():
        row["a"] = [round(x * 100, 1) if x is not None else None for x in row["a"]]
        rev = [round(float(rng.uniform(800, 900)) * (1 + 0.03 * i), 1) for i in range(8)]
        op_ = [round(x * 0.2, 1) for x in rev]
        row["fin"] = {"q": qs, "rev": rev, "op": op_, "ni": [round(x * 0.8, 1) for x in op_], "eps": [1.1 + 0.05 * i for i in range(8)],
                      "equity": 5000.0, "val": {"per": 28.4, "pbr": 6.2, "eps": 4.9, "roe": 21.3}}
        write_json(f"charts/{t}.json", row)
