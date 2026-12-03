"""가격 보정 · 종목 필터 · 시장 국면 · VCP 후보.

시장 국면과 VCP 의 아이디어는 tradermonty/claude-trading-skills (MIT) 의
Market Breadth Analyzer, IBD Distribution Day Monitor, FTD Detector, Exposure Coach, VCP Screener 와
William O'Neil(IBD) · Mark Minervini 의 방법론을 참고해 국내 시장(KRX 일별 데이터)에 맞게 단순화했다.
코드는 새로 작성했고, 기준값은 아래 상수에 모아 두었다.
"""
from __future__ import annotations

import re

import numpy as np
import pandas as pd

# ───────────────────────── 1. 수정주가 ─────────────────────────
SPLIT_MIN = 1.15        # 상장주식수가 하루에 15% 넘게 바뀌고
SPLIT_EXPLAIN = 0.5     # 주가가 그 변화의 절반 이상을 반대로 따라 움직였으면 분할·병합·무상증자로 본다
                        # (유상증자 신주 상장·자사주 소각처럼 주가가 그대로인 날은 제외)


def adjust_close(close: pd.DataFrame, mcap: pd.DataFrame) -> tuple[pd.DataFrame, list[dict]]:
    """액면분할·병합·무상증자로 생긴 가격 단절을 과거 쪽으로 보정한 종가.

    상장주식수 = 시가총액 ÷ 종가. 주식수가 r 배가 되면서 주가가 약 1/r 로 바뀐 날을 이벤트로 보고,
    그 이전 가격을 모두 r 로 나눈다. 유상증자 신주 상장·자사주 소각처럼 주가가 따라 움직이지 않은 경우는 건드리지 않는다.
    """
    close = close.sort_index()
    shares = (mcap.reindex_like(close) / close).replace([np.inf, -np.inf], np.nan)
    r = shares / shares.shift(1)                    # 주식수 변화 배율
    p = close / close.shift(1)                      # 가격 변화 배율
    prod = p * r                                    # 시가총액 변화 배율 (이벤트면 1 근처)
    event = ((r > SPLIT_MIN) | (r < 1 / SPLIT_MIN)) & (np.log(prod).abs() < SPLIT_EXPLAIN * np.log(r).abs())
    factor_step = r.where(event, 1.0).fillna(1.0)   # 이벤트일에만 r, 나머지 1
    # t 일 이후(t 제외)에 일어난 이벤트 배율의 곱 → 과거 가격을 이만큼 나눈다
    future = factor_step.iloc[::-1].cumprod().iloc[::-1].shift(-1).fillna(1.0)
    adj = close / future
    events = []
    for code in event.columns[event.any()]:
        for d in event.index[event[code].fillna(False)]:
            events.append({"code": code, "date": d.strftime("%Y-%m-%d"), "ratio": round(float(r.at[d, code]), 3)})
    return adj, events


# ───────────────────────── 2. 종목 필터 ─────────────────────────
PREF_NAME = re.compile(r"(우|우B|우C|\d우B?)$")


def is_common(code: str, name: str) -> bool:
    """보통주만 남긴다: 우선주(코드 끝자리가 0 이 아님 또는 이름이 '…우'), 스팩 제외."""
    if not code or code[-1] != "0":
        return False
    if "스팩" in name or "SPAC" in name.upper():
        return False
    if PREF_NAME.search(name or ""):
        return False
    return True


# ───────────────────────── 3. 시장 국면 ─────────────────────────
DD_DROP = -0.2          # 분배일: 지수 하락률(%) 이 이보다 낮고
DD_WINDOW = 25          #         거래대금이 전일보다 많은 날, 최근 25거래일 기준
DD_EXPIRE_RALLY = 5.0   #         그날 종가보다 지수가 5% 넘게 오르면 소멸
FTD_MIN_DAY = 4         # FTD: 반등 시도 4일차 이후
FTD_GAIN = 1.5          #      1.5% 이상 상승 + 거래대금 증가 (한국 지수 변동성에 맞춰 IBD 1.25% 보다 높게)
FTD_CORRECTION = 8.0    #      직전 60일 고점 대비 8% 이상 하락한 뒤의 반등만 본다
FTD_VALID_DAYS = 40     #      FTD 이후 이 기간 안이고 저점을 깨지 않았으면 유효


