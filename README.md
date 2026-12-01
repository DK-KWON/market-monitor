# Market Monitor

국내 주식시장 대시보드. **실시간 지수**와 **Claude 시장 브리핑**을 넣은 정적 사이트(GitHub Pages)입니다.

```
┌──────────── GitHub Actions (하루 3번) ────────────┐
│ 08:20 장전  : 매크로 갱신 + 브리핑                 │
│ 12:10 장중  : KIS 장중 지수 + 뉴스 → 브리핑         │
│ 16:45 마감  : KRX 전 종목 → 섹터·RS 계산 + 브리핑    │
│   ↓ JSON                                          │
│ store 브랜치(데이터 보관)  →  GitHub Pages 배포      │
└───────────────────────────────────────────────────┘
브라우저 ──15초마다──▶ Cloudflare Worker ──▶ KIS API (실시간 지수)
                      (KIS 키는 여기에만 있음)
```

| 페이지 | 내용 |
|---|---|
| 시장 | 실시간 지수 띠, Claude 브리핑, KOSPI/KOSDAQ 차트, 상승·하락 종목 수, 섹터 등락, 특징 종목 |
| 섹터 | WICS 대분류 10개의 기간별 수익률(시총가중), 구성 종목 |
| RS 점수 | 전 종목 상대강도 백분위(IBD 방식) + 필터 |
| 매크로 | 기준금리·국고채·환율(ECOS), 미 국채·VIX·S&P·나스닥·WTI(FRED) |
| 브리핑 | 최근 60건 기록 |

## 폴더

```
collector/   파이썬 수집기 (run.py 가 진입점)
  sources.py   KRX·WICS·ECOS·FRED·네이버 뉴스·KIS
  build.py     수익률·RS·섹터·시장폭 계산
  brief.py     Claude 브리핑 (숫자는 수집 데이터만 쓰도록 강제)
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
| `ANTHROPIC_API_KEY` | 선택 (유료) | console.anthropic.com | Claude 브리핑. 없으면 브리핑 칸·메뉴가 숨겨짐 |
| `KIS_APP_KEY`, `KIS_APP_SECRET` | ✅ | apiportal.koreainvestment.com | 실시간·장중 지수 |
| `ECOS_API_KEY` | 권장 | ecos.bok.or.kr/api | 금리·환율 |
| `FRED_API_KEY` | 권장 | fred.stlouisfed.org | 미국 금리·지수 |
| `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET` | 선택 | developers.naver.com (검색 API) | 브리핑용 뉴스 헤드라인 (Anthropic 키가 있을 때만 사용) |

선택 변수(Variables): `CLAUDE_MODEL` (기본 `claude-sonnet-5-5`), `BRIEF_WEB_SEARCH=1` (Claude 가 직접 웹 검색, 비용 증가).

## 2. GitHub 설정

1. 새 저장소를 만들고 이 폴더를 push
2. **Settings → Pages → Source: GitHub Actions**
3. **Settings → Secrets and variables → Actions** 에 위 키 등록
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
- **브리핑**: 수집한 숫자와 뉴스 헤드라인만 근거로 쓰도록 프롬프트로 막아 두었지만, 요약이 틀릴 수 있습니다. 화면에도 그렇게 표기됩니다.
- Actions 예약 실행은 수 분~수십 분 늦게 시작될 수 있습니다. 슬롯은 cron 식으로 고정되므로 늦어도 내용은 맞습니다.

## 확장 아이디어

- OpenDART 공시 → 브리핑 재료 추가, 종목별 "최근 공시 한 줄 요약"
- 투자자별 수급(KIS `inquire-investor`)
- 종목 상세 페이지 (캔들·이동평균·RS 추이)
