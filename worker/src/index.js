/**
 * 실시간 시세 중계 (Cloudflare Worker)
 *
 *   GET /quotes              →  { ts, session, items: [{ key, name, value, chg, chg_pct, up, down, kind }] }  (지수)
 *   GET /quotes?codes=005930,000660  →  지수 + 요청한 국내 종목 현재가 (최대 20개, 6자리 코드만)
 *
 * - KIS 앱키·시크릿은 Worker 비밀값(secret)으로만 보관 → 브라우저에는 절대 노출되지 않음
 * - 접근 토큰은 KV 에 저장해 24시간 재사용 (KIS 토큰 발급은 1분 1회 제한)
 * - 응답은 엣지 캐시에 장중 CACHE_SEC 초, 장외 5분 보관 → 방문자가 많아도 KIS 호출은 일정
 */

const KIS = "https://openapi.koreainvestment.com:9443"; // wrangler.toml 의 compatibility_date ≥ 2024-09-02 필요 (커스텀 포트 허용)

const INDICES = [
  { key: "KOSPI", name: "코스피", code: "0001" },
  { key: "KOSDAQ", name: "코스닥", code: "1001" },
  { key: "KOSPI200", name: "코스피200", code: "2001" },
];

function kst(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600e3);
}

/** 장 상태: pre(08:00~09:00) / open(09:00~15:30) / closed */
function session(now = new Date()) {
  const t = kst(now);
  const dow = t.getUTCDay();
  if (dow === 0 || dow === 6) return "closed";
  const hm = t.getUTCHours() * 100 + t.getUTCMinutes();
  if (hm >= 900 && hm < 1530) return "open";
  if (hm >= 800 && hm < 900) return "pre";
  return "closed";
}