def _pct_above(close: pd.DataFrame, n: int) -> pd.Series:
    ma = close.rolling(n, min_periods=n).mean()
    valid = ma.notna() & close.notna()
    return (close > ma).where(valid).sum(axis=1) / valid.sum(axis=1).replace(0, np.nan) * 100


def breadth_history(close: pd.DataFrame, index_close: pd.Series) -> pd.DataFrame:
    """날짜별 시장 체력 구성요소(각 0~100)와 종합 점수."""
    up = (close.pct_change(fill_method=None) > 0).where(close.notna() & close.shift(1).notna())
    up_ratio = up.sum(axis=1) / up.notna().sum(axis=1).replace(0, np.nan) * 100
    hi = close.rolling(252, min_periods=120).max()
    lo = close.rolling(252, min_periods=120).min()
    nh = (close >= hi).sum(axis=1)
    nl = (close <= lo).sum(axis=1)
    nh_nl = (nh.rolling(10).sum() / (nh.rolling(10).sum() + nl.rolling(10).sum()).replace(0, np.nan) * 100)

    idx = index_close.reindex(close.index).ffill()
    ma50, ma200 = idx.rolling(50).mean(), idx.rolling(200).mean()
    # 최근 20거래일 중 지수가 50일선·200일선 위에 있던 날의 비율 (하루 등락에 점수가 튀지 않게)
    above50 = (idx > ma50).astype(float).where(ma50.notna()).rolling(20, min_periods=10).mean()
    above200 = (idx > ma200).astype(float).where(ma200.notna()).rolling(20, min_periods=10).mean()
    trend = (above50 * 50 + above200 * 50)

    comp = pd.DataFrame({
        "200일선 위 종목 비율": _pct_above(close, 200),
        "50일선 위 종목 비율": _pct_above(close, 50),
        "상승 종목 비율 (10일 평균)": up_ratio.rolling(10).mean(),
        "신고가 우위 (10일)": nh_nl,
        "지수 추세 (20일간 50·200일선 위)": trend,
    })
    comp["점수"] = comp.mean(axis=1, skipna=False)
    return comp


def distribution_days(d: list[str], v: list[float], a: list[float]) -> list[dict]:
    """최근 25거래일 안의 유효 분배일."""
    if len(v) < DD_WINDOW + 2 or len(a) != len(v):
        return []
    s = pd.Series(v, index=d, dtype=float)
    amt = pd.Series(a, index=d, dtype=float)
    chg = s.pct_change() * 100
    out = []
    start = len(s) - DD_WINDOW
    for i in range(start, len(s)):
        if chg.iloc[i] <= DD_DROP and amt.iloc[i] > amt.iloc[i - 1] > 0:
            later_max = s.iloc[i + 1:].max() if i + 1 < len(s) else s.iloc[i]
            if later_max >= s.iloc[i] * (1 + DD_EXPIRE_RALLY / 100):
                continue
            out.append({"date": s.index[i], "chg": round(float(chg.iloc[i]), 2)})
    return out


def follow_through(d: list[str], v: list[float], a: list[float]) -> dict:
    """가장 최근 조정 이후의 반등 시도 / FTD 상태."""
    n = len(v)
    if n < 80 or len(a) != n:
        return {"state": "데이터 부족"}
    s = np.array(v, dtype=float)
    amt = np.array(a, dtype=float)
    # 최근 60일 안의 최저점이 직전 60일 고점 대비 충분히 하락했는지
    look = 60
    lo_i = n - look + int(np.argmin(s[-look:]))
    prior_hi = s[max(0, lo_i - look):lo_i + 1].max()
    drawdown = (1 - s[lo_i] / prior_hi) * 100
    if drawdown < FTD_CORRECTION:
        return {"state": "조정 없음", "detail": f"최근 60일 최대 낙폭 {drawdown:.1f}% (기준 {FTD_CORRECTION:.0f}%)"}
    low_date = d[lo_i]
    if lo_i == n - 1:
        return {"state": "저점 갱신 중", "low": low_date, "detail": f"고점 대비 -{drawdown:.1f}%"}
    day, ftd = 0, None
    for i in range(lo_i + 1, n):
        if s[i] < s[lo_i]:
            break
        if day == 0 and s[i] <= s[i - 1]:
            continue
        day += 1
        gain = (s[i] / s[i - 1] - 1) * 100
        if day >= FTD_MIN_DAY and gain >= FTD_GAIN and amt[i] > amt[i - 1]:
            ftd = {"date": d[i], "gain": round(gain, 2), "day": day}
            break
    if ftd:
        age = n - 1 - d.index(ftd["date"])
        if age <= FTD_VALID_DAYS and s[-1] > s[lo_i]:
            return {"state": "FTD 확인", "low": low_date, **ftd, "detail": f"반등 {ftd['day']}일차 +{ftd['gain']}%"}
        return {"state": "FTD 오래됨", "low": low_date, **ftd}
    return {"state": "반등 시도 중", "low": low_date, "day": day, "detail": f"저점 이후 {day}일차, FTD 미확인"}


