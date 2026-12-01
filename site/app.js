/* Market Monitor — 정적 대시보드. data/*.json 을 읽어 해시 라우팅으로 페이지를 그린다. */
"use strict";

const CFG = window.MM_CONFIG || {};
const $ = (s, el = document) => el.querySelector(s);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const FONT = "Pretendard, system-ui, -apple-system, 'Malgun Gothic', sans-serif";

/* ───────── DOM 헬퍼 ───────── */
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
}

/* ───────── 데이터 ───────── */
const cache = {};
let META = null;
function get(name) {
  if (!cache[name]) {
    const v = META ? META.generated : Date.now();
    cache[name] = fetch(`data/${name}?v=${encodeURIComponent(v)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  }
  return cache[name];
}

/* ───────── 포맷 ───────── */
const isNum = (x) => typeof x === "number" && isFinite(x);
const fmt = (x, d = 0) => (isNum(x) ? x.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const pct = (x, d = 2) => (isNum(x) ? `${x > 0 ? "+" : ""}${x.toFixed(d)}%` : "–");
const sgn = (x) => (isNum(x) ? (x > 0 ? "up" : x < 0 ? "down" : "") : "");
const eok = (x) => (isNum(x) ? (x >= 10000 ? `${fmt(x / 10000, 1)}조` : `${fmt(x)}억`) : "–");

/** 등락률 셀 배경: 빨강(상승)·파랑(하락) 두 색, 0 근처는 무채색 */
function heat(v, cap = 5) {
  if (!isNum(v) || v === 0) return "";
  const a = Math.min(Math.abs(v) / cap, 1) * 0.32 + 0.04;
  return v > 0 ? `rgba(229,56,59,${a})` : `rgba(35,112,205,${a})`;
}
function rsBadge(v) {
  if (!isNum(v)) return h("span", { class: "rs" }, "–");
  const style = v >= 80 ? { background: css("--series"), color: "#fff" }
    : v >= 60 ? { background: "rgba(37,125,224,.18)", color: css("--text") } : { background: css("--chip"), color: css("--text-2") };
  return h("span", { class: "rs", style }, fmt(v));
}

/* ───────── 상태 (sessionStorage) ───────── */
const UI = {
  get(k, d) { try { return JSON.parse(sessionStorage.getItem("mm." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { sessionStorage.setItem("mm." + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};

/* ───────── 차트 ───────── */
let charts = [];
function disposeCharts() { charts.forEach((c) => c.dispose()); charts = []; }
window.addEventListener("resize", () => charts.forEach((c) => c.resize()));

function baseOpt() {
  const t2 = css("--text-3"), line = css("--line");
  return {
    textStyle: { fontFamily: FONT, color: css("--text-2") },
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    tooltip: { trigger: "axis", backgroundColor: css("--surface"), borderColor: line, textStyle: { color: css("--text"), fontSize: 12 },
      axisPointer: { type: "line", lineStyle: { color: t2, type: "dashed" } } },
    xAxis: { axisLine: { lineStyle: { color: line } }, axisTick: { show: false }, axisLabel: { color: t2, fontSize: 11 }, splitLine: { show: false } },
    yAxis: { axisLine: { show: false }, axisLabel: { color: t2, fontSize: 11 }, splitLine: { lineStyle: { color: line } } },
  };
}
function mount(el, option) {
  const c = echarts.init(el, null, { renderer: "svg" });
  c.setOption(option);
  charts.push(c);
  return c;
}
function cut(series, days) {
  if (!series || !series.d) return { d: [], v: [] };
  const from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const i = Math.max(0, series.d.findIndex((d) => d >= from));
  return { d: series.d.slice(i), v: series.v.slice(i) };
}
function lineChart(el, s, { unit = "", digits = 2, color = css("--series") } = {}) {
  const o = baseOpt();
  mount(el, {
    ...o,
    tooltip: { ...o.tooltip, valueFormatter: (v) => `${fmt(v, digits)}${unit}` },
    xAxis: { ...o.xAxis, type: "category", data: s.d, boundaryGap: false,
      axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true, formatter: (d) => d.slice(2, 7).replace("-", ".") } },
    yAxis: { ...o.yAxis, type: "value", scale: true },
    series: [{ type: "line", data: s.v, showSymbol: false, lineStyle: { width: 2, color }, itemStyle: { color },
      areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + "33" }, { offset: 1, color: color + "00" }]) } }],
  });
}
/** 가로 막대: 이름 ↔ 값(%) — 상승 빨강, 하락 파랑 */
function barChart(el, items) {
  const o = baseOpt();
  const up = css("--up"), down = css("--down");
  const sorted = [...items].sort((a, b) => a.v - b.v);
  mount(el, {
    ...o,
    grid: { ...o.grid, left: 8, right: 56 },
    tooltip: { ...o.tooltip, trigger: "item", axisPointer: undefined, formatter: (p) => `${p.name}<br><b>${pct(p.value)}</b>` },
    xAxis: { ...o.xAxis, type: "value", axisLabel: { ...o.xAxis.axisLabel, formatter: (v) => `${v}%` }, splitLine: { lineStyle: { color: css("--line") } } },
    yAxis: { ...o.yAxis, type: "category", data: sorted.map((x) => x.name), splitLine: { show: false }, axisLabel: { color: css("--text"), fontSize: 12 } },
    series: [{ type: "bar", barWidth: "58%", data: sorted.map((x) => ({ value: +x.v.toFixed(2), itemStyle: { color: x.v >= 0 ? up : down, borderRadius: x.v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } })),
      label: { show: true, position: "right", color: css("--text-2"), fontSize: 11, formatter: (p) => pct(p.value) } }],
  });
}

/* ───────── 공통 UI ───────── */
function card(title, sub = "", src = "") {
  const body = h("div");
  const el = h("div", { class: "card" }, h("div", { class: "card-h" }, h("b", {}, title), sub && h("span", { class: "sub" }, sub), src && h("span", { class: "src" }, src)), body);
  return { el, body };
}
function seg(options, value, onChange) {
  return h("div", { class: "seg" }, options.map((o) => h("button", { class: o === value ? "on" : null, onclick: () => onChange(o) }, o)));
}
/** 정렬 가능한 표. cols: [{k, t, l?, f?(row)→Node|string, bg?(row)}] */
function table(rows, cols, { sortKey = null, desc = true, limit = 300, onRow = null } = {}) {
  const wrap = h("div", { class: "tbl-wrap" });
  let key = sortKey, dir = desc;
  const draw = () => {
    const sorted = key ? [...rows].sort((a, b) => {
      const x = a[key], y = b[key];
      if (!isNum(x) && !isNum(y)) return String(x ?? "").localeCompare(String(y ?? "")) * (dir ? -1 : 1);
      if (!isNum(x)) return 1; if (!isNum(y)) return -1;
      return dir ? y - x : x - y;
    }) : rows;
    wrap.replaceChildren(h("table", {},
      h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.l ? "l" : null, onclick: () => { dir = key === c.k ? !dir : true; key = c.k; draw(); } },
        c.t, key === c.k ? (dir ? " ↓" : " ↑") : "")))),
      h("tbody", {}, sorted.slice(0, limit).map((r) => h("tr", { class: onRow ? "click" : null, onclick: onRow ? () => onRow(r) : null },
        cols.map((c) => h("td", { class: [c.l ? "l" : "", c.cls ? c.cls(r) : ""].join(" ").trim() || null, style: c.bg ? { background: c.bg(r) } : null },
          c.f ? c.f(r) : (r[c.k] ?? "–"))))))));
  };
  draw();
  return wrap;
}
const nameCol = { k: "n", t: "종목", l: true, f: (r) => h("span", { class: "nm-cell" }, h("b", {}, r.n), h("span", {}, r.c)) };
const pctCol = (k, t, cap = 5) => ({ k, t, f: (r) => pct(r[k]), cls: (r) => sgn(r[k]), bg: (r) => heat(r[k], cap) });

/* ───────── 실시간 띠 ───────── */
let pollTimer = null;
const lastOf = (s) => {
  if (!s || !s.v || !s.v.length) return null;
  const v = s.v, n = v.length;
  return { value: v[n - 1], chg: n > 1 ? (v[n - 1] / v[n - 2] - 1) * 100 : null, date: s.d[n - 1] };
};
async function renderLive() {
  const box = $("#live");
  let data = null;
  if (CFG.QUOTES_URL) {
    try { data = await fetch(CFG.QUOTES_URL, { cache: "no-store" }).then((r) => r.json()); } catch { data = null; }
  }
  const [m, mc] = await Promise.all([get("market.json"), get("macro.json")]);
  const cards = [];
  const live = !!(data && data.items && data.items.length);
  if (live) {
    for (const q of data.items) cards.push(quoteCard(q.name, q.value, q.chg_pct, q.kind === "index" ? 2 : 0, data.session === "open"));
  } else {
    for (const [k, s] of Object.entries(m?.index || {})) { const l = lastOf(s); if (l) cards.push(quoteCard(k, l.value, l.chg, 2, false)); }
  }
  // 해외 지수·환율: FRED·ECOS 최근 종가
  for (const [label, key, d] of [["S&P500", "S&P 500", 2], ["나스닥", "나스닥 종합", 2], ["원/달러", "원/달러", 1]]) {
    const l = lastOf(mc?.[key]);
    if (l) cards.push(quoteCard(label, l.value, l.chg, d, false));
  }
  const meta = live && data.session === "open" ? "실시간" : m ? `종가 기준 · ${m.asof}` : "";
  box.replaceChildren(...cards, h("div", { class: "live-meta" }, meta));
  clearTimeout(pollTimer);
  if (CFG.QUOTES_URL) pollTimer = setTimeout(renderLive, (data?.session === "open" ? (CFG.POLL_SEC || 15) : 120) * 1000);
}
function quoteCard(name, value, chgPct, digits, live) {
  return h("div", { class: "q" },
    h("div", { class: "nm" }, name, live && h("span", { class: "badge live" }, h("span", { class: "dot" }), "LIVE")),
    h("div", { class: "v" }, fmt(value, digits)),
    h("div", { class: `c ${sgn(chgPct)}` }, `${isNum(chgPct) ? (chgPct > 0 ? "▲ " : chgPct < 0 ? "▼ " : "") : ""}${pct(chgPct)}`));
}

/* ───────── 테마 (권동규 리서치 사이트와 같은 키를 써서 두 사이트가 같은 테마를 유지) ───────── */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("dk.theme", t); } catch { /* 저장 불가 */ }
  route();
}

/* ───────── 브리핑 카드 ───────── */
const MOOD = { risk_on: "위험선호", neutral: "중립", risk_off: "위험회피" };
function briefCard(b, { compact = false } = {}) {
  if (!b) return h("div", { class: "card brief" }, h("div", { class: "empty" }, "아직 브리핑이 없습니다. ANTHROPIC_API_KEY 를 등록하면 장전·장중·마감에 자동 생성됩니다."));
  return h("div", { class: "card brief" },
    h("div", { class: "brief-head" },
      h("span", { class: "badge" }, `${b.slot_label || ""} 브리핑`),
      h("span", { class: "hl" }, b.headline),
      b.mood && h("span", { class: `mood ${b.mood}` }, MOOD[b.mood] || b.mood)),
    h("div", { class: "issues" }, (b.issues || []).map((it) => h("div", { class: "issue" },
      h("h4", {}, it.title),
      h("p", {}, it.summary),
      !compact && it.evidence?.length > 0 && h("ul", {}, it.evidence.map((e) => h("li", {}, e))),
      it.tickers?.length > 0 && h("div", { class: "chips" }, it.tickers.map((t) => h("a", { class: "chip", href: `#rs?q=${t.code}` }, t.name)))))),
    b.watch?.length > 0 && h("div", { class: "watch" }, h("b", {}, "체크포인트 "), b.watch.join(" · ")),
    h("div", { class: "brief-meta" }, `${b.generated} 생성 · ${b.model === "demo" ? "예시 데이터" : "Claude 요약"}${b.news_used ? ` · 뉴스 ${b.news_used}건 참고` : ""} · 수치는 수집 데이터 기준`));
}

/* ───────── 페이지: 시장 ───────── */
const SPANS = { "1개월": 31, "3개월": 92, "6개월": 183, "1년": 366, "3년": 1100 };
async function renderMarket(v) {
  const [m, sec, briefs] = await Promise.all([get("market.json"), get("sector.json"), get("briefs.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  v.append(h("h1", {}, "시장 개요", h("small", {}, `기준일 ${m.asof}`)));
  if (briefs?.items?.length) v.append(h("div", { class: "grid" }, briefCard(briefs.items[0])));

  const span = UI.get("mk.span", "6개월");
  v.append(h("div", { class: "bar" }, seg(Object.keys(SPANS), span, (p) => { UI.set("mk.span", p); route(); })));
  const g = h("div", { class: "grid g2" });
  v.append(g);
  for (const [name, s] of Object.entries(m.index || {})) {
    const c = cut(s, SPANS[span]);
    if (!c.v.length) continue;
    const ch = (c.v[c.v.length - 1] / c.v[0] - 1) * 100;
    const k = card(name, h("span", { class: sgn(ch) }, `${span} ${pct(ch, 1)}`), "KRX");
    const el = h("div", { class: "chart" });
    k.body.append(el); g.append(k.el);
    requestAnimationFrame(() => lineChart(el, c, { digits: 2 }));
  }

  const kp = h("div", { class: "grid g4" });
  for (const [mk, b] of Object.entries(m.breadth || {})) {
    const tot = b.up + b.down + b.flat || 1;
    kp.append(h("div", { class: "card kpi" }, h("div", { class: "l" }, `${mk} 상승 / 하락`),
      h("div", { class: "v" }, h("span", { class: "up" }, fmt(b.up)), " / ", h("span", { class: "down" }, fmt(b.down))),
      h("div", { class: "s" }, `상승 비율 ${fmt(b.up / tot * 100)}%`)));
    kp.append(h("div", { class: "card kpi" }, h("div", { class: "l" }, `${mk} 200일선 위 종목`),
      h("div", { class: "v" }, `${fmt(b.above_ma200)}%`), h("div", { class: "s" }, `52주 신고가 ${fmt(b.new_high)}종목`)));
  }
  v.append(kp);

  const g2 = h("div", { class: "grid g2" });
  if (sec?.rows?.length) {
    const k = card("섹터 등락", "1일 · 시총가중", "WICS");
    const el = h("div", { class: "chart", style: { height: `${Math.max(260, sec.rows.length * 28)}px` } });
    k.body.append(el); g2.append(k.el);
    requestAnimationFrame(() => barChart(el, sec.rows.filter((r) => isNum(r["1일"])).map((r) => ({ name: r.name, v: r["1일"] }))));
  }
  const mv = card("특징 종목", "시총 1,000억 이상");
  const tab = UI.get("mk.mv", "상승");
  const map = { 상승: m.movers.gainers, 하락: m.movers.losers, "RS 급상승": m.movers.rs_up };
  mv.body.append(h("div", { class: "bar" }, seg(Object.keys(map), tab, (t) => { UI.set("mk.mv", t); route(); })),
    table(map[tab] || [], [nameCol, { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (r) => fmt(r.p) }, pctCol("r1d", "1일", 10),
      tab === "RS 급상승" ? { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) } : { k: "cap", t: "시총", f: (r) => eok(r.cap) }], { sortKey: null }));
  g2.append(mv.el);
  v.append(g2);
}

/* ───────── 페이지: 섹터 ───────── */
async function renderSector(v) {
  const [sec, st] = await Promise.all([get("sector.json"), get("stocks.json")]);
  if (!sec) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const periods = sec.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];
  const p = UI.get("sec.p", "1개월");
  v.append(h("h1", {}, "섹터", h("small", {}, `WICS 대분류 · 시총가중 · 기준일 ${sec.asof}`)));
  v.append(h("div", { class: "bar" }, seg(periods, p, (x) => { UI.set("sec.p", x); route(); })));

  const g = h("div", { class: "grid g2" });
  const k = card(`${p} 수익률`);
  const el = h("div", { class: "chart", style: { height: `${Math.max(280, sec.rows.length * 30)}px` } });
  k.body.append(el); g.append(k.el);
  requestAnimationFrame(() => barChart(el, sec.rows.filter((r) => isNum(r[p])).map((r) => ({ name: r.name, v: r[p] }))));

  const members = card("구성 종목", "왼쪽 표에서 섹터를 고르세요");
  const pick = (name) => {
    members.el.querySelector(".sub").textContent = name;
    const rows = (st?.rows || []).filter((r) => r.s === name);
    members.body.replaceChildren(table(rows, [nameCol, { k: "cap", t: "시총", f: (r) => eok(r.cap) }, pctCol("r1d", "1일"), pctCol("r1m", "1개월", 15),
      { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }], { sortKey: "cap", limit: 100 }));
  };
  const caps = { "1일": 3, "1주": 6, "1개월": 10, "3개월": 20, "6개월": 30, "1년": 50 };
  const t = card("섹터 표", "행을 누르면 구성 종목");
  t.body.append(table(sec.rows, [{ k: "name", t: "섹터", l: true }, { k: "n", t: "종목수" }, { k: "cap", t: "시총", f: (r) => eok(r.cap) },
    ...periods.map((x) => pctCol(x, x, caps[x] || 10)), { k: "up_ratio", t: "1일 상승비율", f: (r) => `${fmt(r.up_ratio)}%` }],
  { sortKey: p, onRow: (r) => pick(r.name) }));
  g.append(members.el);
  v.append(g, h("div", { class: "grid" }, t.el));
  if (sec.rows[0]) pick([...sec.rows].sort((a, b) => (b[p] ?? -1e9) - (a[p] ?? -1e9))[0].name);
}

/* ───────── 페이지: RS 점수 ───────── */
async function renderRS(v, params) {
  const st = await get("stocks.json");
  if (!st) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const s = UI.get("rs.f", { q: "", m: "전체", sec: "전체", min: 0, cap: 0 });
  if (params.get("q")) s.q = params.get("q");
  const secs = ["전체", ...new Set(st.rows.map((r) => r.s))].sort();
  v.append(h("h1", {}, "RS 점수", h("small", {}, `전 종목 상대강도 백분위(1~99) · 기준일 ${st.asof}`)));

  const out = h("div");
  const apply = () => {
    UI.set("rs.f", s);
    const q = s.q.trim().toLowerCase();
    const rows = st.rows.filter((r) => (!q || r.n.toLowerCase().includes(q) || r.c.includes(q))
      && (s.m === "전체" || r.m === s.m) && (s.sec === "전체" || r.s === s.sec)
      && (!s.min || (r.rs ?? 0) >= s.min) && (!s.cap || (r.cap ?? 0) >= s.cap));
    out.replaceChildren(h("div", { class: "card" },
      table(rows, [nameCol, { k: "m", t: "시장", l: true }, { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (r) => fmt(r.p) },
        pctCol("r1d", "1일"), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) },
        { k: "rs_chg", t: "RS 1주 변화", f: (r) => (isNum(r.rs_chg) ? `${r.rs_chg > 0 ? "+" : ""}${fmt(r.rs_chg)}` : "–"), cls: (r) => sgn(r.rs_chg) },
        { k: "rs21", t: "1개월", f: (r) => fmt(r.rs21) }, { k: "rs63", t: "3개월", f: (r) => fmt(r.rs63) }, { k: "rs126", t: "6개월", f: (r) => fmt(r.rs126) },
        pctCol("hi52", "52주 고점비", 30), pctCol("ma200", "200일선 이격", 30), { k: "cap", t: "시총", f: (r) => eok(r.cap) }],
      { sortKey: "rs" }),
      h("div", { class: "hint" }, `${fmt(rows.length)}종목 · 상위 300개 표시. RS = 최근 3개월에 2배 가중한 1년 수익률의 전 종목 백분위(IBD 방식).`)));
  };
  const sel = (opts, key) => h("select", { onchange: (e) => { s[key] = e.target.value; apply(); } }, opts.map((o) => h("option", { selected: s[key] === o ? true : null }, o)));
  v.append(h("div", { class: "bar" },
    h("input", { placeholder: "종목명·코드 검색", value: s.q, oninput: (e) => { s.q = e.target.value; apply(); } }),
    sel(["전체", "KOSPI", "KOSDAQ"], "m"), sel(secs, "sec"),
    h("select", { onchange: (e) => { s.min = +e.target.value; apply(); } }, [0, 70, 80, 90].map((x) => h("option", { value: x, selected: s.min === x ? true : null }, x ? `RS ${x} 이상` : "RS 전체"))),
    h("select", { onchange: (e) => { s.cap = +e.target.value; apply(); } }, [[0, "시총 전체"], [1000, "1,000억 이상"], [5000, "5,000억 이상"], [10000, "1조 이상"]]
      .map(([x, l]) => h("option", { value: x, selected: s.cap === x ? true : null }, l)))), out);
  apply();
}

