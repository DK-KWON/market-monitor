# Market Monitor

국내 주식시장 대시보드. **실시간 지수**와 섹터·RS 점수·매크로를 보여주는 정적 사이트(GitHub Pages)입니다.

```
┌──────────── GitHub Actions (하루 2번) ────────────┐
│ 08:20 장전  : 매크로 갱신 (밤사이 미국 지표)        │
│ 16:45 마감  : KRX 전 종목 → 섹터·RS 계산 + 매크로    │
│   ↓ JSON                                          │
│ store 브랜치(데이터 보관)  →  GitHub Pages 배포      │
└───────────────────────────────────────────────────┘
브라우저 ──15초마다──▶ Cloudflare Worker ──▶ KIS API (실시간 지수)
                      (KIS 키는 여기에만 있음)
```

| 페이지 | 내용 |
|---|---|
| 시장 | 실시간 지수 띠, **시장 국면**(체력 점수·분배일·팔로스루 데이·권장 비중), KOSPI/KOSDAQ 차트, 상승·하락 종목 수, 섹터 등락, 특징 종목 |
| 섹터 | WICS 대분류 10개의 기간별 수익률(시총가중), 구성 종목 |
| RS 점수 | 전 종목 상대강도 백분위(IBD 방식) + 필터 |
| VCP | 미너비니 변동성 수축 패턴 근사 후보 (종가 기준) |
| 종목 | 국내·미국 종목 봉 차트(이동평균 5~200 선택), 추세선·수평선 그리기(브라우저에 저장), 밸류·분기 실적·재무 |
| 미국 | S&P 500·나스닥·다우·러셀 봉 차트, 미국 시장 국면, 섹터 ETF, S&P 500 + 나스닥 100 RS |
| 매크로 | 기준금리·국고채·환율(ECOS), 미 국채·VIX·S&P·나스닥·WTI(FRED) |
| 일정 | 매크로 페이지 위 · 홈 오른쪽: 앞으로 30일 경제·시장 일정 (미국 FRED 발표 일정, 국내는 규칙 계산 + `collector/econ_calendar.py` 의 `KR_MANUAL`) |

## 폴더

```
collector/   파이썬 수집기 (run.py 가 진입점)
  sources.py   KRX·WICS·ECOS·FRED
  build.py     수익률·RS·섹터·시장폭 계산
  signals.py   수정주가 보정, 보통주 필터, 시장 국면, VCP, 종목 차트
  fundamentals.py  KRX 밸류 + OpenDART 분기 실적·재무
  us.py        미국: Yahoo Finance 가격·실적
  econ_calendar.py  경제·시장 일정 (FRED 발표 일정 + 국내 규칙 계산)
  demo.py      가짜 데이터 (미리보기용)
site/        정적 사이트 (index.html, app.js, style.css, config.js)
worker/      Cloudflare Worker (실시간 시세 중계)
.github/workflows/update.yml
```

## 0. 로컬 미리보기 (키 없이)

```bash
pip install -r collector/requirements.txt
python collector/run.py --demo
cd site && python -m http.server 8000     # http://localhost:8000
```

## 1. 필요한 키

| 이름 | 필수 | 발급처 | 용도 |
|---|---|---|---|
| `KRX_ID`, `KRX_PW` | ✅ | data.krx.co.kr 회원가입 | pykrx 전 종목 시세 (KRX 가 로그인 필수로 바뀜) |
| `KIS_APP_KEY`, `KIS_APP_SECRET` | ✅ | apiportal.koreainvestment.com | 실시간 지수. **GitHub 가 아니라 Worker 에 등록** (3번) |
| `ECOS_API_KEY` | 권장 | ecos.bok.or.kr/api | 금리·환율 |
| `FRED_API_KEY` | 권장 | fred.stlouisfed.org | 미국 금리·물가·고용·금융여건 지표 |
| `OPENDART_API_KEY` | 권장 | opendart.fss.or.kr (무료) | 국내 종목 분기 실적·재무 |


## 2. GitHub 설정