def exposure(score: float | None, dd: dict, ftd: dict, above200: bool, main: str = "KOSPI") -> dict:
    """규칙 기반 권장 주식 비중 범위. 투자 권유가 아닌 참고치."""
    if score is None or np.isnan(score):
        return {"label": "판단 보류", "range": None, "notes": ["점수 계산에 필요한 이력이 부족합니다"]}
    base = 80 if score >= 70 else 60 if score >= 50 else 40 if score >= 30 else 20
    notes = [f"체력 점수 {score:.0f} → 기본 {base}%"]
    worst = max((len(x) for x in dd.values()), default=0)
    if worst >= 6:
        base -= 20; notes.append(f"분배일 {worst}회 (6회 이상) −20%p")
    elif worst >= 4:
        base -= 10; notes.append(f"분배일 {worst}회 (4회 이상) −10%p")
    if ftd.get("state") == "FTD 확인":
        base += 10; notes.append("FTD 확인 +10%p")
    if not above200:
        if base > 40:
            notes.append(f"{main} 200일선 아래 → 최대 40%")
        base = min(base, 40)
    base = int(max(0, min(100, base)))
    lo, hi = max(0, base - 10), min(100, base + 10)
    label = "공격" if base >= 70 else "중립" if base >= 40 else "방어"
    return {"label": label, "range": [lo, hi], "notes": notes}


def build_regime(adj_close: pd.DataFrame, index_hist: dict, days: int = 180, main: str = "KOSPI") -> dict:
    kospi = index_hist.get(main) or {}
    if not kospi.get("v"):
        return {}
    idx = pd.Series(kospi["v"], index=pd.to_datetime(kospi["d"]), dtype=float)
    hist = breadth_history(adj_close, idx)
    last = hist.iloc[-1]
    tail = hist["점수"].dropna().iloc[-days:]
    dd = {k: distribution_days(s.get("d", []), s.get("v", []), s.get("a", [])) for k, s in index_hist.items()}
    ftd = follow_through(kospi["d"], kospi["v"], kospi.get("a", []))
    above200 = bool(idx.iloc[-1] > idx.rolling(200).mean().iloc[-1]) if len(idx) >= 200 else True
    score = float(last["점수"]) if pd.notna(last["점수"]) else None
    return {
        "asof": adj_close.index[-1].strftime("%Y-%m-%d"),
        "score": score,
        "score_1w": float(hist["점수"].iloc[-6]) if len(hist) > 6 and pd.notna(hist["점수"].iloc[-6]) else None,
        "components": {k: (float(last[k]) if pd.notna(last[k]) else None) for k in hist.columns if k != "점수"},
        "history": {"d": [x.strftime("%Y-%m-%d") for x in tail.index], "v": [round(float(x), 1) for x in tail.values]},
        "distribution": dd,
        "ftd": ftd,
        "exposure": exposure(score, dd, ftd, above200, main),
        "main": main,
    }


