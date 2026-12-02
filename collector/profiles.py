"""기업 소개와 공시 자료.

국내
  - 기업개요(한글 몇 줄): 네이버 금융 기업정보(WiseReport) → 실패 시 FnGuide
  - 회사 정보: OpenDART company.json (설립일·대표·홈페이지·주소)
  - 정기보고서: OpenDART 공시 목록에서 사업·반기·분기보고서 (events 수집 때 함께 저장)
미국
  - 사업 설명(영문)·직원 수·본사·웹사이트: Yahoo Finance
  - 공시: SEC EDGAR submissions API (10-K, 10-Q, 8-K, DEF 14A, S-1 …)

모두 cache/_profile_*.json 에 쌓고, 하루에 일부만 새로 받는다(기업 소개는 자주 안 바뀜).
"""
from __future__ import annotations

import html
import re
import time

import requests

from common import env, log, now_kst, read_json, write_json

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36"}
SEC_UA = {"User-Agent": "market-monitor research dongkyu5326@naver.com", "Accept-Encoding": "gzip, deflate"}
KR_BATCH = 400          # 하루 새로 받는 국내 종목 수
US_BATCH = 120          # 하루 Yahoo 사업 설명
SEC_BATCH = 200         # 하루 EDGAR 공시 목록
REFRESH_DAYS = 30       # 기업 소개 다시 받는 주기
SEC_FORMS = ("10-K", "10-Q", "8-K", "20-F", "6-K", "DEF 14A", "S-1", "10-K/A", "10-Q/A")


def _strip(s: str) -> str:
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def _kr_summary(code: str) -> list[str]:
    """기업개요 문장 목록."""
    try:
        r = requests.get(f"https://navercomp.wisereport.co.kr/v2/company/c1010001.aspx?cmp_cd={code}", headers=UA, timeout=15)
        lis = re.findall(r'<li[^>]*class="dot_cmp"[^>]*>(.*?)</li>', r.text, re.S)
        out = [_strip(x) for x in lis if _strip(x)]
        if out:
            return out[:5]
    except Exception:  # noqa: BLE001
        pass
    try:
        r = requests.get(f"https://comp.fnguide.com/SVO2/ASP/SVD_Main.asp?pGB=1&gicode=A{code}", headers=UA, timeout=15)
        m = re.search(r'id="bizSummaryContent"[^>]*>(.*?)</ul>', r.text, re.S)
        if m:
            out = [_strip(x) for x in re.findall(r"<li[^>]*>(.*?)</li>", m.group(1), re.S)]
            return [x for x in out if x][:5]
    except Exception:  # noqa: BLE001
        pass
    return []


def _dart_company(key: str, corp: str) -> dict:
    r = requests.get("https://opendart.fss.or.kr/api/company.json", params={"crtfc_key": key, "corp_code": corp}, timeout=20).json()
    if r.get("status") != "000":
        return {}
    est = r.get("est_dt") or ""
    url = (r.get("hm_url") or "").strip()
    if url and not url.startswith("http"):
        url = "http://" + url
    return {"ceo": r.get("ceo_nm"), "est": f"{est[:4]}-{est[4:6]}-{est[6:]}" if len(est) == 8 else None,
            "web": url or None, "addr": r.get("adres"), "eng": r.get("corp_name_eng")}


def kr_profiles(codes: list[str]) -> dict[str, dict]:
    """{code: {sum: [...], ceo, est, web, addr, corp, reports: [...]}}"""
    cache = read_json("_profile_kr.json", {})
    today = now_kst().strftime("%Y%m%d")
    stale = (now_kst().toordinal() - REFRESH_DAYS)
    from datetime import datetime
    def age(c):
        u = cache.get(c, {}).get("updated")
        return datetime.strptime(u, "%Y%m%d").toordinal() if u else 0
    todo = [c for c in sorted(codes, key=age) if age(c) < stale][:KR_BATCH]
    key = env("OPENDART_API_KEY")
    corp = {}
    if key:
        try:
            import fundamentals
            corp = fundamentals.corp_codes(key)
        except Exception as e:  # noqa: BLE001
            log(f"DART 고유번호 실패: {e}")
    ok_sum = ok_dart = 0
    t0 = time.time()
    for c in todo:
        if time.time() - t0 > 600:      # 실행 시간 보호: 10분까지만
            break
        row = cache.get(c, {})
        s = _kr_summary(c)
        if s:
            row["sum"] = s
            ok_sum += 1
        if key and c in corp:
            row["corp"] = corp[c]
            try:
                row.update({k: v for k, v in _dart_company(key, corp[c]).items() if v})
                ok_dart += 1
            except Exception:  # noqa: BLE001
                pass
        row["updated"] = today
        cache[c] = row
        time.sleep(0.25)
    write_json("_profile_kr.json", cache)
    have = sum(1 for c in codes if cache.get(c, {}).get("sum"))
    log(f"국내 기업 소개: 오늘 {len(todo)}개 확인 (개요 {ok_sum}, DART {ok_dart}), 개요 보유 {have}/{len(codes)}")
    if todo and not ok_sum:
        log("  경고: 기업개요를 하나도 못 받음 → 사이트 구조가 바뀌었는지 확인 필요")
    return cache


