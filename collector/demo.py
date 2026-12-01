"""API 키 없이 사이트를 미리 보기 위한 가짜 데이터. 모든 값은 무작위로 만든 예시다."""
from __future__ import annotations

import numpy as np
import pandas as pd

import build
from common import now_kst, write_json

SECTORS = ["IT", "산업재", "소재", "금융", "건강관리", "경기관련소비재", "커뮤니케이션서비스", "필수소비재", "에너지", "유틸리티"]


def run(n_stocks: int = 600, days: int = 300, seed: int = 7):
    rng = np.random.default_rng(seed)
    dates = pd.bdate_range(end=now_kst().date(), periods=days)
    codes = [f"{100000 + i * 37:06d}" for i in range(n_stocks)]
    sec_of = {c: SECTORS[min(int(rng.exponential(2.5)), 9)] for c in codes}
    drift = {s: rng.normal(0.0004, 0.0008) for s in SECTORS}
    rets = np.column_stack([rng.normal(drift[sec_of[c]], rng.uniform(0.012, 0.035), days) for c in codes])
    close = pd.DataFrame(1000 * rng.lognormal(3, 1, n_stocks) * np.exp(np.cumsum(rets, axis=0)), index=dates, columns=codes)
    shares = rng.lognormal(17, 1.2, n_stocks)
    mcap = close * shares
    value = mcap * rng.uniform(0.002, 0.02, (days, n_stocks))
    panel = {"close": close.round(0), "value": value, "mcap": mcap}
    info = {"markets": {c: ("KOSPI" if i % 3 else "KOSDAQ") for i, c in enumerate(codes)},
            "names": {c: f"예시종목{i + 1:03d}" for i, c in enumerate(codes)}}

    stocks = build.build_stocks(panel, info, sec_of)
    sector = build.build_sectors(stocks)

    d3 = pd.bdate_range(end=now_kst().date(), periods=750)
    walk = lambda base, vol: (base * np.exp(np.cumsum(rng.normal(0.0003, vol, len(d3))))).round(2).tolist()  # noqa: E731
    ds = [d.strftime("%Y-%m-%d") for d in d3]
    index = {"KOSPI": {"d": ds, "v": walk(2500, 0.011)}, "KOSDAQ": {"d": ds, "v": walk(800, 0.014)}}
    market = build.build_market(stocks, index)
    asof = dates[-1].strftime("%Y-%m-%d")
    market["asof"] = sector["asof"] = asof

    def series(base, vol, unit, src):
        return {"d": ds, "v": (base + np.cumsum(rng.normal(0, vol, len(d3)))).round(3).tolist(), "unit": unit, "src": src}
    macro = {
        "기준금리": {"d": ds, "v": [3.5] * 300 + [3.25] * 200 + [3.0] * 250, "unit": "%", "src": "예시"},
        "국고채 3년": series(3.0, 0.02, "%", "예시"), "국고채 10년": series(3.2, 0.02, "%", "예시"),
        "원/달러": series(1350, 4, "원", "예시"), "원/100엔": series(920, 3, "원", "예시"),
        "미 국채 2년": series(4.2, 0.03, "%", "예시"), "미 국채 10년": series(4.3, 0.03, "%", "예시"),
        "VIX": {"d": ds, "v": np.clip(16 + np.cumsum(rng.normal(0, 0.6, len(d3))), 10, 45).round(2).tolist(), "unit": "", "src": "예시"},
        "S&P 500": {"d": ds, "v": walk(4800, 0.009), "unit": "", "src": "예시"},
        "나스닥 종합": {"d": ds, "v": walk(15000, 0.012), "unit": "", "src": "예시"},
        "WTI": series(75, 0.8, "$", "예시"),
    }

    g, l_ = market["movers"]["gainers"], market["movers"]["losers"]
    top = sorted(sector["rows"], key=lambda r: -(r["1일"] or 0))
    brief = {
        "headline": "예시 브리핑 — API 키를 넣으면 실제 내용으로 바뀝니다",
        "mood": "neutral", "slot": "close", "slot_label": "장 마감",
        "generated": now_kst().strftime("%Y-%m-%d %H:%M"), "model": "demo", "news_used": 0,
        "issues": [
            {"title": f"{top[0]['name']} 섹터 강세",
             "summary": f"{top[0]['name']} 섹터가 시총 가중 {top[0]['1일']:+.2f}%로 가장 강했다. 이 문장은 데모 데이터로 만든 예시다.",
             "evidence": [f"{top[0]['name']} 1일 {top[0]['1일']:+.2f}%", f"상승 비율 {top[0]['up_ratio']:.0f}%"],
             "tickers": [{"code": x["c"], "name": x["n"]} for x in top[0]["leaders"][:2]]},
            {"title": f"{top[-1]['name']} 섹터 약세",
             "summary": f"{top[-1]['name']} 섹터는 {top[-1]['1일']:+.2f}%로 가장 약했다.",
             "evidence": [f"{top[-1]['name']} 1일 {top[-1]['1일']:+.2f}%"], "tickers": []},
            {"title": "급등·급락 종목",
             "summary": f"{g[0]['n']}이(가) {g[0]['r1d']:+.1f}%로 가장 많이 올랐고, {l_[0]['n']}은(는) {l_[0]['r1d']:+.1f}%로 가장 많이 내렸다.",
             "evidence": [f"{g[0]['n']} {g[0]['r1d']:+.1f}%", f"{l_[0]['n']} {l_[0]['r1d']:+.1f}%"],
             "tickers": [{"code": g[0]["c"], "name": g[0]["n"]}, {"code": l_[0]["c"], "name": l_[0]["n"]}]},
        ],
        "watch": ["실제 운영 시에는 다음 세션 체크포인트가 여기에 들어갑니다."],
    }

    write_json("stocks.json", {"asof": asof, "rows": stocks})
    write_json("sector.json", sector)
    write_json("market.json", market)
    write_json("macro.json", macro)
    write_json("briefs.json", {"items": [brief]})
    write_json("meta.json", {"generated": now_kst().strftime("%Y-%m-%d %H:%M"), "slot": "demo", "demo": True})
    print(f"데모 데이터 생성 완료: {len(stocks)}종목, {len(sector['rows'])}섹터")