# ───────────────────────── 4. VCP 후보 ─────────────────────────
VCP_RS_MIN = 70          # RS 70 이상
VCP_FROM_HIGH = -25      # 52주 고점 대비 -25% 이내
VCP_BASE_MAX = 130       # 베이스(조정 구간)는 최근 130거래일 안의 최고점에서 시작
VCP_BASE_MIN = 15        # 최고점 이후 최소 15거래일(3주)이 지나야 베이스로 본다
VCP_SWING = 4.0          # 고점/저점으로 인정할 최소 되돌림: max(4%, 하루 평균 진폭(20일)×1.5)
VCP_SWING_ATR = 1.5
VCP_LAST_TOL = 1.15       # 마지막 조정은 앞선 가장 얕은 조정의 1.15배 이내
VCP_REEXPAND = 1.5       # 중간 조정이 그때까지의 가장 얕은 조정의 1.5배를 넘으면 베이스가 다시 넓어진 것으로 보고 제외
VCP_FIRST_MAX = 50.0     # 첫 조정 폭 8~50%
VCP_FIRST_MIN = 8.0
VCP_LAST_MAX = 10.0      # 마지막 조정 폭 10% 이하 (관찰 후보는 15%)
VCP_WATCH_LAST = 15.0
VCP_LAST_MIN = 1.5       # 마지막 조정 폭이 이보다 작으면 거래정지·이상치로 보고 제외
VCP_DRYUP = 0.8          # 최근 10일 거래대금이 50일 평균의 80% 이하 (관찰 후보는 100% 이하)
VCP_WATCH_DRY = 1.0
VCP_PIVOT_BELOW = 12.0   # 피벗보다 12% 넘게 아래면 아직 이르다
VCP_PIVOT_ABOVE = 5.0    # 피벗을 5% 넘게 돌파했으면 이미 늦었다
VCP_START = 4.0          # 분석글 규칙: 고점 대비 4% 하락 → 수축 시작
VCP_RECOVER = 0.9        # 하락폭의 90% 되돌림 → 수축 끝


def _swings(hi: np.ndarray, lo: np.ndarray, t: float) -> list[tuple[float, float, int, int]]:
    """hi[0] 이 베이스 최고점일 때, 고가·저가로 지그재그를 그려 (고점, 저점, 고점일, 저점일) 조정 목록을 돌려준다.
    마지막 조정은 진행 중일 수 있다(저점이 아직 확정되지 않음)."""
    out = []
    peak, pi = hi[0], 0
    trough, ti = lo[0], 0
    down = True
    for i in range(1, len(hi)):
        if down:
            if lo[i] < trough:
                trough, ti = lo[i], i
            elif hi[i] >= trough * (1 + t / 100):         # 반등 확정 → 조정 하나 완성
                out.append((peak, trough, pi, ti))
                down, peak, pi = False, hi[i], i
        else:
            if hi[i] > peak:
                peak, pi = hi[i], i
            elif lo[i] <= peak * (1 - t / 100):           # 되밀림 확정 → 새 조정 시작
                down, trough, ti = True, lo[i], i
    if down:
        out.append((peak, trough, pi, ti))                 # 진행 중인 조정
    return out


def contractions(h: np.ndarray, l: np.ndarray) -> list[tuple[int, float, float]]:
    """VCP 분석글 규칙: 고점에서 4% 빠지면 수축 시작, 그 하락폭의 90%를 되돌리면 수축 끝.
    끝에서부터 앞으로 거슬러 가며 '앞 수축이 더 깊은' 동안만 이어 붙인 마지막 수축 묶음을 돌려준다.
    (시작 고점 위치, 깊이 %, 시작 고점 가격). 마지막 수축은 진행 중일 수 있다."""
    peak, pk_i, trough, in_c = h[0], 0, None, False
    cons = []
    for i in range(1, len(h)):
        if not in_c:
            if h[i] >= peak:
                peak, pk_i = h[i], i
            elif (peak - l[i]) / peak * 100 >= VCP_START:
                in_c, trough = True, l[i]
        else:
            if l[i] < trough:
                trough = l[i]
            if h[i] >= trough + VCP_RECOVER * (peak - trough):
                cons.append((pk_i, (peak - trough) / peak * 100, peak))
                in_c, peak, pk_i = False, h[i], i
    if in_c:
        cons.append((pk_i, (peak - trough) / peak * 100, peak))
    if not cons:
        return []
    tail = [cons[-1]]
    for x in reversed(cons[:-1]):
        if x[1] > tail[0][1]:
            tail.insert(0, x)
        else:
            break
    return tail