1. 새 저장소를 만들고 이 폴더를 push
2. **Settings → Pages → Source: GitHub Actions**
3. **Settings → Secrets and variables → Actions** 에 KRX·ECOS·FRED 키 등록 (KIS 키는 3번 Worker 에)
4. **Actions → update → Run workflow** 에서 `slot=close`, `force` 체크 → 첫 실행
   - 처음엔 1년치를 거슬러 받아서 10분 안팎 걸립니다. 이후엔 하루치만 받습니다.
5. 끝나면 `https://아이디.github.io/저장소명/` 에서 확인

데이터는 `store` 브랜치에 **커밋 1개로 덮어써서** 보관하므로 저장소 용량이 계속 커지지 않습니다.

## 3. 실시간 Worker (Cloudflare, 무료 플랜으로 충분)

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create KV        # 나온 id 를 wrangler.toml 에 붙여넣기
npx wrangler secret put KIS_APP_KEY
npx wrangler secret put KIS_APP_SECRET
# wrangler.toml 의 ALLOWED_ORIGINS 를 "https://아이디.github.io" 로 바꾸기
npx wrangler deploy
```

배포 주소 + `/quotes` 를 `site/config.js` 의 `QUOTES_URL` 에 넣고 push 하면, 지수 띠가 15초마다 갱신됩니다.
Worker 가 응답을 엣지에 15초 캐시하므로 방문자가 많아도 KIS 호출 수는 일정합니다.
`STOCKS` 변수에 종목을 넣으면(최대 10개) 지수 옆에 함께 표시됩니다.

## 4. 주의

- **시세 재배포**: 사이트가 공개이므로 KIS 실시간 시세를 불특정 다수에게 보여주는 셈입니다. 한국투자증권 Open API 이용약관의 재배포 조항을 확인하세요. 문제가 되면 `CACHE_SEC` 를 늘려 지연 시세로 운영하거나, 지수만 남기세요.
- **WICS**: FnGuide 의 비공식 엔드포인트라 예고 없이 바뀔 수 있습니다. 실패하면 직전 분류를 그대로 씁니다.
- Actions 예약 실행은 수 분~수십 분 늦게 시작될 수 있습니다. 슬롯은 cron 식으로 고정되므로 늦어도 내용은 맞습니다.

## 확장 아이디어

- OpenDART 공시 목록
- 투자자별 수급(KIS `inquire-investor`)
- 종목 상세 페이지 (캔들·이동평균·RS 추이)

## 데이터 처리 메모

- **수정주가**: 상장주식수(시가총액÷종가)가 하루에 15% 넘게 바뀌고 주가가 거의 반비례로 움직인 날을 액면분할·병합·무상증자로 보고, 그 이전 가격을 보정합니다. 보정 내역은 `store/cache/_events.json`에 남습니다.
- **종목 차트**: 패널에 시가·고가·저가를 함께 저장하고 `data/charts/{종목코드}.json`(최근 260거래일, 수정주가 기준)을 만듭니다. 차트는 [Lightweight Charts](https://github.com/tradingview/lightweight-charts)(Apache 2.0)로 그립니다.
- **종목 필터**: 우선주(코드 끝자리가 0이 아니거나 이름이 '…우'), 스팩을 RS·시장폭·섹터 계산에서 뺍니다.
- **참고한 방법론**: 시장 국면과 VCP는 IBD(William O'Neil)·Mark Minervini의 방법론과 [tradermonty/claude-trading-skills](https://github.com/tradermonty/claude-trading-skills)(MIT)의 Market Breadth Analyzer · Distribution Day Monitor · FTD Detector · Exposure Coach · VCP Screener 아이디어를 국내 일별 데이터에 맞게 단순화해 새로 구현했습니다. 기준값은 `collector/signals.py` 맨 위 상수에서 바꿀 수 있습니다. 모두 규칙 기반 참고치이며 투자 권유가 아닙니다.
- **미국 데이터**: 가격은 Yahoo Finance(yfinance, 비공식)라 막히는 날이 있을 수 있고, 그때는 직전 데이터를 그대로 씁니다. 실적도 Yahoo Finance 분기 재무제표(최근 4~5분기)를 하루 120종목씩 나눠 받아 약 5일마다 한 바퀴 갱신합니다(SEC EDGAR는 GitHub Actions IP를 차단). PER·시총은 최근 4분기 EPS·순이익으로 근사합니다.