/* ───────── 페이지: 매크로 ───────── */
async function renderMacro(v) {
  const mc = await get("macro.json");
  if (!mc || !Object.keys(mc).length) return v.append(h("div", { class: "empty" }, "매크로 데이터가 없습니다. ECOS·FRED API 키를 등록하세요."));
  const span = UI.get("mc.span", "1년");
  v.append(h("h1", {}, "매크로"), h("div", { class: "bar" }, seg(Object.keys(SPANS), span, (p) => { UI.set("mc.span", p); route(); })));
  const g = h("div", { class: "grid g3" });
  v.append(g);
  for (const [name, s] of Object.entries(mc)) {
    const c = cut(s, SPANS[span]);
    if (c.v.length < 2) continue;
    const last = c.v[c.v.length - 1], first = c.v[0];
    const isRate = s.unit === "%";
    const diff = isRate ? `${last - first > 0 ? "+" : ""}${((last - first) * 100).toFixed(0)}bp` : pct((last / first - 1) * 100, 1);
    const k = card(name, `${fmt(last, isRate ? 2 : last > 100 ? 0 : 2)}${s.unit === "%" ? "%" : s.unit === "원" ? "원" : ""} · ${span} ${diff}`, s.src);
    const el = h("div", { class: "chart", style: { height: "200px" } });
    k.body.append(el); g.append(k.el);
    requestAnimationFrame(() => lineChart(el, c, { unit: isRate ? "%" : "", digits: isRate ? 2 : last > 100 ? 0 : 2 }));
  }
}