def build_vcp(adj_close: pd.DataFrame, value: pd.DataFrame, stocks: list[dict],
              high: pd.DataFrame | None = None, low: pd.DataFrame | None = None, min_val20: float = 0.0) -> dict:
    """미너비니 VCP 근사.
    1) 추세 템플릿(종가 > 50 > 150 > 200일선, 200일선 상승) + RS + 52주 고점 근처
    2) 최근 130일 고가·저가에서 분석글 규칙(4% 하락 → 수축 시작, 90% 되돌림 → 수축 끝)으로 수축을 찾아,
       끝에서부터 차례로 얕아진 수축이 2번 이상 (2022~26 백테스트에서 기존 지그재그 판정보다 성과가 좋았음)
    3) 마지막 조정이 작고(≤10%), 거래대금이 마르고, 주가가 피벗(마지막 고점) 근처
    조건을 다 갖추면 "확인", 거래대금·마지막 조정 폭 중 하나가 덜 된 종목은 "관찰"."""
    by_code = {r["c"]: r for r in stocks}
    close = adj_close.iloc[-260:]
    hi_df = (high if high is not None else adj_close).reindex(index=close.index, columns=close.columns)
    lo_df = (low if low is not None else adj_close).reindex(index=close.index, columns=close.columns)
    ma50, ma150, ma200 = (close.rolling(n).mean().iloc[-1] for n in (50, 150, 200))
    ma200_prev = close.rolling(200).mean().iloc[-22] if len(close) >= 222 else ma200 * np.nan
    rows = []
    fn = {k: 0 for k in ("전체", "거래대금 충분", "RS·고점 근처", "상승 추세", "3주 이상 베이스", "조정이 차례로 얕아짐", "피벗 근처")}
    for code in close.columns:
        r = by_code.get(code)
        if not r:
            continue
        fn["전체"] += 1
        if (r.get("val20") or 0) < min_val20:                # 거래가 거의 없는 종목은 수축처럼 보이기 쉬워 제외
            continue
        fn["거래대금 충분"] += 1
        if (r.get("rs") or 0) < VCP_RS_MIN or (r.get("hi52") is None) or r["hi52"] < VCP_FROM_HIGH:
            continue
        fn["RS·고점 근처"] += 1
        c = close[code]
        if c.notna().sum() < 220:
            continue
        p = float(c.iloc[-1])
        if not (p > ma50[code] > ma150[code] > ma200[code] and ma200[code] > ma200_prev[code]):
            continue
        fn["상승 추세"] += 1
        # 고가·저가 (없으면 종가로 채움)
        h_ = hi_df[code].fillna(c).iloc[-VCP_BASE_MAX:].to_numpy(float)
        l_ = lo_df[code].fillna(c).iloc[-VCP_BASE_MAX:].to_numpy(float)
        if np.isnan(h_).any() or np.isnan(l_).any():
            continue
        cons = contractions(h_, l_)
        if not cons:
            continue
        base_len = len(h_) - cons[0][0]
        if base_len < VCP_BASE_MIN:
            continue                                        # 베이스가 3주도 안 됨
        fn["3주 이상 베이스"] += 1
        depths = [d for _, d, _ in cons]
        if len(depths) < 2 or depths[0] > VCP_FIRST_MAX:
            continue
        fn["조정이 차례로 얕아짐"] += 1
        tseq = depths
        last = depths[-1]
        if last < VCP_LAST_MIN or last > VCP_WATCH_LAST:
            continue
        pivot = float(cons[-1][2])                          # 마지막 수축이 시작된 고점
        to_pivot = (pivot / p - 1) * 100
        if to_pivot > VCP_PIVOT_BELOW or to_pivot < -VCP_PIVOT_ABOVE:
            continue
        fn["피벗 근처"] += 1
        v = value[code].dropna() if code in value else pd.Series(dtype=float)
        if len(v) < 50 or (v.iloc[-10:] <= 0).any():       # 최근 10일 중 거래 없는 날이 있으면 제외
            continue
        dry = float(v.iloc[-10:].mean() / v.iloc[-50:].mean()) if v.iloc[-50:].mean() > 0 else None
        if dry is None or dry > VCP_WATCH_DRY:
            continue
        ok_dry, ok_last = dry <= VCP_DRYUP, last <= VCP_LAST_MAX
        miss = [x for x, ok in (("거래대금", ok_dry), ("마지막 조정 폭", ok_last)) if not ok]
        # 질 등급 (1,554종목·10,965건 돌파 백테스트 결과 반영: 2~3단계 > 4단계 이상, 마지막 수축 얕을수록·베이스 길수록 승률↑)
        nT = len(tseq)
        good = [x for x, ok in (("2~3단계", 2 <= nT <= 3), ("마지막 수축 6% 이하", last <= 6.0), ("베이스 8주 이상", base_len >= 40)) if ok]
        grade = "주의" if nT >= 4 else ("A" if len(good) == 3 else "B" if len(good) == 2 else "C")
        rows.append({"c": code, "n": r["n"], "m": r["m"], "s": r["s"], "p": p, "rs": r["rs"], "cap": r["cap"],
                     "tier": "확인" if not miss else "관찰", "miss": miss, "grade": grade, "good": good,
                     "depths": [round(float(x), 1) for x in tseq], "swings": len(depths),
                     "base": base_len, "dry": round((dry - 1) * 100, 1),
                     "pivot": pivot, "to_pivot": round(to_pivot, 2), "hi52": r["hi52"]})
    rows.sort(key=lambda x: (x["grade"] == "주의", x["tier"] != "확인", "ABC주의".find(x["grade"]), x["to_pivot"], -x["rs"]))
    fn["확인"] = sum(x["tier"] == "확인" for x in rows)
    return {"asof": adj_close.index[-1].strftime("%Y-%m-%d"), "rows": rows, "funnel": fn,
            "rules": {"rs_min": VCP_RS_MIN, "from_high": VCP_FROM_HIGH, "base_max": VCP_BASE_MAX, "swing": VCP_SWING,
                      "start": VCP_START, "recover": VCP_RECOVER, "first_max": VCP_FIRST_MAX, "base_min": VCP_BASE_MIN, "watch_dry": VCP_WATCH_DRY, "last_max": VCP_LAST_MAX, "watch_last": VCP_WATCH_LAST, "dryup": VCP_DRYUP,
                      "pivot_below": VCP_PIVOT_BELOW, "pivot_above": VCP_PIVOT_ABOVE, "min_val20": min_val20}}


