"""국내 기업 정보.

- 밸류: KRX(pykrx) 전종목 PER · PBR · EPS · BPS · 배당수익률 · DPS (매일)
- 실적·재무: OpenDART 다중회사 주요계정 API (OPENDART_API_KEY, 무료). 한 번에 100개 회사씩, 보고서별로 캐시.
"""
from __future__ import annotations

import io
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime

import requests

from common import env, log, now_kst, read_json, write_json

DART = "https://opendart.fss.or.kr/api"
REPORTS = (("11013", 1), ("11012", 2), ("11014", 3), ("11011", 4))   # 1분기 · 반기 · 3분기 · 사업보고서
N_QUARTERS = 8
MAX_NEW_REPORTS = 4     # 한 번 실행에 새로 받는 보고서 수 상한 (보고서 하나에 약 10분) (실행 시간 제한 대비). 처음엔 며칠에 걸쳐 채워진다


# ───────────────────────── KRX 밸류 ─────────────────────────
def krx_valuation(date: str) -> dict[str, dict]:
    from pykrx import stock

    out = {}
    for mkt in ("KOSPI", "KOSDAQ"):
        df = stock.get_market_fundamental_by_ticker(date, market=mkt)
        if df is None or df.empty:
            continue
        for code, r in df.iterrows():
            def num(k):
                v = float(r.get(k, 0) or 0)
                return v if v != 0 else None
            out[str(code)] = {"per": num("PER"), "pbr": num("PBR"), "eps": num("EPS"), "bps": num("BPS"),
                              "div": num("DIV"), "dps": num("DPS")}
        time.sleep(0.4)
    return out


# ───────────────────────── OpenDART ─────────────────────────
def corp_codes(key: str) -> dict[str, str]:
    """{종목코드: DART 고유번호}. 일주일에 한 번만 받는다."""
    cached = read_json("_dart_corp.json", {})
    if cached.get("map") and cached.get("date", "") >= (now_kst().strftime("%Y%m%d")[:6] + "01"):
        return cached["map"]
    r = requests.get(f"{DART}/corpCode.xml", params={"crtfc_key": key}, timeout=60)
    r.raise_for_status()
    z = zipfile.ZipFile(io.BytesIO(r.content))
    root = ET.fromstring(z.read(z.namelist()[0]))
    m = {}
    for el in root.iter("list"):
        sc = (el.findtext("stock_code") or "").strip()
        if sc:
            m[sc] = el.findtext("corp_code").strip()
    write_json("_dart_corp.json", {"date": now_kst().strftime("%Y%m%d"), "map": m})
    return m


def _num(x) -> float | None:
    if x in (None, "", "-"):
        return None
    try:
        return float(str(x).replace(",", ""))
    except ValueError:
        return None


def _fetch_chunk(key: str, chunk: list[str], year: int, reprt: str) -> list[dict]:
    for attempt in range(3):
        try:
            j = requests.get(f"{DART}/fnlttMultiAcnt.json", timeout=120, params={
                "crtfc_key": key, "corp_code": ",".join(chunk), "bsns_year": str(year), "reprt_code": reprt}).json()
        except Exception as e:  # noqa: BLE001
            log(f"  DART {year}/{reprt} 재시도 {attempt + 1}: {e}")
            time.sleep(2)
            continue
        st = j.get("status")
        if st == "000":
            return j.get("list", [])
        if st == "020":
            raise RuntimeError("OpenDART 일일 호출 한도 초과")
        if st != "013":   # 013 = 데이터 없음 (아직 제출 전)
            log(f"  DART {year}/{reprt} 상태 {st}: {j.get('message')}")
        return []
    return []


def _fetch_report(key: str, corp_list: list[str], year: int, reprt: str) -> list[dict]:
    """100개 회사씩 나눠 4개를 동시에 요청한다 (한 요청이 10초 이상 걸려서)."""
    from concurrent.futures import ThreadPoolExecutor

    chunks = [corp_list[i:i + 100] for i in range(0, len(corp_list), 100)]
    with ThreadPoolExecutor(max_workers=4) as ex:
        parts = list(ex.map(lambda c: _fetch_chunk(key, c, year, reprt), chunks))
    return [r for p in parts for r in p]


