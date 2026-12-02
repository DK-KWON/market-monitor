/**
 * 실시간 시세 중계 (Cloudflare Worker)
 *
 *   GET /quotes    →  { ts, session, items: [{ key, name, value, chg, chg_pct, up, down, kind }] }
 *   GET /telegram  →  { ts, channel, title, posts: [{ id, url, date, text, views, photo }] }
 *                     공개 텔레그램 채널(t.me/s/채널)의 최근 글. 키 필요 없음. 5분 캐시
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

async function fetchQuotes(env) {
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
    });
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


/* ───────── 텔레그램 공개 채널 최근 글 ───────── */
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENT[e.toLowerCase()] ?? m));

async function fetchTelegram(channel) {
  const r = await fetch(`https://t.me/s/${channel}`, { headers: { "user-agent": "Mozilla/5.0 (market-monitor)", "accept-language": "ko" } });
  if (!r.ok) throw new Error(`t.me ${r.status}`);
  const posts = [];
  let cur = null, title = "";
  let inText = 0, textDone = false, inReply = 0;
  const rw = new HTMLRewriter()
    .on("meta[property='og:title']", { element(e) { title = e.getAttribute("content") || title; } })
    .on("div.tgme_widget_message[data-post]", { element(e) {
      cur = { id: Number((e.getAttribute("data-post") || "").split("/")[1]) || 0, text: "", date: null, views: null, photo: null };
      cur.url = `https://t.me/${channel}/${cur.id}`;
      posts.push(cur); textDone = false;
    } })
    .on(".tgme_widget_message_reply", { element(e) { inReply++; e.onEndTag(() => { inReply--; }); } })   // 답장 인용문은 건너뜀
    .on("div.tgme_widget_message_text", { element(e) {
      if (!cur || textDone || inReply) return;
      inText++;
      e.onEndTag(() => { inText--; textDone = true; });
    }, text(t) { if (cur && inText > 0 && !textDone) cur.text += t.text; } })
    .on("div.tgme_widget_message_text br", { element() { if (cur && inText > 0 && !textDone) cur.text += "\n"; } })
    .on("a.tgme_widget_message_photo_wrap", { element(e) {
      const m = /url\('([^']+)'\)/.exec(e.getAttribute("style") || "");
      if (cur && m && !cur.photo) cur.photo = m[1];
    } })
    .on("span.tgme_widget_message_views", { text(t) { if (cur) cur.views = ((cur.views || "") + t.text).trim(); } })
    .on("time[datetime]", { element(e) { if (cur && !cur.date) cur.date = e.getAttribute("datetime"); } });
  await rw.transform(r).arrayBuffer();
  const out = posts.filter((p) => p.id && (p.text.trim() || p.photo))
    .map((p) => ({ ...p, text: decode(p.text).replace(/\n{3,}/g, "\n\n").trim() }))
    .sort((a, b) => b.id - a.id).slice(0, 20);
  return { channel, title: decode(title), posts: out };
}

async function cached(req, env, ctx, key, ttl, make) {
  const cache = caches.default;
  const cacheKey = new Request(`${new URL(req.url).origin}/${key}`, { method: "GET" });
  let res = await cache.match(cacheKey);
  if (!res) {
    let body, status = 200;
    try { body = { ts: new Date().toISOString(), ...(await make()) }; }
    catch (e) { body = { ts: new Date().toISOString(), error: String(e.message || e) }; status = 502; }
    res = new Response(JSON.stringify(body), {
      status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${status === 200 ? ttl : 10}` },
    });
    if (status === 200) ctx.waitUntil(cache.put(cacheKey, res.clone()));
  }
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(cors(env, req))) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(env, req) });
    if (url.pathname === "/telegram") {
      const ch = (env.TELEGRAM_CHANNEL || "dk_kwon").replace(/[^A-Za-z0-9_]/g, "");
      return cached(req, env, ctx, `telegram-${ch}`, Number(env.TELEGRAM_CACHE_SEC || 300), () => fetchTelegram(ch));
    }
    if (url.pathname !== "/quotes") return new Response("not found", { status: 404 });

    const sess = session();
    const ttl = sess === "open" ? Number(env.CACHE_SEC || 15) : 300;
    const cache = caches.default;
    const cacheKey = new Request(`${url.origin}/quotes`, { method: "GET" });

    let res = await cache.match(cacheKey);
    if (!res) {
      let body, status = 200;
      try {
        body = { ts: new Date().toISOString(), session: sess, items: await fetchQuotes(env) };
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
};