/* ───────── 페이지: 브리핑 기록 ───────── */
async function renderBrief(v) {
  const b = await get("briefs.json");
  v.append(h("h1", {}, "브리핑 기록", h("small", {}, "장 시작 전 · 장중 · 장 마감, 최근 60건")));
  const items = b?.items || [];
  if (!items.length) return v.append(briefCard(null));
  for (const it of items) v.append(h("div", { class: "grid" }, briefCard(it)));
}

/* ───────── 라우터 ───────── */
const PAGES = { market: renderMarket, sector: renderSector, rs: renderRS, macro: renderMacro, brief: renderBrief };
async function route() {
  const [id, qs] = (location.hash.slice(1) || "market").split("?");
  const page = PAGES[id] ? id : "market";
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${page}`));
  disposeCharts();
  const v = $("#view");
  const fresh = h("div");
  try { await PAGES[page](fresh, new URLSearchParams(qs || "")); } catch (e) { console.error(e); fresh.append(h("div", { class: "empty" }, `오류: ${e.message}`)); }
  v.replaceChildren(fresh);
  charts.forEach((c) => c.resize());
}

async function boot() {
  META = await fetch(`data/meta.json?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  $("#updated").textContent = META ? `· 데이터 갱신 ${META.generated}${META.demo ? " (예시 데이터)" : ""}` : "";
  document.querySelectorAll(".theme button").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.t)));
  get("briefs.json").then((b) => {
    if (b?.items?.length) return;
    document.querySelector('#nav a[href="#brief"]')?.remove();
    document.querySelector("#brief-note")?.remove();
  });
  window.addEventListener("hashchange", route);
  renderLive();
  route();
}
boot();