ACCOUNTS = {
    "rev": ("매출액", "수익(매출액)", "영업수익"),
    "op": ("영업이익", "영업이익(손실)"),
    "ni": ("당기순이익", "당기순이익(손실)", "분기순이익", "반기순이익", "분기순이익(손실)", "반기순이익(손실)"),
    "assets": ("자산총계",),
    "liab": ("부채총계",),
    "equity": ("자본총계",),
}


def _summarize(rows: list[dict]) -> dict[str, dict]:
    """보고서 1건의 행들 → {종목코드: {항목: (3개월 값, 누적 값)}} (연결 우선, 없으면 별도)."""
    out: dict[str, dict] = {}
    for fs in ("OFS", "CFS"):      # CFS 를 나중에 덮어써서 연결이 우선
        for r in rows:
            if r.get("fs_div") != fs:
                continue
            code = r.get("stock_code", "").strip()
            name = (r.get("account_nm") or "").replace(" ", "")
            for k, names in ACCOUNTS.items():
                if name in names:
                    q, cum = _num(r.get("thstrm_amount")), _num(r.get("thstrm_add_amount"))
                    out.setdefault(code, {})[k] = (q, cum)
    return out


REP_LABEL = {"11013": "1분기", "11012": "반기", "11014": "3분기", "11011": "사업"}
REP_ORDER = {"11013": 1, "11012": 2, "11014": 3, "11011": 4}


def _by_report(cache: dict, code: str, n: int = 8) -> dict | None:
    """결산 주기가 달력 분기와 다른 회사(리츠·인프라 등)는 분기 차감이 안 되므로, 보고서마다 그 기간 금액을 그대로 쓴다."""
    keys = sorted((k for k in cache if code in cache[k]), key=lambda k: (int(k[:4]), REP_ORDER.get(k[5:], 9)))[-n:]
    if not keys:
        return None
    row = {"q": [], "rev": [], "op": [], "ni": []}
    for k in keys:
        v = cache[k][code]
        row["q"].append(f"{k[2:4]} {REP_LABEL.get(k[5:], k[5:])}")
        for f in ("rev", "op", "ni"):
            x = (v.get(f) or (None, None))[0]
            row[f].append(round(x / 1e8, 1) if x is not None else None)
    last = cache[keys[-1]][code]
    for f in ("assets", "liab", "equity"):
        x = (last.get(f) or (None, None))[0]
        if x is not None:
            row[f] = round(x / 1e8, 1)
    row["asof"] = row["q"][-1]
    row["irregular"] = True
    if not any(x is not None for x in row["rev"] + row["op"] + row["ni"]) and "equity" not in row:
        return None
    return row


def _periods(today: datetime) -> list[tuple[int, int]]:
    """최근 N_QUARTERS+4 분기 (연, 분기), 오래된 것부터. 3분기 보고서는 11월 중순까지 제출된다."""
    y, m = today.year, today.month
    last = (y, 3) if m >= 11 else (y, 2) if m >= 8 else (y, 1) if m >= 5 else (y - 1, 4)
    out = []
    yy, qq = last
    for _ in range(N_QUARTERS + 4):
        out.append((yy, qq))
        yy, qq = (yy, qq - 1) if qq > 1 else (yy - 1, 4)
    return out[::-1]