# ───────────────────────── 5. 종목별 차트 데이터 ─────────────────────────
CHART_DAYS = 260          # 최근 파일(charts/) 길이. 그 이전은 charts_arch/ 로 나눠 필요할 때 불러온다
ARCH_DAYS = 1300          # 과거 파일까지 합친 최대 길이 (약 5년)


def build_charts(panel: dict, adj_close: pd.DataFrame, codes: list[str], part: str = "recent") -> dict[str, dict]:
    """종목별 일봉(수정주가 기준 시가·고가·저가·종가)과 거래대금(억원).
    part = "recent" 최근 CHART_DAYS, "arch" 그 이전 (최대 ARCH_DAYS 까지)."""
    close = panel["close"].reindex(adj_close.index)
    sl = slice(-CHART_DAYS, None) if part == "recent" else slice(-ARCH_DAYS, -CHART_DAYS)
    factor = (adj_close / close).iloc[sl]
    idx = factor.index
    get = lambda f: panel[f].reindex(index=idx) if not panel[f].empty else None  # noqa: E731
    o, hi, lo, val = get("open"), get("high"), get("low"), get("value")
    c = adj_close.iloc[sl]
    if c.empty:
        return {}
    dates = [d.strftime("%Y-%m-%d") for d in idx]
    out = {}
    for code in codes:
        if code not in c:
            continue
        cc = c[code]
        ok = cc.notna().to_numpy()
        if ok.sum() < 5:
            continue
        f = factor[code]
        def col(df):
            if df is None or code not in df:
                return None
            x = (df[code] * f).to_numpy()
            return [round(float(v), 1) if np.isfinite(v) and v > 0 else None for v in x[ok]]
        row = {"d": [d for d, k in zip(dates, ok) if k], "c": [round(float(v), 1) for v in cc.to_numpy()[ok]]}
        for k, df in (("o", o), ("h", hi), ("l", lo)):
            v = col(df)
            if v is not None and any(x is not None for x in v):
                row[k] = v
        if val is not None and code in val:
            row["a"] = [round(float(v) / 1e8, 1) if np.isfinite(v) else None for v in val[code].to_numpy()[ok]]
        out[code] = row
    return out