async function getToken(env) {
  const cached = await env.KV.get("kis_token", "json");
  if (cached && cached.exp > Date.now() + 10 * 60e3) return cached.token;

  const r = await fetch(`${KIS}/oauth2/tokenP`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", appkey: env.KIS_APP_KEY, appsecret: env.KIS_APP_SECRET }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`KIS 토큰 발급 실패: ${JSON.stringify(j).slice(0, 200)}`);
  const exp = Date.now() + (Number(j.expires_in) || 86400) * 1000;
  await env.KV.put("kis_token", JSON.stringify({ token: j.access_token, exp }), { expirationTtl: 86400 });
  return j.access_token;
}

async function kisGet(env, token, path, trId, params) {
  const url = `${KIS}${path}?${new URLSearchParams(params)}`;
  const r = await fetch(url, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${token}`,
      appkey: env.KIS_APP_KEY,
      appsecret: env.KIS_APP_SECRET,
      tr_id: trId,
      custtype: "P",
    },
  });
  const j = await r.json();
  if (j.rt_cd !== "0") throw new Error(`${trId} 실패: ${j.msg1 || r.status}`);
  return j.output;
}

const num = (x) => (x === undefined || x === null || x === "" ? null : Number(x));

async function stockQuote(env, token, code) {
  const o = await kisGet(env, token, "/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100",
    { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code });
  return { key: code, name: code, kind: "stock", value: num(o.stck_prpr), chg: num(o.prdy_vrss), chg_pct: num(o.prdy_ctrt),
    high: num(o.stck_hgpr), low: num(o.stck_lwpr), open: num(o.stck_oprc), vol: num(o.acml_vol), tval: num(o.acml_tr_pbmn) };
}

async function fetchQuotes(env, codes = []) {
  const token = await getToken(env);
  const items = [];
  for (const ix of INDICES) {
    const o = await kisGet(env, token, "/uapi/domestic-stock/v1/quotations/inquire-index-price", "FHPUP02100000",
      { FID_COND_MRKT_DIV_CODE: "U", FID_INPUT_ISCD: ix.code });
    const pct = num(o.bstp_nmix_prdy_ctrt);
    const chgAbs = num(o.bstp_nmix_prdy_vrss);
    items.push({
      key: ix.key, name: ix.name, kind: "index",
      value: num(o.bstp_nmix_prpr),
      chg: chgAbs === null ? null : Math.sign(pct || 0) * Math.abs(chgAbs), // 부호는 등락률 기준으로 통일
      chg_pct: pct,
      up: num(o.ascn_issu_cnt), down: num(o.down_issu_cnt),
      open: num(o.bstp_nmix_oprc), high: num(o.bstp_nmix_hgpr), low: num(o.bstp_nmix_lwpr),
    });
  }
  // 사이트가 요청한 종목 (보고 있는 종목 + 관심·보유). KIS 초당 호출 제한 때문에 5개씩 나눠서
  for (let i = 0; i < codes.length; i += 5) {
    const got = await Promise.all(codes.slice(i, i + 5).map((c) => stockQuote(env, token, c).catch(() => null)));
    items.push(...got.filter(Boolean));
    if (i + 5 < codes.length) await new Promise((r) => setTimeout(r, 300));
  }
  // 선택: 종목 몇 개 (STOCKS="005930:삼성전자,000660:SK하이닉스")
  for (const pair of (env.STOCKS || "").split(",").filter(Boolean).slice(0, 10)) {
    const [code, name] = pair.split(":");
    const o = await kisGet(env, token, "/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100",
      { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code });
    items.push({ key: code, name: name || code, kind: "stock", value: num(o.stck_prpr), chg: num(o.prdy_vrss), chg_pct: num(o.prdy_ctrt) });
  }
  return items;
}

function cors(env, req) {
  const allowed = (env.ALLOWED_ORIGINS || "*").split(",").map((s) => s.trim());
  const origin = req.headers.get("origin") || "";
  const ok = allowed.includes("*") || allowed.includes(origin);
  return {
    "access-control-allow-origin": ok ? (allowed.includes("*") ? "*" : origin) : allowed[0],
    "access-control-allow-methods": "GET, OPTIONS",
    vary: "origin",
  };
}

/* ───────── 예약 실행 (GitHub 예약 실행 대신) ─────────
 * GitHub Actions 의 schedule 이 이 계정에서 동작하지 않아, Cloudflare Cron Trigger 가
 * 정해진 시각에 워크플로를 workflow_dispatch 로 실행한다. 시각은 UTC (KST = UTC+9).
 * 필요: 비밀값 GH_TOKEN (세분화 토큰, market-monitor·market-brief-bot 의 Actions: Read and write)
 */
const JOBS = {
  "50 22 * * SUN-THU": [{ repo: "DK-KWON/market-brief-bot", wf: "market-brief.yml", inputs: { mode: "am" } }],   // 07:50 KST 아침 시황
  "20 23 * * SUN-THU": [{ repo: "DK-KWON/market-monitor", wf: "update.yml", inputs: { slot: "pre" } }],          // 08:20 KST 장전 수집
  "45 7 * * MON-FRI": [{ repo: "DK-KWON/market-monitor", wf: "update.yml", inputs: { slot: "close" } }],         // 16:45 KST 마감 수집
  "50 8 * * MON-FRI": [{ repo: "DK-KWON/market-brief-bot", wf: "market-brief.yml", inputs: { mode: "pm" } }],    // 17:50 KST 저녁 시황
};
async function dispatch(env, { repo, wf, inputs }) {
  const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${wf}/dispatches`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json", "user-agent": "market-monitor-cron", "content-type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs }),
  });
  console.log(`${repo} ${wf} ${JSON.stringify(inputs)} → ${r.status}${r.ok ? "" : " " + (await r.text()).slice(0, 200)}`);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(env, req) });
    if (url.pathname !== "/quotes") return new Response("not found", { status: 404 });

    const sess = session();
    const ttl = sess === "open" ? Number(env.CACHE_SEC || 15) : 300;
    const cache = caches.default;
    const codes = [...new Set((url.searchParams.get("codes") || "").split(",").map((x) => x.trim()).filter((x) => /^\d{6}$/.test(x)))].sort().slice(0, 20);
    const cacheKey = new Request(`${url.origin}/quotes?codes=${codes.join(",")}`, { method: "GET" });

    let res = await cache.match(cacheKey);
    if (!res) {
      let body, status = 200;
      try {
        body = { ts: new Date().toISOString(), session: sess, items: await fetchQuotes(env, codes) };
      } catch (e) {
        body = { ts: new Date().toISOString(), session: sess, items: [], error: String(e.message || e) };
        status = 502;
      }
      res = new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${status === 200 ? ttl : 10}` },
      });
      if (status === 200) ctx.waitUntil(cache.put(cacheKey, res.clone()));
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors(env, req))) out.headers.set(k, v);
    return out;
  },

  async scheduled(event, env, ctx) {
    const jobs = JOBS[event.cron] || [];
    if (!jobs.length) console.log(`등록되지 않은 예약: ${event.cron}`);
    if (!env.GH_TOKEN) return console.log("GH_TOKEN 비밀값이 없어 실행하지 않음");
    ctx.waitUntil(Promise.all(jobs.map((j) => dispatch(env, j))));
  },
};