def dart_financials(stock_codes: list[str]) -> dict[str, dict]:
    """{종목코드: {"q": ["25.3Q", …], "rev": […], "op": […], "ni": […], "assets", "liab", "equity"}} (억원)."""
    key = env("OPENDART_API_KEY")
    if not key:
        log("OPENDART_API_KEY 없음 → 실적·재무 건너뜀")
        return read_json("_dart_fin.json", {}).get("data", {})
    cmap = corp_codes(key)
    corp_list = sorted({cmap[c] for c in stock_codes if c in cmap})
    back = {v: k for k, v in cmap.items()}
    today = now_kst()
    periods = _periods(today)
    years = sorted({y for y, _ in periods})

    cache = read_json("_dart_reports.json", {})
    stamp = read_json("_dart_stamp.json", {})        # 보고서별 마지막으로 받은 날
    week_ago = (today.toordinal() - 7)
    need = []
    for y in years:
        for reprt, q in REPORTS:
            if (y, q) not in periods:
                continue
            k = f"{y}_{reprt}"
            recent = (y, q) >= periods[-3]          # 최근 3개 분기는 정정·지연 제출이 있어 일주일마다 다시 받는다
            stale = recent and datetime.strptime(stamp.get(k, "20000101"), "%Y%m%d").toordinal() <= week_ago
            if k not in cache or stale:
                need.append((0 if k not in cache else 1, -y, -q, y, reprt, k))
    # 없는 보고서 먼저, 최근 것부터
    for _, _, _, y, reprt, k in sorted(need)[:MAX_NEW_REPORTS]:
        t0 = time.time()
        cache[k] = _summarize(_fetch_report(key, corp_list, y, reprt))
        stamp[k] = today.strftime("%Y%m%d")
        write_json("_dart_reports.json", cache)         # 보고서마다 바로 저장 (중간에 끊겨도 유지)
        write_json("_dart_stamp.json", stamp)
        log(f"  DART {y} {reprt}: {len(cache[k])}개사 ({time.time() - t0:.0f}초)")
    if len(need) > MAX_NEW_REPORTS:
        log(f"  DART 남은 보고서 {len(need) - MAX_NEW_REPORTS}개는 다음 실행에서 받습니다")
    summaries = {}
    for y in years:
        for reprt, q in REPORTS:
            if f"{y}_{reprt}" in cache:
                summaries[(y, q)] = cache[f"{y}_{reprt}"]

    def cum(code: str, y: int, q: int, k: str) -> float | None:
        """y년 q분기까지의 누적 금액. 분·반기 보고서는 누적(thstrm_add_amount)을, 없으면 당기 금액을 쓴다."""
        a3, acc = summaries.get((y, q), {}).get(code, {}).get(k, (None, None))
        return a3 if q in (1, 4) else (acc if acc is not None else a3)

    out = {}
    for corp in corp_list:
        code = back[corp]
        qs, rev, op, ni = [], [], [], []
        for (y, q) in periods[-N_QUARTERS:]:
            qs.append(f"{str(y)[2:]}.{q}Q")
            for k, arr in (("rev", rev), ("op", op), ("ni", ni)):
                now_c = cum(code, y, q, k)
                prev_c = cum(code, y, q - 1, k) if q > 1 else 0.0
                v = (now_c - prev_c) if (now_c is not None and prev_c is not None) else None
                if v is None and q in (2, 3):
                    # 신규 상장사처럼 앞 분기 보고서가 없으면, 그 분기 3개월 금액(thstrm_amount)을 그대로 쓴다
                    v = summaries.get((y, q), {}).get(code, {}).get(k, (None, None))[0]
                arr.append(round(v / 1e8, 1) if v is not None else None)
        latest = {}
        for (y, q) in reversed(periods):
            cur = summaries.get((y, q), {}).get(code, {})
            if cur.get("equity", (None,))[0] is not None:
                latest = {k: round(cur[k][0] / 1e8, 1) for k in ("assets", "liab", "equity") if cur.get(k, (None,))[0] is not None}
                latest["asof"] = f"{str(y)[2:]}.{q}Q"
                break
        if any(v is not None for v in rev + op):
            out[code] = {"q": qs, "rev": rev, "op": op, "ni": ni, **latest}
        else:
            irr = _by_report(cache, code)
            if irr:
                out[code] = irr
    write_json("_dart_fin.json", {"date": today.strftime("%Y%m%d"), "data": out})
    log(f"DART 실적: {len(out)}개사")
    return out