def periodic_reports(items: list[dict]) -> None:
    """DART 정기공시(A) 목록 → cache/_profile_kr_reports.json {code: [{t, d, no}]} (최신 4개)."""
    cache = read_json("_profile_kr_reports.json", {})
    for x in items:
        sc = (x.get("stock_code") or "").strip()
        if not sc:
            continue
        nm = " ".join((x.get("report_nm") or "").split())
        if not any(k in nm for k in ("사업보고서", "반기보고서", "분기보고서")):
            continue
        lst = [r for r in cache.get(sc, []) if r["no"] != x["rcept_no"]]
        d = x["rcept_dt"]
        lst.append({"t": nm, "d": f"{d[:4]}-{d[4:6]}-{d[6:]}", "no": x["rcept_no"]})
        cache[sc] = sorted(lst, key=lambda r: r["d"], reverse=True)[:4]
    write_json("_profile_kr_reports.json", cache)


# ───────────────────────── 미국 ─────────────────────────
def _yahoo(t: str) -> dict:
    import yfinance as yf
    info = yf.Ticker(t).info or {}
    loc = ", ".join(x for x in (info.get("city"), info.get("state"), info.get("country")) if x)
    return {k: v for k, v in {
        "desc": info.get("longBusinessSummary"), "emp": info.get("fullTimeEmployees"), "web": info.get("website"),
        "hq": loc or None, "ind": info.get("industry"), "sec": info.get("sector"), "name": info.get("longName"),
    }.items() if v}


def _cik_map() -> dict[str, str]:
    cached = read_json("_sec_cik.json", {})
    if cached.get("map") and cached.get("date", "")[:6] == now_kst().strftime("%Y%m"):
        return cached["map"]
    resp = requests.get("https://www.sec.gov/files/company_tickers.json", headers=SEC_UA, timeout=30)
    if resp.status_code != 200 or "json" not in resp.headers.get("content-type", ""):
        raise RuntimeError(f"SEC 응답 {resp.status_code} {resp.headers.get('content-type')} {resp.text[:120]!r}")
    r = resp.json()
    m = {v["ticker"].upper().replace(".", "-"): str(v["cik_str"]).zfill(10) for v in r.values()}
    write_json("_sec_cik.json", {"date": now_kst().strftime("%Y%m%d"), "map": m})
    return m


def _sec_filings(cik: str) -> list[dict]:
    r = requests.get(f"https://data.sec.gov/submissions/CIK{cik}.json", headers=SEC_UA, timeout=30).json()
    rec = r.get("filings", {}).get("recent", {})
    out, seen = [], {}
    for form, d, acc, doc, desc in zip(rec.get("form", []), rec.get("filingDate", []), rec.get("accessionNumber", []),
                                       rec.get("primaryDocument", []), rec.get("primaryDocDescription", [])):
        if form not in SEC_FORMS:
            continue
        cap = {"8-K": 6, "10-Q": 3, "6-K": 4}.get(form, 2)     # 종류별 최근 몇 건만
        if seen.get(form, 0) >= cap:
            continue
        seen[form] = seen.get(form, 0) + 1
        url = f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{acc.replace('-', '')}/{doc}"
        out.append({"f": form, "d": d, "u": url, "x": desc or None})
        if len(out) >= 16:
            break
    return out


def _yahoo_filings(t: str) -> list[dict]:
    """SEC 가 GitHub 서버를 막을 때 대신 쓰는 Yahoo 의 SEC 공시 목록 (EDGAR 링크 포함)."""
    import yfinance as yf
    out, seen = [], {}
    for f in (yf.Ticker(t).sec_filings or []):
        form = f.get("type")
        if form not in SEC_FORMS:
            continue
        cap = {"8-K": 6, "10-Q": 3, "6-K": 4}.get(form, 2)
        if seen.get(form, 0) >= cap:
            continue
        seen[form] = seen.get(form, 0) + 1
        url = (f.get("exhibits") or {}).get(form) or f.get("edgarUrl")
        out.append({"f": form, "d": str(f.get("date")), "u": url, "x": f.get("title") or None})
        if len(out) >= 16:
            break
    return out


def translate_ko(text: str) -> str | None:
    """영문 → 한국어 (구글 번역 공개 엔드포인트, 키 없음). 문장 단위로 4,000자씩 끊어 보낸다."""
    parts, cur = [], ""
    for sent in re.split(r"(?<=[.!?])\s+", text.strip()):
        if len(cur) + len(sent) > 4000 and cur:
            parts.append(cur)
            cur = ""
        cur = f"{cur} {sent}".strip()
    if cur:
        parts.append(cur)
    out = []
    for part in parts:
        r = requests.post("https://translate.googleapis.com/translate_a/single",
                          params={"client": "gtx", "sl": "en", "tl": "ko", "dt": "t"}, data={"q": part}, headers=UA, timeout=20)
        r.raise_for_status()
        out.append("".join(seg[0] for seg in r.json()[0] if seg and seg[0]))
        time.sleep(1.2)     # 너무 빨리 보내면 구글이 429 로 막음 (실행당 150개, 하루 두 번이면 3일 안에 전부)
    ko = " ".join(out).strip()
    return ko or None


def _translate_all(cache: dict, tickers: list[str], limit: int = 150) -> int:
    """사업 설명이 있는데 번역이 없거나 원문이 바뀐 종목을 번역."""
    import hashlib
    n = 0
    for t in tickers:
        p = cache.get(t, {})
        d = p.get("desc")
        if not d:
            continue
        h = hashlib.md5(d.encode()).hexdigest()[:10]
        if p.get("desc_ko") and p.get("desc_h") == h:
            continue
        if n >= limit:
            break
        try:
            ko = translate_ko(d)
        except Exception as e:  # noqa: BLE001
            log(f"  번역 실패 ({t}): {e} → 오늘은 여기까지")
            break
        if ko:
            p["desc_ko"], p["desc_h"] = ko, h
            n += 1
    return n


def us_profiles(tickers: list[str]) -> dict[str, dict]:
    cache = read_json("_profile_us.json", {})
    today = now_kst().strftime("%Y%m%d")
    from datetime import datetime
    def age(t, k):
        u = cache.get(t, {}).get(k)
        return datetime.strptime(u, "%Y%m%d").toordinal() if u else 0
    stale = now_kst().toordinal() - REFRESH_DAYS
    # 1) Yahoo 사업 설명
    todo = [t for t in sorted(tickers, key=lambda t: age(t, "updated")) if age(t, "updated") < stale][:US_BATCH]
    ok = 0
    for t in todo:
        try:
            p = _yahoo(t)
            if p:
                cache.setdefault(t, {}).update(p)
                ok += 1
        except Exception as e:  # noqa: BLE001
            if "Rate" in type(e).__name__ or "Too Many" in str(e):
                log(f"  야후 호출 제한 → 사업 설명 {ok}개에서 멈춤")
                break
        cache.setdefault(t, {})["updated"] = today
        time.sleep(0.5)
    # 2) SEC 공시 (사흘에 한 번꼴로 한 바퀴)
    n_sec = 0
    try:
        cik = _cik_map()
        order = sorted(tickers, key=lambda t: age(t, "sec_updated"))
        for t in [t for t in order if cache.get(t, {}).get("sec_updated") != today][:SEC_BATCH]:
            if t not in cik:
                continue
            try:
                cache.setdefault(t, {}).update({"cik": cik[t], "filings": _sec_filings(cik[t]), "sec_updated": today})
                n_sec += 1
            except Exception as e:  # noqa: BLE001
                log(f"  SEC {t} 실패: {e}")
            time.sleep(0.15)        # SEC 권장: 초당 10건 이하
    except Exception as e:  # noqa: BLE001
        log(f"SEC 공시 실패 → Yahoo 로 대신 받음: {e}")
        order = sorted(tickers, key=lambda t: age(t, "sec_updated"))
        for t in [t for t in order if cache.get(t, {}).get("sec_updated") != today][:SEC_BATCH]:
            try:
                fl = _yahoo_filings(t)
                if fl:
                    cache.setdefault(t, {}).update({"filings": fl})
                    n_sec += 1
                cache.setdefault(t, {})["sec_updated"] = today
            except Exception as e2:  # noqa: BLE001
                if "Rate" in type(e2).__name__ or "Too Many" in str(e2):
                    log(f"  야후 호출 제한 → 공시 {n_sec}개에서 멈춤")
                    break
            time.sleep(0.4)
    n_ko = _translate_all(cache, tickers)
    write_json("_profile_us.json", cache)
    log(f"사업 설명 번역: 오늘 {n_ko}개, 번역 보유 {sum(1 for t in tickers if cache.get(t, {}).get('desc_ko'))}개")
    have = sum(1 for t in tickers if cache.get(t, {}).get("desc"))
    log(f"미국 기업 소개: 사업 설명 오늘 {ok}개 (보유 {have}/{len(tickers)}), SEC 공시 {n_sec}개 갱신")
    return cache


def kr_row(code: str, prof: dict, reports: dict) -> dict | None:
    p = prof.get(code, {})
    out = {k: p[k] for k in ("sum", "ceo", "est", "web", "addr", "corp") if p.get(k)}
    if reports.get(code):
        out["reports"] = reports[code]
    return out or None


def us_row(t: str, prof: dict) -> dict | None:
    p = prof.get(t, {})
    out = {k: p[k] for k in ("desc", "desc_ko", "emp", "web", "hq", "ind", "cik", "filings") if p.get(k)}
    return out or None
