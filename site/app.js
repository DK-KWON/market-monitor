/* Market Monitor — 정적 대시보드. data/*.json 을 읽어 해시 라우팅으로 페이지를 그린다. */
"use strict";

const CFG = window.MM_CONFIG || {};
const $ = (s, el = document) => el.querySelector(s);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const FONT = "'IBM Plex Sans KR', system-ui, -apple-system, 'Malgun Gothic', sans-serif";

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
const isUS = (r) => r && r.m === "US";
/** 미국 금액: 1e8 달러 단위 값 → $1.2T / $34.5B / $120M */
const usd = (x) => {
  if (!isNum(x)) return "–";
  const d = x * 1e8;
  return d >= 1e12 ? `$${(d / 1e12).toFixed(2)}T` : d >= 1e9 ? `$${(d / 1e9).toFixed(1)}B` : `$${Math.round(d / 1e6)}M`;
};
const capFmt = (r, k = "cap") => (isUS(r) ? usd(r[k]) : eok(r[k]));
const priceFmt = (r, x = r.p) => (isUS(r) ? `$${fmt(x, 2)}` : fmt(x));

function rsBadge(v) {
  if (!isNum(v)) return h("span", { class: "rs" }, "–");
  const style = v >= 80 ? { background: css("--series"), color: "#fff" }
    : v >= 60 ? { background: "color-mix(in srgb, var(--series) 18%, var(--surface))", color: css("--text") } : { background: css("--chip"), color: css("--text-2") };
  return h("span", { class: "rs", style }, fmt(v));
}

/* ───────── 상태 (sessionStorage) ───────── */
const UI = {
  get(k, d) { try { return JSON.parse(sessionStorage.getItem("mm." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { sessionStorage.setItem("mm." + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};

/* ───────── 차트 ───────── */
let charts = [];
let stockChart = null;
let lwCharts = [];
function disposeCharts() {
  charts.forEach((c) => c.dispose()); charts = [];
  lwCharts.forEach((c) => c.destroy()); lwCharts = [];
  if (stockChart) { stockChart.destroy(); stockChart = null; }
}

/* ───────── 봉 차트 공통 ───────── */
const SPAN_DAYS = { "1개월": 21, "3개월": 63, "6개월": 126, "1년": 252, "3년": 756, "5년": 1260 };
/** 지수 이력 {d,v,o,h,l,a} → 봉 차트 데이터. scale: 거래대금(거래량) 나눗셈 */
const toBars = (s, scale) => ({ d: s.d, c: s.v, o: s.o, h: s.h, l: s.l, a: s.a && s.a.length === s.d.length ? s.a.map((x) => x / scale) : null });
function candleCard(title, sub, src, data, { days = 126, unit = "억", digits = 2, height = 300, volLabel = "거래대금" } = {}) {
  const k = card(title, sub, src);
  const legend = h("div", { class: "legend mono" });
  const el = h("div", { style: { width: "100%", height: `${height}px` } });
  k.body.append(legend, el);
  requestAnimationFrame(() => { if (window.StockChart) lwCharts.push(window.StockChart.mount(el, legend, data, { days, unit, digits, volLabel })); });
  return k.el;
}
/** 이동평균 선택 칩 (모든 차트 공통, 브라우저에 저장) */
function maChips() {
  const SC = window.StockChart;
  if (!SC) return null;
  const sel = SC.loadMA();
  return h("div", { class: "ma-chips" }, h("span", { class: "l" }, "이동평균"),
    SC.MA_ALL.map((p) => h("button", {
      class: sel.includes(p) ? "on" : null, style: { "--c": SC.MA_COLOR[p] },
      onclick: (e) => {
        const cur = SC.loadMA();
        const next = cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p].sort((a, b) => a - b);
        SC.saveMA(next);
        [...lwCharts, stockChart].filter(Boolean).forEach((c) => c.setMA(next));
        e.currentTarget.classList.toggle("on", next.includes(p));
      } }, `${p}`)));
}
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
function lineChart(el, s, { unit = "", digits = 2, color = css("--series"), xfmt = (d) => d.slice(2, 7).replace("-", ".") } = {}) {
  const o = baseOpt();
  mount(el, {
    ...o,
    tooltip: { ...o.tooltip, valueFormatter: (v) => `${fmt(v, digits)}${unit}` },
    xAxis: { ...o.xAxis, type: "category", data: s.d, boundaryGap: false,
      axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true, formatter: xfmt } },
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
function seg(options, value, onChange, label = (o) => o) {
  return h("div", { class: "seg" }, options.map((o) => h("button", { class: o === value ? "on" : null, onclick: () => onChange(o) }, label(o))));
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
      h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.l ? "l" : null, "data-k": c.k, onclick: () => { dir = key === c.k ? !dir : true; key = c.k; draw(); } },
        c.t, key === c.k ? (dir ? " ↓" : " ↑") : "")))),
      h("tbody", {}, sorted.slice(0, limit).map((r) => h("tr", { class: onRow ? "click" : null, onclick: onRow ? () => onRow(r) : null },
        cols.map((c) => h("td", { class: [c.l ? "l" : "", c.cls ? c.cls(r) : ""].join(" ").trim() || null, "data-k": c.k, style: c.bg ? { background: c.bg(r) } : null },
          c.f ? c.f(r) : (r[c.k] ?? "–"))))))));
  };
  draw();
  return wrap;
}
const nameCol = { k: "n", t: "종목", l: true, f: (r) => h("a", { class: "nm-cell", href: `#stock?c=${r.c}`, onclick: (e) => e.stopPropagation() }, h("b", {}, r.n), h("span", {}, r.c)) };
const pctCol = (k, t) => ({ k, t, f: (r) => pct(r[k]), cls: (r) => sgn(r[k]) });

/* ───────── 테마 (권동규 리서치 사이트와 같은 키를 써서 두 사이트가 같은 테마를 유지) ───────── */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("dk.theme", t); } catch { /* 저장 불가 */ }
  route();
}

/* ───────── 공통 조각 ───────── */
const md = (d) => (d ? d.slice(5).replace("-", "/") : "");
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
function pageHead(title, sub, right = null) {
  return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, title), sub && h("p", { class: "page-sub" }, sub)), right);
}
// DOM 의 append/replaceChildren 은 null 을 "null" 글자로 찍는다 → 빈 값은 건너뛰게
for (const P of [Element.prototype, DocumentFragment.prototype]) for (const k of ["append", "replaceChildren", "prepend"]) {
  const f = P[k]; P[k] = function (...a) { return f.apply(this, a.flat().filter((x) => x != null && x !== false && x !== "")); };
}
const fact = (label, value, sub = "", cls = "") => h("div", { class: "fact" }, h("div", { class: "fl" }, label), h("div", { class: `fv ${cls}` }, value), sub && h("div", { class: "fs" }, sub));
const box = (label, value, sub = "", cls = "") => h("div", { class: "box" }, h("span", { class: "lbl" }, label), h("b", { class: cls }, value), sub ? h("span", { class: "lbl" }, ` ${sub}`) : null);
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
/** 작은 선 그래프 (SVG). w×h, 색은 currentColor */
function sparkSvg(vals, w = 96, hgt = 28, color = "currentColor") {
  const v = vals.filter(isNum);
  const svg = svgEl("svg", { viewBox: `0 0 ${w} ${hgt}`, width: w, height: hgt, "aria-hidden": "true" });
  if (v.length < 2) return svg;
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  const step = Math.max(1, Math.floor(v.length / 80));
  const pts = v.filter((_, i) => i % step === 0 || i === v.length - 1);
  svg.append(svgEl("polyline", { points: pts.map((x, i) => `${(i / (pts.length - 1)) * w},${2 + (1 - (x - lo) / r) * (hgt - 4)}`).join(" "), fill: "none", stroke: color, "stroke-width": 1.6 }));
  return svg;
}

/* ───────── 관심 종목 (이 브라우저) ───────── */
const WKEY = "dk.watch";
const watchList = () => LS.get(WKEY, ["005930", "000660"]);
const isWatched = (c) => watchList().includes(c);
function toggleWatch(c) { const w = watchList(); LS.set(WKEY, w.includes(c) ? w.filter((x) => x !== c) : [c, ...w].slice(0, 30)); }

/* ───────── 전 종목 (검색 · 관심 종목 시세) ───────── */
async function allStocks() {
  const [kr, us] = await Promise.all([get("stocks.json"), get("us_stocks.json")]);
  const rows = [...(kr?.rows || []), ...(us?.rows || [])];
  return { rows, by: Object.fromEntries(rows.map((r) => [r.c, r])) };
}
async function setupSearch() {
  const { rows, by } = await allStocks();
  $("#gsearch-list").replaceChildren(...rows.map((x) => h("option", { value: `${x.n} · ${x.c}` })));
  const go = (val) => {
    const t = val.trim(); const m = /·\s*(\S+)$/.exec(t);
    const hit = (m && by[m[1]]) || by[t.toUpperCase()] || rows.find((x) => x.n === t);
    if (hit) { location.hash = `#stock?c=${hit.c}`; $("#gsearch").value = ""; $("#gsearch").blur(); }
  };
  $("#gsearch").addEventListener("change", (e) => go(e.target.value));
  $("#gsearch").addEventListener("keydown", (e) => e.key === "Enter" && go(e.target.value));
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $("#gsearch").focus(); }
  });
}

/* ───────── 실시간 지수 (워커) ───────── */
let LIVE = null, liveTimer = null;
/** 실시간으로 받을 국내 종목: 지금 보는 종목 + 관심 + 보유 (6자리 코드, 최대 20개) */
function liveCodes() {
  const m = /[?&]c=(\d{6})(?:&|$)/.exec(decodeURIComponent(location.hash));
  const jr = LS.get("dk.journal", []).filter((t) => t.status === "open").map((t) => t.c);
  return [...new Set([m?.[1], ...jr, ...watchList()].filter((c) => /^\d{6}$/.test(c || "")))].slice(0, 20).sort();
}
let liveKey = "";
async function pollLive() {
  if (!CFG.QUOTES_URL) return;
  const codes = liveCodes();
  liveKey = codes.join(",");
  const url = codes.length ? `${CFG.QUOTES_URL}?codes=${liveKey}` : CFG.QUOTES_URL;
  try { LIVE = await fetch(url, { cache: "no-store" }).then((r) => r.json()); } catch { LIVE = null; }
  paintAllLive();
  clearTimeout(liveTimer);
  liveTimer = setTimeout(pollLive, (LIVE?.session === "open" ? (CFG.POLL_SEC || 15) : 180) * 1000);
}
/** 화면이 바뀌면: 필요한 종목이 달라졌을 때만 바로 다시 받고, 아니면 가진 값으로 칠함 */
function liveAfterRoute() {
  if (liveCodes().join(",") !== liveKey) pollLive(); else paintAllLive();
}
function paintAllLive() {
  document.querySelectorAll("[data-live]").forEach((el) => paintLive(el));
  if (IDX_LIVE?.v?.isConnected) {
    const q = (LIVE?.items || []).find((x) => x.kind === "index" && x.key === IDX_LIVE.key);
    const day = q && isNum(q.value) && q.value > 0 ? liveDay(q) : null;
    if (day) {
      IDX_LIVE.api.live?.({ value: q.value, open: q.open, high: q.high, low: q.low }, day);
      const ch = (q.value / IDX_LIVE.base - 1) * 100;
      IDX_LIVE.v.textContent = fmt(q.value, 2);
      IDX_LIVE.c.textContent = `${IDX_LIVE.span} ${pct(ch, 2)}`;
      IDX_LIVE.c.className = `num ix-c ${sgn(ch)}`;
      let t = IDX_LIVE.c.nextElementSibling;
      if (!t?.classList.contains("ix-t")) { t = h("span", { class: "num ix-t", style: { fontSize: "15px", marginLeft: "8px" } }); IDX_LIVE.c.after(t); }
      t.textContent = `오늘 ${pct(q.chg_pct, 2)}`; t.className = `num ix-t ${sgn(q.chg_pct)}`;
    }
  }
  document.querySelectorAll("[data-live-code]").forEach((el) => paintLiveStock(el));
  refreshDetector();
}
function paintLiveStock(el) {
  const q = (LIVE?.items || []).find((x) => x.kind === "stock" && x.key === el.dataset.liveCode);
  if (!q || !isNum(q.value) || !q.value) return;
  // 장중이거나 마감 직후(오늘 데이터 수집 전)에만 실시간 값으로 덮어씀. 그 밖(주말·밤·장 전)에는 KRX 공식 종가를 그대로 둬서 차트 종가와 맞춤
  if (!liveDay(q)) return;
  const v = el.querySelector(".lv"), c = el.querySelector(".lc"), b = el.querySelector(".lbadge");
  if (el.dataset.fmt === "head") {
    v.textContent = `${fmt(q.value)}원`;
    c.textContent = `${q.chg > 0 ? "+" : ""}${fmt(q.chg)}원 (${pct(q.chg_pct)})`;
  } else {
    v.textContent = fmt(q.value);
    c.textContent = pct(q.chg_pct);
  }
  c.className = `lc num ${sgn(q.chg_pct)}${el.dataset.fmt === "head" ? " chg" : ""}`;
  if (b) { b.hidden = !["open", "pre"].includes(LIVE.session); b.textContent = LIVE.session === "open" ? "실시간" : "장 시작 전"; }
  // 차트 마지막 봉을 오늘 실시간 값으로
  if (el.dataset.fmt === "head" && stockChart?.live) { const day = liveDay(q); if (day) stockChart.live(q, day); }
}
function paintLive(el) {
  const q = (LIVE?.items || []).find((x) => x.name === el.dataset.live || x.key === el.dataset.live);
  if (!q || !isNum(q.value)) return;
  // 장전(08:00~09:00)·주말·밤에는 KIS 등락률이 0 이라 덮어쓰지 않음 → 수집한 KRX 종가 기준 등락률(차트와 같은 값)을 그대로 둠
  if (!liveDay(q)) return;
  el.querySelector(".v").textContent = fmt(q.value, 2);
  const c = el.querySelector(".c");
  c.textContent = pct(q.chg_pct); c.className = `c num ${sgn(q.chg_pct)}`;
  const b = el.querySelector(".badge");
  if (b) b.hidden = LIVE.session !== "open";
}

/* ───────── 시황 (시황 봇) ───────── */
/** 시황 글 → 줄 목록 [{type:"h"|"l"|"note", text}] (첫 줄 제목 제외) */
function briefLines(text) {
  const L = text.split("\n");
  const out = [];
  L.forEach((ln, i) => {
    if (i === 0 || !ln.trim()) return;
    const t = ln.trim();
    if (t.startsWith("※")) out.push({ type: "note", text: t });
    else if (!L[i - 1].trim() && !/^[•\d(-]/.test(t) && t.length <= 30) out.push({ type: "h", text: t });
    else out.push({ type: "l", text: t });
  });
  return out;
}
/** 섹션 이름(일부 글자)으로 해당 섹션 줄만 */
function briefSection(lines, keys) {
  const out = []; let on = false;
  for (const x of lines) {
    if (x.type === "h") on = keys.some((k) => x.text.includes(k));
    if (on && x.type !== "note") out.push(x);
  }
  return out;
}
function briefView(lines, cls = "") {
  const link = (s) => s.split(/(https?:\/\/[^\s]+)/g).map((p) => (/^https?:\/\//.test(p) ? h("a", { href: p, target: "_blank", rel: "noopener" }, p.replace(/^https?:\/\//, "").slice(0, 40)) : p));
  return h("div", { class: `bf ${cls}` }, lines.map((x) => h("div", { class: x.type === "h" ? "h" : x.type === "note" ? "note" : "ln" }, link(x.text))));
}
const briefDay = (b) => (/\[(.+?)\]/.exec(b.text.split("\n")[0]) || [])[1] || md(b.date);
const tgLink = () => CFG.TELEGRAM_LINK || "https://t.me/dk_kwon";

/* ───────── 홈: 국내 · 미국 ───────── */
const GUIDE = (sc) => (sc >= 60
  ? ["att", "공격 국면", "돌파 매수가 잘 통하는 시기예요. 모멘텀·RS 상위·VCP 돌파 위주로, 손절 기준(-7~8%)은 그대로 지키세요."]
  : sc >= 40 ? ["mid", "중립 국면", "추세가 확실한 종목만 작은 비중으로 보세요. 모멘텀 상위 중 50일선 위 종목과 실적이 좋아지는 종목이 우선이에요."]
    : ["def", "방어 국면", "새 돌파 매수는 실패가 잦아요. 들고 있는 종목의 손절선부터 점검하고, 현금 비중을 높게 두세요."]);
function bestNow(score) {
  const r = (score?.rows || []).filter((x) => isNum(x.ex20_recent));
  return r.length ? r.reduce((a, b) => (b.ex20_recent > a.ex20_recent ? b : a)) : null;
}
function regimeSide(rg, strat, withA200) {
  const [tone, label, text] = GUIDE(rg.score);
  const ex = rg.exposure || {}, ftd = rg.ftd || {};
  const best = bestNow(strat?.score);
  const go = (k) => (e) => { e.preventDefault(); UI.set("sc.k", k); location.hash = "#screen"; };
  // 아래 '시장 체력' 카드와 같은 값(KOSPI+KOSDAQ 보통주, 200거래일 이력 있는 종목)을 써서 두 숫자가 항상 같게
  const a200 = withA200 ? rg.components?.["200일선 위 종목 비율"] : null;
  const lead = isNum(a200) ? `200일선 위에 있는 종목은 ${fmt(a200)}%예요. ` : "";
  return h("div", { class: "hero-side" },
    h("div", { style: { display: "flex", alignItems: "center", gap: "8px" } }, h("span", { class: `pill ${tone}` }, label),
      h("b", { class: "num", style: { fontSize: "20px" } }, fmt(rg.score)), h("span", { class: "lbl" }, "/ 100"),
      isNum(rg.score_1w) ? h("span", { class: "lbl" }, ` · 1주 전보다 ${rg.score - rg.score_1w > 0 ? "+" : ""}${fmt(rg.score - rg.score_1w)}`) : null),
    h("p", {}, lead + text),
    h("div", { class: "hero-boxes" },
      box("권장 주식 비중", ex.range ? `${ex.range[0]}~${ex.range[1]}%` : "–"),
      box("바닥 신호", ftd.state || "–"),
      best ? h("a", { class: "box wide", href: "#screen", onclick: go(best.name), style: { color: "var(--text)", textDecoration: "none" } },
        h("span", { class: "lbl" }, "지금 통하는 전략"), h("b", {}, best.name), h("span", { class: "lbl" }, ` 최근 3개월 ${best.ex20_recent > 0 ? "+" : ""}${fmt(best.ex20_recent, 1)}%p →`)) : null));
}
async function heroCard(v, rg, strat, withA200, withBrief) {
  const d = withBrief ? await get("briefs.json") : null;
  const b = d?.briefs?.[0];
  const side = rg && isNum(rg.score) ? regimeSide(rg, strat, withA200) : null;
  if (!b && !side) return;
  let main = null;
  if (b) {
    const lines = briefLines(b.text);
    let pick = [...briefSection(lines, ["흐름", "핵심"]), ...briefSection(lines, ["마감", "간밤"])];
    if (!pick.length) pick = lines.filter((x) => x.type !== "note").slice(0, 8);
    main = h("div", { style: { minWidth: 0 } },
      h("div", { class: "brief-top" }, h("span", { class: "pill" }, b.label), h("b", { class: "day" }, briefDay(b)),
        h("span", { class: "lbl" }, `${(b.sent_at || "").slice(11, 16)} · 시황 봇`),
        h("span", { class: "links" }, h("a", { href: "#brief" }, "지난 시황"), h("a", { href: tgLink(), target: "_blank", rel: "noopener", style: { color: "var(--text-2)" } }, "텔레그램으로 받아보기 ↗"))),
      briefView(pick.slice(0, 12)),
      h("a", { href: `#brief?id=${b.id}`, style: { display: "inline-block", marginTop: "10px", fontSize: "13px", fontWeight: 600 } }, "전체 시황 보기 →"));
  }
  v.append(h("section", { class: `card hero${main && side ? "" : " solo"}`, style: { padding: "22px 24px" } }, main, side));
}
/** 지수 타일 4개. live: 워커 실시간 이름 */
function tiles(v, items) {
  v.append(h("div", { class: "tiles" }, items.filter((x) => x.s?.v?.length).map((x) => {
    const s = x.s, n = s.v.length, chg = n > 1 ? (s.v[n - 1] / s.v[n - 2] - 1) * 100 : null;
    const el = h("a", { class: "tile", href: x.href || "#", "data-live": x.live || null, style: { textDecoration: "none" } },
      h("div", {}, h("div", { class: "lbl" }, x.name, x.live ? h("span", { class: "badge", hidden: true }, h("i"), "LIVE") : null),
        h("div", { class: "v num" }, fmt(s.v[n - 1], 2)), h("span", { class: `c num ${sgn(chg)}` }, pct(chg))),
      h("span", { style: { color: chg >= 0 ? "var(--up)" : "var(--down)" } }, sparkSvg(s.v.slice(-60))));
    if (x.live) setTimeout(() => paintLive(el), 0);
    return el;
  })));
}
/** 큰 지수 차트: 지수 탭 · 기간 · (접힌) 이동평균 */
function indexPanel(v, index, { key, src, scale, unit, volLabel }) {
  const names = Object.keys(index || {}).filter((k) => index[k]?.v?.length);
  if (!names.length) return;
  const pick = names.includes(UI.get(`${key}.ix`)) ? UI.get(`${key}.ix`) : names[0];
  const span = UI.get(`${key}.span`, "6개월");
  const s = index[pick];
  const n = SPAN_DAYS[span], i0 = Math.max(0, s.v.length - 1 - n);
  const last = s.v[s.v.length - 1], ch = (last / s.v[i0] - 1) * 100;
  const legend = h("div", { class: "legend" });
  const el = h("div", { class: "index-chart" });
  v.append(h("section", { class: "card" },
    h("div", { class: "ixhead" },
      h("div", {}, h("div", { class: "tabs" }, names.map((x) => h("button", { class: x === pick ? "on" : null, onclick: () => { UI.set(`${key}.ix`, x); route(); } }, x))),
        h("div", { style: { marginTop: "6px" } }, h("b", { class: "big num ix-v" }, fmt(last, 2)), " ", h("span", { class: `num ix-c ${sgn(ch)}`, style: { fontSize: "15px" } }, `${span} ${pct(ch, 2)}`))),
      h("span", { class: "grow" }),
      seg(Object.keys(SPAN_DAYS), span, (p) => { UI.set(`${key}.span`, p); route(); }),
      h("details", { class: "opts" }, h("summary", {}, "이동평균"), h("div", { style: { marginTop: "8px" } }, maChips()))),
    legend, el, h("div", { class: "lbl", style: { textAlign: "right", marginTop: "4px" } }, src)));
  const card_ = v.lastElementChild;
  requestAnimationFrame(() => {
    const api = window.StockChart.mount(el, legend, toBars(s, scale), { days: n, unit, digits: 2, volLabel });
    lwCharts.push(api);
    // 실시간 지수(국내만: 워커가 KOSPI·KOSDAQ 을 줌)
    IDX_LIVE = { key: pick, api, base: s.v[i0], span, v: card_.querySelector(".ix-v"), c: card_.querySelector(".ix-c") };
    paintAllLive();
  });
}
let IDX_LIVE = null;
/** 지금 장중인지, 또는 장 마감 뒤 오늘 데이터 수집 전(평일 15:30~20:00)인지 → 오늘 봉을 실시간 값으로 그려도 되는 때 */
function liveDay(q) {
  const k = new Date(Date.now() + 9 * 3600e3), hm = k.getUTCHours() * 100 + k.getUTCMinutes(), wd = k.getUTCDay();
  const ok = LIVE?.session === "open" || (wd >= 1 && wd <= 5 && hm >= 1530 && hm < 2000 && q.open > 0);
  return ok ? k.toISOString().slice(0, 10) : null;
}
/** 시장 체력 카드: 반원 게이지 + 구성 요소 */
function healthCard(rg, universe) {
  const comps = Object.entries(rg.components || {});
  const NAME = { "200일선 위 종목 비율": "200일선 위 종목", "50일선 위 종목 비율": "50일선 위 종목", "상승 종목 비율 (10일 평균)": "오른 종목 비율 (10일)", "신고가 우위 (10일)": "신고가 우세 (10일)", "지수 추세 (20일간 50·200일선 위)": "지수 추세" };
  const a = Math.max(0, Math.min(100, rg.score)) / 100 * Math.PI;
  const gx = 60 - 50 * Math.cos(a), gy = 58 - 50 * Math.sin(a);
  const tone = rg.score >= 60 ? "var(--ok)" : rg.score >= 40 ? "var(--warn)" : "var(--down)";
  const g = svgEl("svg", { width: 120, height: 66, viewBox: "0 0 120 66", role: "img", "aria-label": `시장 체력 ${fmt(rg.score)}점` });
  g.append(svgEl("path", { d: "M10,58 A50,50 0 0 1 110,58", fill: "none", stroke: "var(--chip)", "stroke-width": 10, "stroke-linecap": "round" }));
  if (rg.score > 0.5) g.append(svgEl("path", { d: `M10,58 A50,50 0 0 1 ${gx.toFixed(1)},${gy.toFixed(1)}`, fill: "none", stroke: tone, "stroke-width": 10, "stroke-linecap": "round" }));
  const dd = rg.distribution || {}, ftd = rg.ftd || {}, ex = rg.exposure || {};
  return h("section", { class: "card" },
    h("div", { class: "card-h" }, h("b", {}, "시장 체력"), h("span", { class: "src" }, universe)),
    h("div", { class: "gauge" }, g, h("div", {}, h("b", { class: "score num" }, fmt(rg.score)), h("span", { class: "lbl" }, " / 100"),
      isNum(rg.score_1w) ? h("div", { class: "lbl" }, `1주 전보다 ${rg.score - rg.score_1w > 0 ? "+" : ""}${fmt(rg.score - rg.score_1w)}`) : null)),
    comps.map(([k, x]) => h("div", { class: "comp-row" }, h("span", {}, NAME[k] || k),
      h("span", { class: "bar8" }, h("i", { style: { width: `${isNum(x) ? x : 0}%` } })), h("b", { class: "num" }, isNum(x) ? fmt(x) : "–"))),
    h("div", { class: "facts-mini" },
      box("분배일 (25일)", Object.values(dd).map((x) => x.length).join(" · ") || "–", Object.keys(dd).join("·")),
      box("팔로스루 데이", ftd.state || "–", ftd.state === "FTD 확인" ? md(ftd.date) : "")),
    h("details", { class: "more" }, h("summary", {}, "계산 방법"),
      h("ul", { class: "method" },
        h("li", {}, `체력 점수: ${universe} 중 200일선·50일선 위 종목 비율, 10일 평균 오른 종목 비율, 10일 신고가 ÷ (신고가+신저가), 최근 20거래일 중 ${rg.main || "지수"}가 50·200일선 위에 있던 비율의 평균`),
        h("li", {}, "분배일: 지수가 0.2% 이상 하락하고 거래대금(거래량)이 전일보다 늘어난 날, 최근 25거래일 기준"),
        h("li", {}, "팔로스루 데이: 8% 이상 조정 후 저점을 깨지 않은 반등 4일차 이후 1.5% 이상 상승 + 거래 증가"),
        (ex.notes || []).length ? h("li", {}, `권장 비중 근거: ${ex.notes.join(" · ")}`) : null,
        h("li", {}, "IBD·미너비니 방법론을 단순화한 참고치예요"))));
}
/** 업종 지도: 크기 = 시총(없으면 같은 크기), 색 = 등락 */
function treemapCard(title, items, sub, onPick) {
  const el = h("div", { class: "treemap", role: "img", "aria-label": `${title}. ${items.map((x) => `${x.name} ${pct(x.v)}`).join(", ")}` });
  const W = 100, H = 100, out = [];
  const its = [...items].filter((x) => isNum(x.v)).sort((a, b) => (b.w || 1) - (a.w || 1));
  const tot = its.reduce((s, x) => s + (x.w || 1), 0);
  const scaled = its.map((x) => ({ ...x, a: (x.w || 1) / tot * W * H }));
  const worst = (row, w) => { const s = row.reduce((p, x) => p + x.a, 0); return Math.max(...row.map((x) => Math.max(w * w * x.a / (s * s), s * s / (w * w * x.a)))); };
  (function lay(list, x, y, w, hh) {
    if (!list.length) return;
    const short = Math.min(w, hh); const row = [list[0]]; let i = 1;
    while (i < list.length && worst([...row, list[i]], short) <= worst(row, short)) row.push(list[i++]);
    const s = row.reduce((p, r) => p + r.a, 0);
    if (w >= hh) { const cw = s / hh; let yy = y; for (const r of row) { const rh = r.a / cw; out.push({ r, x, y: yy, w: cw, h: rh }); yy += rh; } lay(list.slice(i), x + cw, y, w - cw, hh); }
    else { const ch = s / w; let xx = x; for (const r of row) { const rw = r.a / ch; out.push({ r, x: xx, y, w: rw, h: ch }); xx += rw; } lay(list.slice(i), x, y + ch, w, hh - ch); }
  })(scaled, 0, 0, W, H);
  for (const c of out) {
    const v = c.r.v, a = Math.min(Math.abs(v) / 3, 1) * 70 + 12, col = v >= 0 ? "var(--up)" : "var(--down)";
    const tiny = c.w * c.h < 320 || c.w < 12 || c.h < 16;
    el.append(h("div", { class: `cell${tiny ? " tiny" : ""}`, title: `${c.r.name} ${pct(v)}`, style: { left: `${c.x}%`, top: `${c.y}%`, width: `${c.w}%`, height: `${c.h}%` } },
      h("div", { style: { background: `color-mix(in srgb, ${col} ${a.toFixed(0)}%, var(--surface))`, color: a > 45 ? "#fff" : "var(--text)" }, onclick: onPick ? () => onPick(c.r) : null },
        tiny ? null : h("div", { class: "n" }, c.r.name), h("div", { class: "p num" }, pct(v)))));
  }
  return h("section", { class: "card" }, h("div", { class: "card-h" }, h("b", {}, title), h("span", { class: "src" }, sub)), el);
}
/** 지도 카드: 업종 ↔ 종목 (finviz 지도처럼 업종 칸 안에 종목 타일). 종목 모드는 시총 상위 200개, 기간 1일·1주·1개월 */
const MAP_P = { "1일": "r1d", "1주": "r1w", "1개월": "r1m" };
const MAP_SCALE = { r1d: 3, r1w: 6, r1m: 12 };     // 이만큼 움직이면 가장 진한 색
function mixHex(a, b, t) {
  const p = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return a;
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, "0")).join("")}`;
}
function marketMapCard(key, secTitle, secItems, secSub, rows, onPick) {
  const mode = UI.get(`${key}.map`, "업종") === "종목" ? "종목" : "업종";
  const modeTabs = h("div", { class: "tabs" }, ["업종", "종목"].map((k) => h("button", { class: k === mode ? "on" : null, onclick: () => { UI.set(`${key}.map`, k); route(); } }, k)));
  if (mode === "업종" || !rows?.length) {
    const c = treemapCard(secTitle, secItems, secSub, onPick);
    if (rows?.length) c.querySelector(".card-h").append(modeTabs);
    return c;
  }
  const per = MAP_P[UI.get(`${key}.mapp`)] ? UI.get(`${key}.mapp`) : "1일";
  const k = MAP_P[per];
  const top = rows.filter((r) => isNum(r.cap) && r.cap > 0 && isNum(r[k])).sort((a, b) => b.cap - a.cap).slice(0, 200);
  const tot = top.reduce((s, r) => s + r.cap, 0);
  const surf = css("--surface"), up = css("--up"), down = css("--down"), txt = css("--text");
  const colOf = (v) => mixHex(v >= 0 ? up : down, surf, Math.min(Math.abs(v) / MAP_SCALE[k], 1) * 0.75 + 0.12);
  const groups = {};
  for (const r of top) (groups[r.s || "기타"] ||= []).push(r);
  const data = Object.entries(groups).map(([s, list]) => ({
    name: s, value: list.reduce((a, r) => a + r.cap, 0),
    children: list.map((r) => {
      const t = Math.min(Math.abs(r[k]) / MAP_SCALE[k], 1) * 0.75 + 0.12;
      return { name: r.n, value: r.cap, c: r.c, v: r[k], s, big: r.cap / tot > 0.025,
        itemStyle: { color: colOf(r[k]) }, label: { color: t > 0.55 ? "#fff" : txt } };
    }),
  }));
  const el = h("div", { class: "treemap smap", role: "img", "aria-label": `종목 지도 ${per}. 시총 상위 ${top.length}개를 업종별로 묶음` });
  const card_ = h("section", { class: "card" },
    h("div", { class: "card-h" }, h("b", {}, "종목 지도"), h("span", { class: "src" }, `시총 상위 ${top.length} · 크기 = 시가총액 · 색 = ${per} 등락`), modeTabs),
    h("div", { style: { marginTop: "8px" } }, seg(Object.keys(MAP_P), per, (x) => { UI.set(`${key}.mapp`, x); route(); })), el);
  requestAnimationFrame(() => {
    const c = mount(el, {
      textStyle: { fontFamily: FONT },
      tooltip: { backgroundColor: surf, borderColor: css("--line"), textStyle: { color: txt, fontSize: 12 },
        formatter: (p) => (p.data?.c ? `${p.data.name} · ${p.data.s}<br>${per} ${pct(p.data.v)}` : `${p.name}`) },
      series: [{
        type: "treemap", roam: false, nodeClick: false, breadcrumb: { show: false }, top: 0, left: 0, right: 0, bottom: 0, data,
        label: { show: true, overflow: "truncate", ellipsis: "", fontSize: 11, lineHeight: 14,
          formatter: (p) => (p.data?.big ? `${p.name}\n${pct(p.data.v, 1)}` : "") },
        upperLabel: { show: true, height: 16, color: css("--text-2"), fontSize: 11, overflow: "truncate", ellipsis: "", formatter: (p) => p.name },
        levels: [
          { itemStyle: { borderWidth: 0, gapWidth: 3, borderColor: surf } },
          { color: [surf], itemStyle: { borderColor: css("--line"), borderWidth: 1, gapWidth: 1 } },
          { itemStyle: { borderColor: surf, borderWidth: 1, gapWidth: 0 } },
        ],
      }],
    });
    c.on("click", (p) => { if (p.data?.c) location.hash = `#stock?c=${p.data.c}`; });
  });
  return card_;
}
/** 오늘 종가가 52주 최고가인 종목 (finviz·네이버 신고가 목록처럼). 오늘 많이 오른 순 */
function newHighs(rows, minCap = 0) {
  return rows.filter((r) => isNum(r.hi52) && r.hi52 >= -0.01 && (r.cap || 0) >= minCap && isNum(r.r1d)).sort((a, b) => b.r1d - a.r1d);
}
/** 순위 목록 (탭) */
function rankCard(map, key, sub) {
  const tab = map[UI.get(key)] ? UI.get(key) : Object.keys(map)[0];
  const body = h("div");
  const card_ = h("section", { class: "card" });
  const draw = (t) => {
    UI.set(key, t);
    const list = (map[t] || []).slice(0, 10);
    const half = Math.ceil(list.length / 2);
    const row = (r, i) => h("a", { class: "row", href: `#stock?c=${r.c}`, style: { gridTemplateColumns: "22px minmax(0,1fr) auto" } },
      h("span", { class: "rank num" }, i + 1), h("span", { style: { minWidth: 0 } }, h("span", { class: "nm" }, r.n), h("span", { class: "lbl" }, r.s)),
      h("span", { class: "rt" }, h("b", { class: "num" }, priceFmt(r)), h("span", { class: `num ${sgn(r.r1d)}` }, t.startsWith("RS") ? `RS ${fmt(r.rs)}` : pct(r.r1d))));
    card_.replaceChildren(
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, h("b", { style: { fontSize: "16px" } }, "오늘의 종목"),
        h("div", { class: "tabs" }, Object.keys(map).map((k) => h("button", { class: k === t ? "on" : null, onclick: () => draw(k) }, k))),
        h("span", { class: "lbl", style: { marginLeft: "auto" } }, sub)),
      list.length ? h("div", { class: "rank-cols" }, h("div", {}, list.slice(0, half).map((r, i) => row(r, i))), h("div", {}, list.slice(half).map((r, i) => row(r, i + half))))
        : h("p", { class: "hint" }, "오늘은 해당 종목이 없어요."));
  };
  draw(tab);
  return card_;
}
/** 오른쪽 레일: 시황 · 관심 · 보유 */
async function rail() {
  const { by } = await allStocks();
  const tab = UI.get("rail.t", "관심");
  const el = h("aside", { class: "rail", "aria-label": "시황 · 관심 종목" });
  el.append(await routineCard(), await signalDetector());
  const cal = calendarCard(await get("calendar.json"), { days: 7, compact: true });
  if (cal) el.append(cal);
  const jr = LS.get("dk.journal", []).filter((t) => t.status === "open");
  const list = tab === "보유" ? jr.map((t) => t.c) : watchList();
  const rows = list.map((c) => by[c]).filter(Boolean);
  el.append(h("section", { class: "card" },
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" } }, h("h2", {}, tab === "보유" ? "보유 종목" : "관심 종목"), h("span", { class: "lbl" }, rows.length)),
    h("div", { class: "tabs", style: { marginBottom: "6px" } }, ["관심", "보유"].map((k) => h("button", { class: k === tab ? "on" : null, onclick: () => { UI.set("rail.t", k); route(); } }, k))),
    rows.length ? rows.map((r) => h("a", { class: "row", href: `#stock?c=${r.c}`, style: { gridTemplateColumns: "minmax(0,1fr) auto" } },
      h("span", { style: { minWidth: 0 } }, h("span", { class: "nm" }, r.n), h("span", { class: "code" }, r.c)),
      h("span", { class: "rt", "data-live-code": isUS(r) ? null : r.c, "data-fmt": "row" }, h("b", { class: "num lv" }, priceFmt(r)), h("span", { class: `lc num ${sgn(r.r1d)}` }, pct(r.r1d)))))
      : h("p", { class: "hint" }, tab === "보유" ? "종목 페이지의 '매수 계산'에서 일지에 추가하면 여기에 보여요." : "종목 페이지에서 ☆ 관심을 누르면 여기에 모여요.")));
  const me = await myFeedSection();
  if (me) el.append(me);
  return el;
}

/** 미국 기업 개요(번역본)에서 핵심 줄 뽑기: 무엇을 하는 회사 · 사업 부문 · 주요 고객/제품 · 설립·본사 */
function usSum(ko) {
  if (!ko) return [];
  const clip = (t, n = 140) => {
    if (t.length <= n) return t;
    const cut = t.slice(0, n), i = Math.max(cut.lastIndexOf(", "), cut.lastIndexOf(" 및 "));
    return `${cut.slice(0, i > 50 ? i : n).replace(/[,;\s]+$/, "")} 등`;
  };
  const tidy = (t) => t
    .replace(/(?<=[은는이가] |\s)(?:[가-힣]+(?: [가-힣]+){0,2}, ){2,}[^.]*?(?:지역|국제적으로|전 세계|해외)(?:에서|적으로)?\s?/, "전 세계에서 ")
    .replace(/(?<=[은는이가] |\s)(?:[가-힣\u200b]+(?: [가-힣]+){0,2}, ){3,}[^.]*?에서\s?/, "여러 나라에서 ")
    .replace(/전 세계에서 에서/, "전 세계에서").replace(/^(이|그) 회사는\s*/, "").replace(/^또한\s*(회사는\s*)?/, "").replace(/\s+/g, " ").trim();
  const ss = ko.replace(/\s+/g, " ").split(/(?<=다\.)\s+/).map((x) => x.trim()).filter((x) => x.length > 8);
  if (!ss.length) return [];
  const commas = (x) => (x.match(/,/g) || []).length;
  const used = new Set([0]);
  const out = [clip(tidy(ss[0]), 160)];
  const pick = (re) => { const i = ss.findIndex((x, j) => !used.has(j) && re.test(x) && !/;|설립|본사/.test(x) && commas(x) <= 6 && x.length <= 260); if (i >= 0) { used.add(i); return ss[i]; } return null; };
  const seg = pick(/부문/);
  if (seg) out.push(clip(tidy(seg)));
  const cust = pick(/고객|판매합니다|공급합니다|제공합니다/);
  if (cust && out.length < 3) out.push(clip(tidy(cust)));
  const fd = ss.find((x) => /설립|본사/.test(x));
  if (fd) {
    const y = /(\d{4})년에? 설립/.exec(fd)?.[1];
    const hq = /([가-힣A-Za-z .]+?)에 본사/.exec(fd)?.[1]?.replace(/^.*(?:있으며|며|고)\s+/, "").trim();
    const t = [y ? `${y}년 설립` : null, hq ? `본사 ${hq}` : null].filter(Boolean).join(" · ");
    if (t) out.push(t);
  }
  return out;
}

/* ───────── 오늘의 루틴 (아침 · 마감 · 저녁) · 내 종목 소식 ───────── */
const SCREEN_STYLE = {
  "RS 순위": "오닐·IBD식 상대강도", "모멘텀": "학술 모멘텀 (12-1개월)", "실적 가속": "오닐 CAN SLIM의 C·A", "저변동성": "저변동성 이상현상",
  "VCP": "미너비니식", "예상 진입": "Stockbee·로스 하버식", "기술 신호": "볼린저·엘더·코너스", "눌림 반전": "데이비드 라이언식", "초기 전환": "와인스타인 1→2단계",
};
const kstNow = () => new Date(Date.now() + 9 * 3600e3);
const kstDate = (off = 0) => new Date(Date.now() + 9 * 3600e3 + off * 864e5).toISOString().slice(0, 10);
const chg = (s) => (s?.v?.length > 1 ? (s.v.at(-1) / s.v.at(-2) - 1) * 100 : null);
/** 내 종목(관심 + 보유)에 걸린 오늘의 신호: 스캐너 · 과열 · VCP */
async function mySignals() {
  const my = myCodes();
  if (!my.size) return [];
  const [su, us, vk, vu] = await Promise.all([get("setups.json"), get("us_setups.json"), get("vcp.json"), get("us_vcp.json")]);
  const out = [];
  for (const [d, mk] of [[su, "kr"], [us, "us"]]) {
    if (!d) continue;
    for (const x of d.anticip || []) if (my.has(x.c)) out.push({ d: d.asof, c: x.c, n: x.n, kind: "신호", tone: x.tier === "확인" ? "good" : "mid", t: `예상 진입 ${x.tier} · 5일 범위 ${fmt(x.rng5, 1)}% · 20일 고점까지 ${fmt(x.to_pivot, 1)}%`, href: `#screen?k=예상 진입&m=${mk === "us" ? "미국" : "국내"}` });
    for (const x of d.pullback || []) if (my.has(x.c)) out.push({ d: x.date, c: x.c, n: x.n, kind: "신호", tone: "good", t: `눌림 반전 · 고점 대비 ${fmt(x.dd, 1)}%에서 장중 반전`, href: `#screen?k=눌림 반전&m=${mk === "us" ? "미국" : "국내"}` });
    for (const x of d.early || []) if (my.has(x.c) && x.brk) out.push({ d: d.asof, c: x.c, n: x.n, kind: "신호", tone: "good", t: "초기 전환 · 오늘 20일 고점 돌파", href: `#screen?k=초기 전환&m=${mk === "us" ? "미국" : "국내"}` });
    const seen = new Set();
    for (const k of ["anticip", "pullback", "early"]) for (const x of d[k] || []) if (my.has(x.c) && x.heat?.length && !seen.has(x.c)) { seen.add(x.c); out.push({ d: d.asof, c: x.c, n: x.n, kind: "과열", tone: "off", t: x.heat.join(" · "), href: `#stock?c=${x.c}` }); }
  }
  for (const [d, mk] of [[vk, "국내"], [vu, "미국"]]) for (const x of d?.rows || []) if (my.has(x.c) && x.grade === "A") out.push({ d: d.asof, c: x.c, n: x.n, kind: "신호", tone: "good", t: `VCP A등급 · 수축 ${x.depths?.join("→")}%`, href: `#screen?k=VCP&m=${mk}` });
  return out;
}
/** 홈 맨 위: 시간대별 핵심 (머니터링식 '루틴') */
async function routineCard() {
  const [m, um, rg, urg, sec, fl, su, uss, vcp, ev, br, meta, st] = await Promise.all(["market.json", "us_market.json", "regime.json", "us_regime.json", "sector.json", "flows.json",
    "setups.json", "us_setups.json", "vcp.json", "events.json", "briefs.json", "meta.json", "stocks.json"].map((f) => get(f)));
  const hm = kstNow().getUTCHours() * 100 + kstNow().getUTCMinutes();
  const auto = hm < 1200 ? "아침" : hm < 1750 ? "마감" : "저녁";
  const tab = ["아침", "마감", "저녁"].includes(UI.get("rt.t")) && UI.get("rt.day") === kstDate() ? UI.get("rt.t") : auto;
  const k = h("section", { class: "card routine rail-brief" });
  const my = myCodes();
  const by = Object.fromEntries((st?.rows || []).map((r) => [r.c, r]));
  const sigs = await mySignals();
  const li = (label, body, href) => h("li", {}, h("span", { class: "rt-k" }, label), h("div", { class: "rt-v" }, href ? h("a", { href }, body) : body));
  const names = (rows, n = 3) => rows.slice(0, n).map((x, i) => [i ? ", " : "", h("a", { href: `#stock?c=${x.c}` }, x.n)]);
  const brief = (mode) => (br?.briefs || []).find((b) => b.mode === mode);
  const briefBox = (b) => {
    if (!b) return null;
    const L = briefLines(b.text);
    let p = [...briefSection(L, ["흐름", "핵심"]), ...briefSection(L, ["마감", "간밤"])];
    if (!p.length) p = L.filter((x) => x.type !== "note");
    return h("div", { class: "rt-brief" },
      h("div", { class: "brief-top" }, h("span", { class: "pill" }, b.label), h("b", { class: "num" }, briefDay(b)), h("span", { class: "lbl" }, (b.sent_at || "").slice(11, 16))),
      briefView(p.slice(0, 10), "sm"),
      h("div", { style: { display: "flex", gap: "12px", marginTop: "8px", fontSize: "13px", fontWeight: 600 } },
        h("a", { href: `#brief?id=${b.id}` }, "전체 보기 →"), h("a", { href: tgLink(), target: "_blank", rel: "noopener", style: { color: "var(--text-2)" } }, "텔레그램 ↗")));
  };
  const ix = (name, s) => { const c = chg(s); return h("span", { class: "rt-ix" }, name, " ", h("b", { class: `num ${sgn(c)}` }, pct(c))); };
  const body = h("div");
  const T = {
    "아침": () => {
      const b = brief("am");
      const today = kstDate(), tmr = kstDate(1);
      const earn = (ev?.us || []).filter((e) => e.d === today || e.d === tmr);
      const myEarn = earn.filter((e) => my.has(e.c));
      const newDis = (ev?.kr || []).filter((e) => my.has(e.c) && e.d >= kstDate(-1));
      return [briefBox(b), h("ul", { class: "rt-list" },
        li("간밤 미국", [ix("S&P 500", um?.index?.["S&P 500"]), ix("나스닥", um?.index?.["나스닥"]), urg && isNum(urg.score) ? h("span", { class: "lbl" }, ` · 미국 체력 ${fmt(urg.score)}점 ${GUIDE(urg.score)[1]}`) : null]),
        li("실적 발표", earn.length ? [`오늘·내일 미국 ${earn.length}건`, myEarn.length ? h("b", {}, ` · 내 종목 ${myEarn.map((e) => e.c).join(", ")}`) : ""] : "오늘·내일 예정 없음", "#us?t=실적 일정"),
        li("내 종목 공시", newDis.length ? newDis.slice(0, 3).map((e, i) => [i ? " · " : "", h("a", { href: DART_URL(e.no), target: "_blank", rel: "noopener" }, `${e.n} ${e.t}`)]) : "어제 이후 새 공시 없음"),
        li("오늘 볼 것", rg && isNum(rg.score) ? `국내 체력 ${fmt(rg.score)}점(${GUIDE(rg.score)[1]}) · ${GUIDE(rg.score)[2]}` : "–"))];
    },
    "마감": () => {
      const ft = fl?.total, fi = ft?.d?.length ? ft.d.length - 1 : -1;
      const secs = [...(sec?.rows || [])].filter((r) => isNum(r["1일"])).sort((a, b) => b["1일"] - a["1일"]);
      const ant = (su?.anticip || []).filter((x) => x.tier === "확인" && !x.heat?.length);
      const brk = (su?.early || []).filter((x) => x.brk);
      const va = (vcp?.rows || []).filter((x) => x.grade === "A");
      const kosp = m?.index?.KOSPI;
      return [h("ul", { class: "rt-list" },
        li("지수", [ix("코스피", kosp), ix("코스닥", m?.index?.KOSDAQ), isNum(kosp?.a?.at(-1)) ? h("span", { class: "lbl" }, ` · 코스피 거래대금 ${fmt(kosp.a.at(-1) / 1e12, 1)}조`) : null]),
        rg && isNum(rg.score) ? li("시장 체력", [h("b", {}, `${fmt(rg.score)}점 ${GUIDE(rg.score)[1]}`), isNum(rg.score_1w) ? h("span", { class: "lbl" }, ` · 1주 전보다 ${rg.score - rg.score_1w > 0 ? "+" : ""}${fmt(rg.score - rg.score_1w)}`) : null, rg.exposure?.label ? h("span", { class: "lbl" }, ` · 권장 비중 ${rg.exposure.label}`) : null]) : null,
        secs.length ? li("업종", [h("span", {}, "강세 "), secs.slice(0, 2).map((r, i) => [i ? ", " : "", r.name, " ", h("span", { class: `num ${sgn(r["1일"])}` }, pct(r["1일"]))]), h("span", {}, " · 약세 "), secs.at(-1).name, " ", h("span", { class: `num ${sgn(secs.at(-1)["1일"])}` }, pct(secs.at(-1)["1일"]))], "#kr?t=섹터") : null,
        fi >= 0 ? li("수급", [`외국인 `, h("b", { class: `num ${sgn(ft.f[fi])}` }, `${ft.f[fi] > 0 ? "+" : ""}${fmt(ft.f[fi])}억`), " · 기관 ", h("b", { class: `num ${sgn(ft.i[fi])}` }, `${ft.i[fi] > 0 ? "+" : ""}${fmt(ft.i[fi])}억`)], "#kr?t=수급") : null,
        li("진입 자리", [h("a", { href: "#screen?k=예상 진입&m=국내" }, `예상 진입 확인 ${ant.length}`), ant.length ? [" (", names(ant), ")"] : "",
          " · ", h("a", { href: "#screen?k=초기 전환&m=국내" }, `초기 전환 돌파 ${brk.length}`), " · ", h("a", { href: "#screen?k=VCP&m=국내" }, `VCP A ${va.length}`)]),
        li("내 종목", sigs.length ? sigs.slice(0, 3).map((x, i) => [i ? " · " : "", h("a", { href: `#stock?c=${x.c}` }, x.n), ` ${x.t.split(" · ")[0]}`]) : "오늘 새 신호 없음"))];
    },
    "저녁": () => {
      const b = brief("pm");
      const tmr = (ev?.us || []).filter((e) => e.d === kstDate() || e.d === kstDate(1));
      const open = LS.get("dk.journal", []).filter((t) => t.status === "open");
      return [briefBox(b) || h("p", { class: "hint" }, "저녁 시황은 17:50쯤 올라와요."), h("ul", { class: "rt-list" },
        li("오늘 밤 미국", tmr.length ? `실적 발표 ${tmr.length}건 (${tmr.slice(0, 4).map((e) => e.c).join(", ")}${tmr.length > 4 ? " 등" : ""})` : "주요 실적 발표 없음", "#us?t=실적 일정"),
        li("복기", open.length ? [`보유 ${open.length}종목 매도 가이드 확인하기`] : "보유 종목 없음 · 오늘 매매가 있었다면 일지에 기록하기", "#journal"),
        li("내일 준비", [`예상 진입 후보 ${(su?.anticip || []).filter((x) => x.tier === "확인").length}개 차트 확인 → 관심 종목에 넣기`], "#screen?k=예상 진입&m=국내"))];
    },
  };
  const NEXT = { "아침": "08:20 장전 수집 · 07:50 아침 시황", "마감": "16:45 마감 수집", "저녁": "17:50 저녁 시황" };
  const draw = (t) => {
    UI.set("rt.t", t); UI.set("rt.day", kstDate());
    body.replaceChildren(...T[t]().filter(Boolean));
    k.replaceChildren(
      h("div", { class: "rt-head" }, h("h2", {}, "오늘의 루틴"),
        h("div", { class: "tabs" }, ["아침", "마감", "저녁"].map((x) => h("button", { class: x === t ? "on" : null, onclick: () => draw(x) }, x)))),
      h("div", { class: "lbl rt-when" }, `${NEXT[t]}${meta?.generated ? ` · 마지막 수집 ${meta.generated.slice(5)}` : ""}`),
      body);
  };
  draw(tab);
  return k;
}
/** 오른쪽 레일: 내 종목 소식 (공시 · 실적 · 신호 · 과열을 시간순으로) */
async function myFeedSection() {
  const ev = await get("events.json");
  const my = myCodes();
  if (!my.size) return null;
  const since = kstDate(-7);
  const items = [
    ...(ev?.kr || []).filter((e) => my.has(e.c) && e.d >= since).map((e) => ({ d: e.d, c: e.c, n: e.n, kind: "공시", tone: "", t: `${e.fix ? "[정정] " : ""}${e.t}`, href: DART_URL(e.no), ext: true, ev: e })),
    ...(ev?.us || []).filter((e) => my.has(e.c)).map((e) => ({ d: e.d, c: e.c, n: e.c, kind: "실적", tone: "mid", t: `실적 발표 ${e.when || ""}${e.eps ? ` · EPS 예상 ${e.eps}` : ""}`, href: `#stock?c=${e.c}&t=기업 정보` })),
  ].sort((a, b) => (b.d || "").localeCompare(a.d || ""));
  if (!items.length) return h("section", { class: "card" }, h("h2", {}, "내 종목 소식"), h("p", { class: "hint" }, "최근 7일 동안 관심·보유 종목에 공시·실적 일정이 없었어요."));
  const shown = UI.get("feed.all", false) ? items : items.slice(0, 6);
  const today = kstDate();
  return h("section", { class: "card feed" }, h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline" } }, h("h2", {}, "내 종목 소식"), h("span", { class: "lbl" }, `${items.length}건`)),
    h("ul", { class: "feed-list" }, shown.map((x) => h("li", {},
      h("div", { class: "feed-m" }, h("b", {}, x.n), h("span", { class: `pill ${x.tone}` }, x.kind), h("span", { class: "lbl num" }, x.d === today ? "오늘" : x.d > today ? `${x.d.slice(5).replace("-", "/")} 예정` : x.d.slice(5).replace("-", "/"))),
      h("a", { class: "feed-t", href: x.href, target: x.ext ? "_blank" : null, rel: x.ext ? "noopener" : null }, x.t, x.ext ? " ↗" : "")))),
    items.length > 6 ? h("button", { class: "ghost", style: { marginTop: "6px", width: "100%" }, onclick: () => { UI.set("feed.all", !UI.get("feed.all", false)); route(); } }, UI.get("feed.all", false) ? "접기" : `${items.length - 6}건 더 보기`) : null);
}

/* ───────── 신호 탐지기 (오른쪽 레일) · 기술 신호 화면 ───────── */
const DET_LV = { risk: ["att", "위험", 0], warn: ["off", "주의", 1], entry: ["good", "진입", 2] };
const SIG_GUIDE = {
  bb_lower: ["200일선 위 종목이 전날 볼린저 밴드(20일, 2σ) 하단 밖에서 마감했다가 오늘 다시 안으로 들어온 날이에요.", "상승 추세 안의 일시적 과매도에서 사는 평균 회귀 매매예요. 미국은 20일선 회복 때 짧게 청산, 한국은 몇 주 이상 들고 갈 때 좋았어요."],
  bb_squeeze: ["200일선 위 종목의 볼린저 밴드 폭이 최근 5일 안에 6개월 최저로 좁아졌다가, 오늘 처음 상단 위로 마감한 날이에요.", "존 볼린저의 '스퀴즈 뒤 확장'이에요. 첫 돌파가 속임수인 경우가 많아, 다음 날 밴드 안으로 되돌아오면 정리해요."],
  macd_div: ["가격은 이전 저점보다 더 내려갔는데 MACD 히스토그램의 저점은 오히려 높아지고, 히스토그램이 다시 오르기 시작한 날이에요.", "파는 힘이 약해지고 있다는 엘더식 신호예요. 신저가 아래로 다시 내려가면 무효예요."],
  rsi2: ["200일선 위 종목의 2일 RSI가 10 아래로 처음 떨어진 날이에요.", "래리 코너스의 며칠짜리 반등 매매예요. 종가가 5일선 위로 올라오면 바로 청산해요."],
};
async function detectorItems() {
  const [{ by }, sk, su_, ssu, su, usu, vk, vu] = await Promise.all([allStocks(), get("signals.json"), get("us_signals.json"), get("us_setups.json"), get("setups.json"), get("us_setups.json"), get("vcp.json"), get("us_vcp.json")]);
  const watch = new Set(watchList()), open = LS.get("dk.journal", []).filter((t) => t.status === "open");
  const my = new Set([...watch, ...open.map((t) => t.c)]);
  const q = (c) => (LIVE?.items || []).find((x) => x.kind === "stock" && x.key === c && isNum(x.value) && x.value > 0);
  const liveOn = LIVE?.session === "open";
  const out = [];
  const add = (lv, c, t, sub, extra = {}) => out.push({ lv, c, n: by[c]?.n || extra.n || c, t, sub, href: `#stock?c=${c}`, ...extra });
  for (const t of open) {
    const r = by[t.c] || {}, lq = q(t.c), p = lq ? lq.value : r.p, live = !!(lq && liveOn);
    if (!isNum(p)) continue;
    const when = live ? "장중" : "종가";
    if (p <= t.stop) add("risk", t.c, "손절가 이탈", `${when} ${priceFmt(r, p)} ≤ 손절 ${priceFmt(r, t.stop)}`, { live, key: `stop:${t.c}` });
    else if (p <= t.stop * 1.03) add("warn", t.c, `손절가 ${fmt((p / t.stop - 1) * 100, 1)}% 앞`, `손절 ${priceFmt(r, t.stop)}`, { live });
    const kr = !isUS(r);
    const line = kr ? r.ch : r.m50, lname = kr ? "샹들리에 청산선" : "50일선";
    if (isNum(line) && p > t.stop) {
      if (p < line) add("risk", t.c, `${lname} 아래${live ? " (장중)" : ""}`, `${lname} ${priceFmt(r, line)}${live ? " · 종가로 확인" : " · 매도 가이드상 정리 차례"}`, { live, key: `exit:${t.c}` });
      else if (p < line * 1.02) add("warn", t.c, `${lname} ${fmt((p / line - 1) * 100, 1)}% 위`, `${lname} ${priceFmt(r, line)}`, { live });
    }
  }
  for (const [d, mk] of [[sk, "국내"], [su_, "미국"]]) for (const x of d?.rows || []) if (my.has(x.c)) {
    const bt = d.rules[x.k]?.bt;
    add("entry", x.c, d.rules[x.k]?.name || x.k, `${x.ago === 0 ? "오늘" : `${x.ago}일 전`} · 백테스트 승률 ${bt?.win ?? "–"}%`, { n: x.n, href: `#screen?k=기술 신호&m=${mk}` });
  }
  for (const [d, mk] of [[su, "국내"], [usu, "미국"]]) {
    for (const x of d?.anticip || []) if (my.has(x.c)) {
      const lq = q(x.c), p = lq ? lq.value : x.p, live = !!(lq && liveOn);
      if (p > x.pivot) add("entry", x.c, `20일 고점 돌파${live ? " (장중)" : ""}`, `예상 진입 후보 · 고점 ${priceFmt(x, x.pivot)}`, { live, key: `piv:${x.c}` });
      else if (x.tier === "확인") add("entry", x.c, "예상 진입 확인", `5일 범위 ${fmt(x.rng5, 1)}% · 손절 ${priceFmt(x, x.stop)}`, { href: `#screen?k=예상 진입&m=${mk}` });
      else if (p >= x.pivot * 0.97) add("warn", x.c, `20일 고점 ${fmt((x.pivot / p - 1) * 100, 1)}% 앞`, "예상 진입 관찰 종목");
      if (x.heat?.length && open.some((t) => t.c === x.c)) add("warn", x.c, "과열 경고", x.heat.join(" · "));
    }
    for (const x of d?.pullback || []) if (my.has(x.c)) add("entry", x.c, "눌림 반전", `${x.ago === 0 ? "오늘" : `${x.ago}일 전`} · 손절 ${priceFmt(x, x.stop)}`, { href: `#screen?k=눌림 반전&m=${mk}` });
    for (const x of d?.early || []) if (my.has(x.c) && x.brk) add("entry", x.c, "초기 전환 돌파", "오늘 20일 고점을 거래 늘며 돌파");
  }
  for (const [d, mk] of [[vk, "국내"], [vu, "미국"]]) for (const x of d?.rows || []) if (my.has(x.c) && x.grade === "A") {
    const lq = q(x.c), p = lq ? lq.value : x.p;
    if (isNum(x.pivot) && p > x.pivot) add("entry", x.c, `VCP 피벗 돌파${lq && liveOn ? " (장중)" : ""}`, `피벗 ${priceFmt(x, x.pivot)}`, { live: !!(lq && liveOn), key: `vcp:${x.c}` });
    else add("entry", x.c, "VCP A등급", `피벗 ${isNum(x.pivot) ? priceFmt(x, x.pivot) : "–"}까지 ${isNum(x.pivot) ? fmt((x.pivot / p - 1) * 100, 1) : "–"}%`, { href: `#screen?k=VCP&m=${mk}` });
  }
  const seen = new Set();
  return out.filter((x) => { const k = `${x.c}|${x.t}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => DET_LV[a.lv][2] - DET_LV[b.lv][2] || (b.live ? 1 : 0) - (a.live ? 1 : 0));
}
let DET_EL = null;
async function signalDetector() {
  const items = await detectorItems();
  const open = LS.get("dk.journal", []).filter((t) => t.status === "open").length, nw = watchList().length;
  const liveOn = LIVE?.session === "open";
  const all = UI.get("det.all", false), shown = all ? items : items.slice(0, 6);
  const k = h("section", { class: "card detector", id: "detector" },
    h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, h("h2", {}, "신호 탐지기"),
      h("span", { class: `det-st${liveOn ? " on" : ""}` }, h("i"), liveOn ? "실시간 감시 중" : "종가 기준")),
    h("div", { class: "lbl", style: { fontSize: "12px", margin: "2px 0 6px" } }, `관심 ${nw} · 보유 ${open}${liveOn ? " · 국내 15초마다 확인" : ""}`),
    items.length ? h("ul", { class: "det-list" }, shown.map((x) => h("li", { class: `det-${x.lv}` },
      h("a", { href: x.href }, h("span", { class: "det-dot" }), h("div", { class: "det-b" },
        h("div", { class: "det-h" }, h("b", {}, x.n), h("span", { class: `pill ${DET_LV[x.lv][0]}` }, x.t)),
        h("div", { class: "lbl det-s" }, x.sub))))))
      : h("p", { class: "hint" }, "지금 켜진 신호가 없어요. 관심 종목을 늘리거나 일지에 보유 종목을 넣으면 더 많이 잡혀요."),
    items.length > 6 ? h("button", { class: "ghost", style: { width: "100%", marginTop: "4px" }, onclick: () => { UI.set("det.all", !all); refreshDetector(); } }, all ? "접기" : `${items.length - 6}건 더 보기`) : null,
    h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "8px", fontSize: "13px", fontWeight: 600 } },
      h("a", { href: "#screen?k=기술 신호" }, "오늘 시장 전체 신호 →"), h("a", { href: "#journal", style: { color: "var(--text-2)" } }, "매매 일지")));
  DET_EL = k;
  notifyLive(items);
  return k;
}
async function refreshDetector() {
  if (!DET_EL?.isConnected) return;
  const el = await signalDetector();
  document.getElementById("detector")?.replaceWith(el);
}
/** 장중 새로 켜진 위험·돌파 신호는 화면 구석에 알림 (같은 날 같은 신호는 한 번만) */
function notifyLive(items) {
  const day = kstDate(), seen = new Set(JSON.parse(sessionStorage.getItem(`det.seen.${day}`) || "[]"));
  const fresh = items.filter((x) => x.live && x.key && !seen.has(x.key));
  if (!fresh.length) return;
  fresh.forEach((x) => seen.add(x.key));
  sessionStorage.setItem(`det.seen.${day}`, JSON.stringify([...seen]));
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts", role: "status", "aria-live": "polite" }); document.body.append(box); }
  for (const x of fresh.slice(0, 3)) {
    const t = h("a", { class: `toast det-${x.lv}`, href: x.href, onclick: () => t.remove() }, h("b", {}, `${x.n} · ${x.t}`), h("span", {}, x.sub));
    box.append(t);
    setTimeout(() => t.remove(), 12000);
  }
}
function techSignalBody(v, d, us_) {
  if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없어요. 다음 장 마감 수집 후 채워져요."));
  const keys = Object.keys(d.rules);
  const cur = keys.includes(UI.get("sc.tk")) ? UI.get("sc.tk") : "전체";
  const rows = d.rows.filter((x) => cur === "전체" || x.k === cur);
  v.append(
    guideBox(`이렇게 써요 · 기술 신호 (${us_ ? "미국" : "국내"})`, keys.map((k) => {
      const r = d.rules[k], bt = r.bt;
      return [`${r.name} (${r.style}):`, `${SIG_GUIDE[k][0]} ${SIG_GUIDE[k][1]} 백테스트: ${bt.hold} 평균 ${bt.avg > 0 ? "+" : ""}${bt.avg}% · 승률 ${bt.win}% (같은 조건 무작위 날 ${bt.base > 0 ? "+" : ""}${bt.base}% · ${bt.base_win}%, ${fmt(bt.n)}건).`];
    }).concat([[`청산선:`, `${d.exit.desc}. ${us_ ? "미국은 50일선 추적이 청산 규칙 중 가장 좋았어요." : "한국은 샹들리에 청산이 20일선·50일선 추적보다 나았어요."} 보유 종목이 이 선 아래로 가면 신호 탐지기에 '위험'으로 떠요.`]]),
    `2021~26년 ${us_ ? "S&P 500·나스닥 100" : "국내 거래대금 10억 이상 보통주"}로 여덟 가지 신호를 시험해, 같은 조건의 무작위 날보다 나았던 것만 남겼어요. 볼린저 하단 복귀처럼 시장마다 통한 보유 기간이 달라요. 제외: TTM 스퀴즈, 앵커드 VWAP, 터틀 55일 돌파${us_ ? ", 볼린저 스퀴즈" : ", RSI(2), MACD 다이버전스"}.`),
    h("div", { class: "filters", style: { margin: "4px 0 10px" } }, seg(["전체", ...keys], cur, (x) => { UI.set("sc.tk", x); route(); }, (x) => (x === "전체" ? x : d.rules[x].name))),
    rows.length ? table(rows, [nameCol, { k: "k", t: "신호", l: true, f: (x) => h("span", { class: "pill good" }, d.rules[x.k]?.name) },
      { k: "ago", t: "날짜", l: true, f: (x) => (x.ago === 0 ? h("b", {}, "오늘") : `${x.ago}일 전`) }, { k: "s", t: "업종", l: true },
      { k: "p", t: "현재가", f: (x) => priceFmt(x) }, pctCol("r1d", "오늘"), { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) },
      { k: "band", t: "참고", f: (x) => (x.k === "rsi2" ? `RSI(2) ${fmt(x.rsi2, 1)}` : isNum(x.band) ? h("span", {}, x.k === "bb_squeeze" ? "상단 " : "하단 ", priceFmt(x, x.band)) : "–") },
      { k: "cap", t: "시총", f: (x) => capFmt(x) }], { sortKey: null })
      : h("div", { class: "empty" }, `최근 ${d.days}거래일 동안 이 신호가 나온 종목이 없어요.`),
    h("p", { class: "hint" }, `최근 ${d.days}거래일 신호 ${fmt(rows.length)}건 · 기준일 ${d.asof} · 관심·보유 종목에 신호가 뜨면 오른쪽 '신호 탐지기'에 나타나요`));
}

/** 국내·미국 공통 탭: 개요 · 섹터 · 종목 */
const MKT_TABS = ["개요", "섹터", "종목"];
const mktTabs = (base, tab) => seg(base === "kr" ? [...MKT_TABS, "수급", "공시"] : [...MKT_TABS, "실적 일정"], tab, (t) => { location.hash = `#${base}?t=${t}`; });

async function renderKR(v, params) {
  const tab = params.get("t") || UI.get("kr.t", "개요");
  UI.set("kr.t", tab);
  const [m, sec, rg, strat, um] = await Promise.all([get("market.json"), get("sector.json"), get("regime.json"), get("strategy.json"), get("us_market.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  if (tab === "수급") return renderFlows(v, params);
  if (tab === "공시") return renderDisclosures(v, params);
  if (tab === "섹터") {
    v.append(pageHead("국내 업종", `WICS 대분류 · 기준일 ${m.asof}`, mktTabs("kr", tab)));
    if (sec?.rotation?.rows?.length) v.append(h("div", { class: "grid", style: { marginBottom: "16px" } }, rotationCard(sec.rotation, "kr")));
    return renderSector(v, sec, params.get("s"));
  }
  if (tab === "종목") {
    const st = await get("stocks.json");
    v.append(pageHead("국내 종목", `KOSPI · KOSDAQ 전 종목 · 기준일 ${m.asof}`, mktTabs("kr", tab)));
    return rsBody(v, st, false, params, "cap");
  }
  v.append(pageHead("국내 시장", `KOSPI · KOSDAQ · 기준일 ${m.asof}`, mktTabs("kr", tab)));
  const main = h("div", { class: "stack" });
  v.append(h("div", { class: "home-grid" }, main, await rail()));
  await heroCard(main, rg, strat, true, false);
  tiles(main, [{ name: "코스피", s: m.index.KOSPI, live: "KOSPI" }, { name: "코스닥", s: m.index.KOSDAQ, live: "KOSDAQ" },
    { name: "S&P 500", s: um?.index?.["S&P 500"], href: "#us" }, { name: "나스닥", s: um?.index?.["나스닥"], href: "#us" }]);
  indexPanel(main, m.index, { key: "kr", src: `KRX · 기준일 ${m.asof} · 거래대금 억원`, scale: 1e8, unit: "억" });
  const g = h("div", { class: "grid", style: { gridTemplateColumns: "minmax(0,1fr) minmax(0,1.4fr)" } });
  if (rg && isNum(rg.score)) g.append(healthCard(rg, "KRX 보통주"));
  const krRows = (await get("stocks.json"))?.rows || [];
  if (sec?.rows?.length) g.append(marketMapCard("kr", "업종 지도", sec.rows.map((r) => ({ name: r.name, v: r["1일"], w: r.cap })), "크기 = 시가총액 · 색 = 오늘 등락",
    krRows, () => { location.hash = "#kr?t=섹터"; }));
  g.classList.add("g2x"); main.append(g);
  main.append(rankCard({ "많이 오른": m.movers.gainers, "많이 내린": m.movers.losers, "RS 급상승": m.movers.rs_up, "52주 신고가": newHighs(krRows, 1000) }, "kr.mv", "시총 1,000억 이상"));
}

async function renderUS(v, params) {
  const tab = params.get("t") || UI.get("us.t", "개요");
  UI.set("us.t", tab);
  const [m, st, rg, strat] = await Promise.all([get("us_market.json"), get("us_stocks.json"), get("us_regime.json"), get("us_strategy.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "미국 데이터가 아직 없습니다."));
  const periods = m.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];
  if (tab === "섹터") {
    v.append(pageHead("미국 섹터", `SPDR 섹터 ETF · SMH · IGV · 기준일 ${m.asof}`, mktTabs("us", tab)));
    const p = UI.get("us.sp", "1개월");
    const k = card("섹터 ETF 수익률", p);
    const el = h("div", { class: "chart", style: { height: `${Math.max(280, (m.sectors || []).length * 28)}px` } });
    k.body.append(h("div", { style: { marginBottom: "12px" } }, seg(periods, p, (x) => { UI.set("us.sp", x); route(); })), el);
    requestAnimationFrame(() => barChart(el, (m.sectors || []).filter((x) => isNum(x[p])).map((x) => ({ name: `${x.name} ${x.t}`, v: x[p] }))));
    const t = card("섹터 ETF 표");
    t.body.append(table(m.sectors || [], [{ k: "name", t: "섹터", l: true }, { k: "t", t: "ETF", l: true }, ...periods.map((x) => pctCol(x, x))], { sortKey: p }));
    if (m.rotation?.rows?.length) v.append(h("div", { class: "grid", style: { marginBottom: "16px" } }, rotationCard(m.rotation, "us")));
    const rs = await get("us_rotation_stocks.json");
    const names = Object.keys(rs?.sectors || {});
    if (names.length) {
      const cur = names.includes(UI.get("us.rrgs")) ? UI.get("us.rrgs") : names[0];
      const slot = h("div", { class: "grid", style: { marginBottom: "16px" } });
      v.append(h("div", { class: "filters", style: { margin: "4px 0 10px" } }, h("span", { class: "lbl", style: { marginRight: "8px" } }, "종목 순환 지도 업종"),
        seg(names, cur, (x) => { UI.set("us.rrgs", x); route(); })), slot);
      memberRotationCard("us", cur).then((el) => slot.replaceChildren(el || ""));
    }
    return v.append(h("div", { class: "grid g2" }, k.el, t.el));
  }
  if (tab === "실적 일정") return renderEarnings(v, m);
  if (tab === "종목") {
    v.append(pageHead("미국 종목", `S&P 500 + 나스닥 100 · 기준일 ${m.asof}`, mktTabs("us", tab)));
    return rsBody(v, st, true, params, "cap");
  }
  v.append(pageHead("미국 시장", `S&P 500 + 나스닥 100 · 기준일 ${m.asof}`, mktTabs("us", tab)));
  const main = h("div", { class: "stack" });
  v.append(h("div", { class: "home-grid" }, main, await rail()));
  await heroCard(main, rg, strat, null, false);
  tiles(main, ["S&P 500", "나스닥", "다우", "러셀 2000"].map((k) => ({ name: k, s: m.index[k] })));
  indexPanel(main, m.index, { key: "us", src: `Yahoo Finance · 기준일 ${m.asof} · 거래량 백만주`, scale: 1e6, unit: "백만주", volLabel: "거래량" });
  const g = h("div", { class: "grid g2x", style: { gridTemplateColumns: "minmax(0,1fr) minmax(0,1.4fr)" } });
  if (rg && isNum(rg.score)) g.append(healthCard(rg, "S&P 500 · 나스닥 100"));
  // 섹터 지도: 섹터별 종목 시총 합으로 크기
  const rows = st?.rows || [];
  const secCap = {}; for (const r of rows) secCap[r.s] = (secCap[r.s] || 0) + (r.cap || 0);
  const secMove = {}; for (const r of rows) if (isNum(r.r1d) && r.cap) { const x = (secMove[r.s] ||= [0, 0]); x[0] += r.r1d * r.cap; x[1] += r.cap; }
  g.append(marketMapCard("us", "섹터 지도", Object.entries(secMove).map(([k, [a, b]]) => ({ name: k, v: a / b, w: secCap[k] })), "크기 = 시가총액 · 색 = 오늘 등락 (시총가중)", rows));
  main.append(g);
  const byR = (f, desc = true) => [...rows].filter((r) => isNum(r[f])).sort((a, b) => (desc ? b[f] - a[f] : a[f] - b[f]));
  main.append(rankCard({ "많이 오른": byR("r1d"), "많이 내린": byR("r1d", false), "RS 상위": byR("rs"), "52주 신고가": newHighs(rows, 0) }, "us.mv", "S&P 500 + 나스닥 100"));
}
/* ───────── 섹터 (국내 탭) ───────── */
function renderSector(v, sec, want = null) {
  if (!sec) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const periods = sec.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];
  const p = UI.get("sec.p", "1개월");
  const g = h("div", { class: "grid g2" });
  const k = card("섹터 수익률", "WICS 대분류 · 시총가중");
  const el = h("div", { class: "chart", style: { height: `${Math.max(280, sec.rows.length * 30)}px` } });
  k.body.append(h("div", { style: { marginBottom: "12px" } }, seg(periods, p, (x) => { UI.set("sec.p", x); route(); })), el);
  g.append(k.el);
  requestAnimationFrame(() => barChart(el, sec.rows.filter((r) => isNum(r[p])).map((r) => ({ name: r.name, v: r[p] }))));
  const members = card("구성 종목", " ");
  g.append(members.el);
  const rotSlot = h("div", { class: "grid", style: { marginTop: "16px" } });
  const pick = async (name) => {
    memberRotationCard("kr", name).then((el) => rotSlot.replaceChildren(el || ""));
    const st = await get("stocks.json");
    members.el.querySelector(".sub").textContent = name;
    members.body.replaceChildren(table((st?.rows || []).filter((r) => r.s === name), [nameCol, { k: "cap", t: "시총", f: (r) => eok(r.cap) },
      pctCol("r1d", "1일"), pctCol("r1m", "1개월", 15), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }], { sortKey: "cap", limit: 50 }),
      h("a", { href: `#kr?t=종목&sec=${encodeURIComponent(name)}`, style: { display: "inline-block", marginTop: "10px", fontSize: "13px", fontWeight: 600 } }, `${name} 전체 종목 보기 →`));
  };
  const caps = { "1일": 3, "1주": 6, "1개월": 10, "3개월": 20, "6개월": 30, "1년": 50 };
  const t = card("섹터 표", "행을 누르면 구성 종목");
  t.body.append(table(sec.rows, [{ k: "name", t: "섹터", l: true }, { k: "n", t: "종목수" }, { k: "cap", t: "시총", f: (r) => eok(r.cap) },
    ...periods.map((x) => pctCol(x, x, caps[x] || 10)), { k: "up_ratio", t: "1일 상승비율", f: (r) => `${fmt(r.up_ratio)}%` }],
  { sortKey: p, onRow: (r) => pick(r.name) }));
  v.append(g, h("div", { class: "grid" }, t.el), rotSlot);
  if (want && sec.rows.some((r) => r.name === want)) pick(want);
  else if (sec.rows[0]) pick([...sec.rows].sort((a, b) => (b[p] ?? -1e9) - (a[p] ?? -1e9))[0].name);
}

/* ───────── 회사 소개 · 공시 자료 ───────── */
const SEC_FORM_KO = { "10-K": "연간 보고서", "10-K/A": "연간 보고서 정정", "10-Q": "분기 보고서", "10-Q/A": "분기 보고서 정정", "8-K": "주요 사건 보고",
  "20-F": "연간 보고서(외국 기업)", "6-K": "수시 보고(외국 기업)", "DEF 14A": "주총 안건·임원 보수", "S-1": "상장·증권 발행 신고" };
function profileCard(r, p) {
  const us_ = isUS(r);
  const k = card("회사 소개", us_ ? "Yahoo Finance · SEC EDGAR" : "기업개요 · OpenDART");
  const kv = (l, v) => (v ? h("div", { class: "pf-kv" }, h("span", { class: "lbl" }, l), h("span", {}, v)) : null);
  const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text, " ↗");
  if (!us_) {
    if (p?.sum?.length) k.body.append(h("ul", { class: "pf-sum" }, p.sum.map((x) => h("li", {}, x))));
    else k.body.append(h("p", { class: "lbl" }, "기업개요를 아직 받지 못했어요. 하루 400종목씩 채워져요."));
    k.body.append(h("div", { class: "pf-grid" },
      kv("업종", r.s), kv("시장", r.m), kv("설립", p?.est), kv("대표", p?.ceo), kv("본사", p?.addr),
      p?.web ? h("div", { class: "pf-kv" }, h("span", { class: "lbl" }, "홈페이지"), link(p.web, p.web.replace(/^https?:\/\//, "").replace(/\/$/, ""))) : null));
    const docs = h("div", { class: "pf-docs" }, h("b", {}, "자료"),
      ...(p?.reports || []).map((x) => h("div", { class: "pf-doc" }, h("span", { class: "num lbl" }, x.d), link(DART_URL(x.no), x.t))),
      h("div", { class: "pf-links" },
        p?.corp ? link(`https://dart.fss.or.kr/navi/searchNavi.do?naviCrpCik=${p.corp}`, "DART 전체 공시") : null,
        link(`https://finance.naver.com/item/coinfo.naver?code=${r.c}`, "네이버 기업정보"),
        link(`https://comp.fnguide.com/SVO2/ASP/SVD_Main.asp?pGB=1&gicode=A${r.c}`, "FnGuide"),
        link(`https://finance.naver.com/research/company_list.naver?searchType=itemCode&itemCode=${r.c}`, "증권사 리포트")));
    k.body.append(docs);
    return k.el;
  }
  // 미국: 번역본에서 핵심 줄을 뽑아 한국 종목처럼 요약으로 먼저 보여주고, 전체 설명은 펼쳐 보기
  if (p?.desc) {
    const ko = p.desc_ko;
    const sum = p.sum?.length ? p.sum : usSum(ko);
    const txt = h("p", { class: "pf-desc", hidden: !!sum.length || null }, ko || p.desc);
    const orig = h("p", { class: "pf-desc pf-orig", hidden: true }, p.desc);
    const more = h("button", { class: "ghost", onclick: () => { txt.hidden = !txt.hidden; more.textContent = txt.hidden ? "전체 설명" : "전체 설명 닫기"; } }, sum.length ? "전체 설명" : "접기");
    const src = ko ? h("button", { class: "ghost", onclick: () => { orig.hidden = !orig.hidden; src.textContent = orig.hidden ? "영문 원문" : "원문 닫기"; } }, "영문 원문") : null;
    if (sum.length) k.body.append(h("ul", { class: "pf-sum" }, sum.map((x) => h("li", {}, x))));
    k.body.append(txt, h("div", { class: "pf-links", style: { marginTop: "4px", alignItems: "center" } }, sum.length ? more : null, src,
      h("span", { class: "lbl" }, ko ? "자동 번역 · 요약은 번역문에서 핵심 문장을 골라 만들었어요" : "번역은 다음 수집 때 채워져요")), orig);
  } else k.body.append(h("p", { class: "lbl" }, "사업 설명을 아직 받지 못했어요. 하루 120종목씩 채워져요."));
  k.body.append(h("div", { class: "pf-grid" },
    kv("업종", p?.ind || r.s), kv("직원 수", isNum(p?.emp) ? `${fmt(p.emp)}명` : null), kv("본사", p?.hq),
    p?.web ? h("div", { class: "pf-kv" }, h("span", { class: "lbl" }, "웹사이트"), link(p.web, p.web.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))) : null));
  const edgar = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${p?.cik || r.c}&type=&dateb=&owner=include&count=40`;
  const fl = p?.filings || [];
  k.body.append(h("div", { class: "pf-docs" }, h("b", {}, "SEC 공시"),
    fl.length ? h("div", { class: "pf-filings" }, fl.map((x) => h("a", { class: "pf-filing", href: x.u, target: "_blank", rel: "noopener" },
      h("span", { class: "pill" }, x.f), h("span", {}, SEC_FORM_KO[x.f] || x.x || ""), h("span", { class: "num lbl" }, x.d))))
      : h("p", { class: "lbl" }, "공시 목록을 아직 받지 못했어요."),
    h("div", { class: "pf-links" }, link(edgar, "EDGAR 전체 공시"), link(`https://finance.yahoo.com/quote/${r.c}/profile`, "Yahoo 회사 정보")),
    h("p", { class: "hint" }, "10-K 읽는 순서: Item 1 사업 → Item 1A 위험 요인 → Item 7 경영진 분석(MD&A) → Item 8 재무제표. 8-K는 실적 발표·인수·임원 변경 같은 큰 일이 생길 때 나와요.")));
  return k.el;
}

/* ───────── 공시 · 실적 일정 ───────── */
const DART_URL = (no) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${no}`;
const EV_GROUPS = { 전체: null, 실적: ["실적"], 자사주: ["자사주 매입", "자사주 소각", "자사주 처분"], "증자·CB": ["유상증자", "무상증자", "전환사채"],
  공급계약: ["공급계약"], 배당: ["배당", "밸류업"], 기타: ["최대주주 변경", "합병·분할", "지분 취득", "소송", "거래정지"] };
const toneCls = (t) => (t === "+" ? "att" : t === "-" ? "def" : "");
const evPill = (e) => h("span", { class: `pill ${toneCls(e.tone)}`, title: e.tone === "+" ? "보통 호재로 받아들여지는 공시" : e.tone === "-" ? "보통 악재로 받아들여지는 공시" : "" }, e.cat);
const myCodes = () => new Set([...watchList(), ...LS.get("dk.journal", []).filter((t) => t.status === "open").map((t) => t.c)]);

async function renderDisclosures(v, params) {
  const ev = await get("events.json");
  v.append(pageHead("국내 공시", ev ? `실적·자사주·증자·공급계약·배당 등 주요 공시 · 최근 45일 · ${ev.asof} 갱신` : "주요 공시", mktTabs("kr", "공시")));
  if (!ev?.kr?.length) return v.append(h("div", { class: "card empty" }, "공시 데이터를 아직 모으는 중이에요. 다음 수집(08:20·16:45) 뒤에 보여요."));
  const { by } = await allStocks();
  const g = Object.keys(EV_GROUPS).includes(UI.get("ev.g")) ? UI.get("ev.g") : "전체";
  const mine = UI.get("ev.m", "전체");
  const set = (k, x) => { UI.set(k, x); route(); };
  const my = myCodes();
  let rows = ev.kr.filter((e) => !EV_GROUPS[g] || EV_GROUPS[g].includes(e.cat));
  if (mine === "내 종목") rows = rows.filter((e) => my.has(e.c));
  const k = card(`${g === "전체" ? "주요 공시" : g} ${fmt(rows.length)}건`, mine === "내 종목" ? "관심·보유 종목만" : "KOSPI·KOSDAQ 보통주");
  k.body.append(
    h("div", { class: "toolbar", style: { marginBottom: "10px", flexWrap: "wrap", gap: "8px" } },
      seg(Object.keys(EV_GROUPS), g, (x) => set("ev.g", x)), h("span", { class: "grow" }), seg(["전체", "내 종목"], mine, (x) => set("ev.m", x))),
    rows.length ? table(rows.map((e) => ({ ...e, r1d: by[e.c]?.r1d, rs: by[e.c]?.rs, cap: by[e.c]?.cap })), [
      { k: "d", t: "날짜", l: true, f: (e) => h("span", { class: "num" }, e.d.slice(5)) },
      { k: "n", t: "종목", l: true, f: (e) => h("a", { class: "nm-cell", href: `#stock?c=${e.c}&t=기업 정보` }, h("b", {}, e.n), h("span", {}, e.c)) },
      { k: "cat", t: "분류", l: true, f: evPill },
      { k: "t", t: "공시", l: true, f: (e) => h("a", { href: DART_URL(e.no), target: "_blank", rel: "noopener", class: "ev-title" }, e.fix ? "[정정] " : "", e.t, " ↗") },
      { k: "cap", t: "시총", f: (e) => eok(e.cap) }, pctCol("r1d", "오늘"), { k: "rs", t: "RS", f: (e) => rsBadge(e.rs) }], { sortKey: null, limit: 300 })
      : h("div", { class: "empty" }, mine === "내 종목" ? "관심·보유 종목의 공시가 없어요." : "해당 공시가 없어요."),
    h("p", { class: "hint" }, "빨간 분류는 보통 호재(자사주 매입·소각, 공급계약, 배당), 파란 분류는 보통 악재(유상증자, 전환사채, 자사주 처분)로 받아들여지는 공시예요. 실제 영향은 규모(시총 대비)와 내용에 따라 달라요. 공시명을 누르면 DART 원문이 열려요."));
  v.append(k.el);
}

async function renderEarnings(v, m) {
  const ev = await get("events.json");
  v.append(pageHead("미국 실적 일정", "S&P 500 + 나스닥 100 · 앞으로 3주 · 날짜는 미국 기준", mktTabs("us", "실적 일정")));
  if (!ev?.us?.length) return v.append(h("div", { class: "card empty" }, "실적 일정을 아직 받지 못했어요. 다음 수집 뒤에 보여요."));
  const { by } = await allStocks();
  const my = myCodes();
  const days = [...new Set(ev.us.map((e) => e.d))].sort();
  const wd = (d) => "일월화수목금토"[new Date(d + "T12:00:00").getDay()];
  const k = card("발표 예정", `${ev.us.length}건 · 내 종목은 ★`);
  k.body.append(h("div", { class: "earn-days" }, days.map((d) => {
    const list = ev.us.filter((e) => e.d === d).sort((a, b) => (my.has(b.c) - my.has(a.c)) || ((by[b.c]?.cap || 0) - (by[a.c]?.cap || 0)));
    return h("section", { class: "earn-day" }, h("h3", {}, `${d.slice(5).replace("-", "/")} (${wd(d)})`, h("span", { class: "lbl" }, ` ${list.length}개`)),
      list.map((e) => h("a", { class: `earn-row${my.has(e.c) ? " mine" : ""}`, href: `#stock?c=${e.c}&t=기업 정보` },
        h("b", {}, my.has(e.c) ? "★ " : "", e.c), h("span", { class: "nm" }, by[e.c]?.n || e.n),
        h("span", { class: "lbl" }, [e.when, e.eps ? `EPS 예상 ${e.eps}` : ""].filter(Boolean).join(" · ")))));
  })));
  v.append(k.el);
}

/** 오른쪽 레일: 내 종목 일정 (관심·보유) */
async function myEventsSection() {
  const ev = await get("events.json");
  const my = myCodes();
  if (!ev || !my.size) return null;
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const kr = (ev.kr || []).filter((e) => my.has(e.c) && e.d >= since).slice(0, 6);
  const us = (ev.us || []).filter((e) => my.has(e.c)).slice(0, 6);
  if (!kr.length && !us.length) return null;
  return h("section", { class: "card" }, h("h2", { style: { marginBottom: "6px" } }, "내 종목 일정"),
    us.map((e) => h("a", { class: "chk-row", href: `#stock?c=${e.c}&t=기업 정보` }, h("span", {}, `${e.c} 실적`), h("span", { class: "lbl num" }, `${e.d.slice(5).replace("-", "/")} ${e.when}`))),
    kr.map((e) => h("a", { class: "chk-row", href: DART_URL(e.no), target: "_blank", rel: "noopener" }, h("span", {}, e.n, " ", evPill(e)), h("span", { class: "lbl num" }, e.d.slice(5).replace("-", "/")))),
    h("a", { href: "#kr?t=공시", style: { fontSize: "13px" } }, "공시 전체 →"));
}

/** 종목 페이지 기업 정보 탭 맨 위: 최근 공시 / 다음 실적 발표 */
async function stockEventsCard(r) {
  const ev = await get("events.json");
  if (!ev) return null;
  if (isUS(r)) {
    const e = (ev.us || []).find((x) => x.c === r.c);
    if (!e) return null;
    const dd = Math.round((new Date(e.d) - new Date(new Date().toISOString().slice(0, 10))) / 864e5);
    return h("section", { class: "card ev-next" }, h("b", {}, "다음 실적 발표"),
      h("span", { class: "num" }, `${e.d} ${e.when}`), h("span", { class: "pill" }, dd <= 0 ? "오늘" : `${dd}일 남음`),
      e.eps ? h("span", { class: "lbl" }, `EPS 예상 ${e.eps}`) : null,
      h("span", { class: "lbl" }, "발표 직후 하루 변동이 커요. 비중이 크면 발표 전에 줄이는 것도 방법이에요."));
  }
  const list = (ev.kr || []).filter((x) => x.c === r.c).slice(0, 8);
  if (!list.length) return null;
  return h("section", { class: "card" }, h("div", { class: "card-h" }, h("b", {}, "최근 공시"), h("span", { class: "sub" }, "45일 · 주요 공시만")),
    h("ul", { class: "ev-list" }, list.map((e) => h("li", {}, h("span", { class: "num lbl" }, e.d.slice(5)), evPill(e),
      h("a", { href: DART_URL(e.no), target: "_blank", rel: "noopener" }, e.fix ? "[정정] " : "", e.t, " ↗")))));
}

/* ───────── 백테스트 놀이터 ───────── */
const BT_PRESETS = {
  "추세 + RS": { rs: 70, hi: -25, ma: true, m12: "", vo: "", sort: "rs", n: 20 },
  "모멘텀": { rs: 0, hi: -100, ma: false, m12: 0, vo: "", sort: "m12", n: 20 },
  "저변동성": { rs: 0, hi: -100, ma: false, m12: "", vo: "", sort: "lowvol", n: 30 },
  "신고가 근처": { rs: 80, hi: -10, ma: true, m12: "", vo: "", sort: "hi", n: 20 },
};
const BT_SORT = { rs: "RS 높은 순", m12: "12-1개월 모멘텀 순", r3: "3개월 수익률 순", hi: "52주 고점에 가까운 순", lowvol: "변동성 낮은 순" };

function btRun(bt, cfg, idx) {
  const C = Object.fromEntries(bt.cols.map((c, i) => [c, i]));
  const num = (x) => (x === "" || x === null || x === undefined ? null : +x);
  const rsMin = num(cfg.rs), hiMin = num(cfg.hi), m12Min = num(cfg.m12), voMax = num(cfg.vo), vaMin = num(cfg.va), n = Math.max(1, num(cfg.n) || 20), cost = (num(cfg.cost) || 0) / 100;
  const key = { rs: (r) => r[C.rs], m12: (r) => r[C.m12], r3: (r) => r[C.r3], hi: (r) => r[C.hi], lowvol: (r) => -(r[C.vo] ?? 1e9) }[cfg.sort] || ((r) => r[C.rs]);
  const pass = (r) => (rsMin == null || (r[C.rs] ?? -1) >= rsMin) && (hiMin == null || hiMin <= -100 || (r[C.hi] ?? -1e9) >= hiMin)
    && (!cfg.ma || (r[C.ma] ?? -1) >= 0) && (m12Min == null || (r[C.m12] ?? -1e9) >= m12Min)
    && (voMax == null || (r[C.vo] ?? 1e9) <= voMax) && (vaMin == null || (r[C.va] ?? 0) >= vaMin) && key(r) != null;
  const months = bt.months, out = [];
  let prev = new Set();
  // 지수 월간 수익률 (월말 날짜 사이)
  const ixAt = (d) => { if (!idx?.d) return null; let lo = 0, hi = idx.d.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (idx.d[m] <= d) { ans = m; lo = m + 1; } else hi = m - 1; } return ans >= 0 ? idx.v[ans] : null; };
  for (let k = 0; k < months.length; k++) {
    const rows = months[k].rows;
    const pick = rows.filter(pass).sort((a, b) => key(b) - key(a)).slice(0, n);
    const last = k === months.length - 1;
    const codes = new Set(pick.map((r) => r[C.i]));
    if (last) { out.push({ d: months[k].d, pick, last: true }); break; }
    const fr = (r) => (r[C.f] == null ? 0 : r[C.f] / 10);
    const turn = prev.size || codes.size ? [...codes].filter((c) => !prev.has(c)).length / Math.max(codes.size, 1) : 0;
    const port = pick.length ? pick.reduce((p, r) => p + fr(r), 0) / pick.length - turn * cost * 100 : 0;
    const uni = rows.reduce((p, r) => p + fr(r), 0) / rows.length;
    const a = ixAt(months[k].d), b = ixAt(months[k + 1].d);
    out.push({ d: months[k].d, d2: months[k + 1].d, port, uni, ix: a && b ? (b / a - 1) * 100 : null, n: pick.length, turn });
    prev = codes;
  }
  return out;
}

function btStats(rets) {
  const eq = [100]; rets.forEach((r) => eq.push(eq.at(-1) * (1 + r / 100)));
  let peak = 100, mdd = 0; eq.forEach((x) => { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); });
  const yrs = rets.length / 12, m = rets.reduce((p, c) => p + c, 0) / (rets.length || 1);
  const sd = Math.sqrt(rets.reduce((p, c) => p + (c - m) ** 2, 0) / Math.max(1, rets.length - 1));
  return { eq, total: eq.at(-1) - 100, cagr: yrs > 0 ? ((eq.at(-1) / 100) ** (1 / yrs) - 1) * 100 : null, mdd: mdd * 100, sharpe: sd ? (m / sd) * Math.sqrt(12) : null, pos: rets.filter((x) => x > 0).length / (rets.length || 1) * 100 };
}

async function backtestBody(v, us_) {
  const mk = us_ ? "us" : "kr";
  const [bt, mkt] = await Promise.all([get(`bt_${mk}.json`), get(us_ ? "us_market.json" : "market.json")]);
  if (!bt?.months?.length) return v.append(h("div", { class: "empty" }, "백테스트 데이터를 아직 만들지 못했어요. 다음 마감 수집(16:45) 뒤에 보여요."));
  const idxName = us_ ? "S&P 500" : "KOSPI";
  const idx = mkt?.index?.[idxName];
  const cfg = { ...BT_PRESETS["추세 + RS"], va: us_ ? "" : 10, cost: 0.3, ...LS.get(`dk.bt.${mk}`, {}) };
  const form = h("div", { class: "bt-form" });
  const result = h("div");
  const inp = (key, label, hint, attrs = {}) => h("label", { class: "ps-f" }, h("span", {}, label),
    h("input", { type: "number", value: cfg[key] ?? "", placeholder: "제한 없음", ...attrs, oninput: (e) => { cfg[key] = e.target.value; go(); } }), hint ? h("small", {}, hint) : null);
  const draw = () => form.replaceChildren(
    h("div", { class: "bt-presets" }, h("span", { class: "lbl" }, "빠른 설정"), Object.keys(BT_PRESETS).map((p) => h("button", { class: "btn", onclick: () => { Object.assign(cfg, BT_PRESETS[p]); draw(); go(); } }, p))),
    h("div", { class: "ps-grid bt-grid" },
      inp("rs", "RS 최소", "0~99, 높을수록 강한 종목", { min: 0, max: 99 }),
      inp("hi", "52주 고점 대비 최소 (%)", "예: −25 = 고점에서 25% 이내", { max: 0 }),
      inp("m12", "12-1개월 모멘텀 최소 (%)", "최근 1개월 뺀 1년 수익률"),
      inp("vo", "변동성 최대 (연율 %)", "예: 40"),
      inp("va", `20일 평균 거래대금 최소 (${us_ ? "백만$" : "억원"})`, us_ ? "" : "기본 10억"),
      h("label", { class: "ps-f" }, h("span", {}, "정렬 기준"), h("select", { onchange: (e) => { cfg.sort = e.target.value; go(); } },
        Object.entries(BT_SORT).map(([k, l]) => h("option", { value: k, selected: cfg.sort === k ? true : null }, l)))),
      inp("n", "보유 종목 수", "", { min: 1, max: 100 }),
      inp("cost", "매매 비용 (%, 왕복)", "세금·수수료·슬리피지", { step: 0.1, min: 0 }),
      h("label", { class: "ps-f bt-check" }, h("input", { type: "checkbox", checked: cfg.ma ? true : null, onchange: (e) => { cfg.ma = e.target.checked; go(); } }), h("span", {}, "200일선 위 종목만"))));
  const go = () => {
    LS.set(`dk.bt.${mk}`, cfg);
    const res = btRun(bt, cfg, idx);
    const hist = res.filter((x) => !x.last), now = res.find((x) => x.last);
    if (!hist.length) return result.replaceChildren(h("div", { class: "empty" }, "기간이 너무 짧아요."));
    const S = btStats(hist.map((x) => x.port)), U = btStats(hist.map((x) => x.uni)), I = hist.every((x) => isNum(x.ix)) ? btStats(hist.map((x) => x.ix)) : null;
    const el = h("div", { class: "chart", style: { height: "300px" } });
    const sg = (x) => `${x > 0 ? "+" : ""}${fmt(x, 1)}%`;
    const avgN = hist.reduce((p, x) => p + x.n, 0) / hist.length, avgT = hist.reduce((p, x) => p + x.turn, 0) / hist.length * 100;
    const years = {};
    hist.forEach((x) => { const y = x.d2.slice(0, 4); (years[y] ||= { p: [], u: [], i: [] }); years[y].p.push(x.port); years[y].u.push(x.uni); years[y].i.push(x.ix); });
    const comp = (a) => (a.some((x) => !isNum(x)) ? null : (a.reduce((p, r) => p * (1 + r / 100), 1) - 1) * 100);
    const C = Object.fromEntries(bt.cols.map((c, i) => [c, i]));
    result.replaceChildren(
      h("div", { class: "facts-row", style: { marginTop: "16px" } },
        fact("누적 수익", sg(S.total), `유니버스 평균 ${sg(U.total)}${I ? ` · ${idxName} ${sg(I.total)}` : ""}`, sgn(S.total)),
        fact("연 수익률", isNum(S.cagr) ? sg(S.cagr) : "–", `${hist.length}개월 · ${hist[0].d.slice(0, 7)} ~ ${hist.at(-1).d2.slice(0, 7)}`, sgn(S.cagr)),
        fact("최대 낙폭", `${fmt(S.mdd, 1)}%`, `유니버스 ${fmt(U.mdd, 1)}%`, "down"),
        fact("샤프 지수", isNum(S.sharpe) ? fmt(S.sharpe, 2) : "–", `유니버스 ${isNum(U.sharpe) ? fmt(U.sharpe, 2) : "–"}`),
        fact("월간 승률", `${fmt(S.pos, 0)}%`, `평균 ${fmt(avgN, 0)}종목 · 회전율 ${fmt(avgT, 0)}%`)),
      el,
      h("div", { class: "grid g2", style: { marginTop: "16px" } },
        h("div", {}, h("b", {}, "연도별"), table(Object.entries(years).map(([y, a]) => ({ y, p: comp(a.p), u: comp(a.u), i: comp(a.i), n: a.p.length })), [
          { k: "y", t: "연도", l: true, f: (r) => `${r.y}${r.n < 12 ? ` (${r.n}개월)` : ""}` },
          { k: "p", t: "전략", f: (r) => sg(r.p), cls: (r) => sgn(r.p) }, { k: "u", t: "유니버스", f: (r) => sg(r.u), cls: (r) => sgn(r.u) },
          { k: "i", t: idxName, f: (r) => (isNum(r.i) ? sg(r.i) : "–"), cls: (r) => sgn(r.i) }], { sortKey: null })),
        h("div", {}, h("b", {}, `지금 이 조건이면 (${now?.d || ""} 기준)`),
          now?.pick?.length ? table(now.pick.map((r) => ({ c: bt.codes[r[C.i]], n: bt.names[r[C.i]], rs: r[C.rs], hi: r[C.hi], m12: r[C.m12], vo: r[C.vo] })), [
            nameCol, { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }, { k: "hi", t: "고점비", f: (r) => (isNum(r.hi) ? `${r.hi}%` : "–") },
            { k: "m12", t: "12-1M", f: (r) => (isNum(r.m12) ? sg(r.m12) : "–"), cls: (r) => sgn(r.m12) }, { k: "vo", t: "변동성", f: (r) => (isNum(r.vo) ? `${r.vo}%` : "–") }], { sortKey: null })
            : h("p", { class: "lbl" }, "조건에 맞는 종목이 없어요."))),
      h("p", { class: "hint" }, `매월 마지막 거래일 종가에 조건에 맞는 종목을 ${BT_SORT[cfg.sort] || ""}으로 골라 같은 금액씩 사고, 한 달 뒤 다시 고르는 방식이에요. 유니버스 평균 = 같은 달 대상 종목 전체를 같은 금액씩 산 경우. `
        + (us_ ? "미국은 지금의 S&P 500·나스닥 100 종목으로만 계산해 과거에 빠진 종목이 없어요(생존 편향 → 실제보다 좋게 나와요). " : "국내는 상장폐지 종목도 마지막 가격으로 포함해요. ")
        + "과거 성과가 미래를 보장하지 않아요."));
    requestAnimationFrame(() => {
      const o = baseOpt(), dates = [hist[0].d, ...hist.map((x) => x.d2)];
      const ser = (name, data, color, dash) => ({ name, type: "line", data: data.map((x) => +x.toFixed(2)), showSymbol: false, lineStyle: { width: dash ? 1.5 : 2.2, color, type: dash ? "dashed" : "solid" }, itemStyle: { color } });
      mount(el, { ...o, grid: { ...o.grid, top: 32 }, legend: { top: 0, left: 0, itemWidth: 14, itemHeight: 8, textStyle: { color: css("--text-2"), fontSize: 12 } },
        tooltip: { ...o.tooltip, valueFormatter: (x) => fmt(x, 1) },
        xAxis: { ...o.xAxis, type: "category", data: dates, boundaryGap: false, axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true, formatter: (d) => d.slice(2, 7).replace("-", ".") } },
        yAxis: { ...o.yAxis, type: "value", scale: true },
        series: [ser("내 조건", S.eq, css("--cat1")), ser("유니버스 평균", U.eq, css("--cat2")), ...(I ? [ser(idxName, I.eq, css("--text-3"), true)] : [])] });
    });
  };
  v.append(h("div", { class: "card-h" }, h("b", {}, "조건을 바꿔 과거 성과 보기"), h("span", { class: "sub" }, `${us_ ? "S&P 500 + 나스닥 100" : "KOSPI·KOSDAQ 보통주"} · 월간 리밸런싱 · 시작 100`)), form, result);
  draw(); go();
}

/* ───────── 업종 순환 지도 (RRG) ───────── */
const QUADS = { 선도: ["--q1", "시장보다 강하고 더 강해지는 중"], 약화: ["--q2", "아직 강하지만 힘이 빠지는 중"],
  후퇴: ["--q3", "시장보다 약하고 더 약해지는 중"], 개선: ["--q4", "아직 약하지만 힘이 붙는 중"] };
/** 순환 지도(RRG). opts: title·sub·hint·head(카드 위 컨트롤)·what(표 첫 열 이름)·focus(강조할 종목 코드)·vs(기준 이름) */
function rotationCard(rot, market = "kr", opts = {}) {
  const vs = opts.vs || "시장";
  const k = card(opts.title || "업종 순환 지도", opts.sub || `상대강도 · 주간 · 꼬리 ${rot.rows[0]?.tail.length || 8}주 · 기준일 ${rot.asof}`);
  k.el.classList.add("rrg-card");
  const el = h("div", { class: "chart rrg", style: { height: `${opts.height || 460}px` } });
  const legend = h("div", { class: "rrg-legend" }, Object.entries(QUADS).map(([q, [v, d]]) =>
    h("span", {}, h("i", { style: { background: `var(${v})` } }), h("b", {}, q), h("span", { class: "d" }, ` ${d.replace("시장", vs)}`))));
  k.body.append(opts.head || "", legend, el,
    h("p", { class: "hint" }, opts.hint || "가로 = 시장 대비 상대강도(100 오른쪽이 시장보다 강함), 세로 = 그 강도가 좋아지는 속도(100 위가 강해지는 중). 업종은 보통 개선 → 선도 → 약화 → 후퇴 순서로 시계 방향을 따라 돌아요. 점 = 이번 주, 선 = 지난 주들."));
  const isFocus = (r) => opts.focus && r.c === opts.focus;
  const dim = (r) => (opts.focus && !isFocus(r) ? 0.28 : 1);
  requestAnimationFrame(() => {
    const o = baseOpt();
    const all = rot.rows.flatMap((r) => r.tail);
    const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
    const pad = (a) => Math.max(...a.map((x) => Math.abs(x - 100))) * 1.12 + 0.5;
    // 종목 지도: 튀는 꼬리 하나가 축을 늘리지 않게 → 지금 점 전부 + 꼬리의 85%만 담고 나머지 꼬리는 잘라 그림
    const q85 = (a) => { const d = a.map((x) => Math.abs(x - 100)).sort((p, q) => p - q); return d[Math.floor(d.length * 0.85)] || 0; };
    const robust = (a, now) => Math.max(pad(now), q85(a) * 1.12 + 0.5);
    const rx = opts.robust ? robust(xs, rot.rows.map((r) => r.tail.at(-1)[0])) : pad(xs);
    const ry = opts.robust ? robust(ys, rot.rows.map((r) => r.tail.at(-1)[1])) : pad(ys);
    const col = (q) => css(QUADS[q][0]);
    const SHORT = { 커뮤니케이션서비스: "커뮤니케이션", 경기관련소비재: "경기소비재" };
    const narrow = el.clientWidth < 600;
    // 가까운 점끼리는 라벨을 반대쪽(왼쪽)으로
    const heads = rot.rows.map((r) => ({ r, x: r.tail.at(-1)[0], y: r.tail.at(-1)[1], pos: "right" })).sort((a, b) => a.x - b.x);
    heads.forEach((a, i) => { for (const b of heads.slice(0, i)) if (b.pos === "right" && Math.abs(a.x - b.x) < rx * (narrow ? 0.5 : 0.25) && Math.abs(a.y - b.y) < ry * (narrow ? 0.12 : 0.08)) { a.pos = a.pos === "right" ? "left" : "bottom"; } });
    const posOf = Object.fromEntries(heads.map((x) => [x.r.name, x.pos]));
    const series = rot.rows.map((r) => {
      const c = col(r.quad), f = isFocus(r);
      return { type: "line", data: r.tail.slice(0, -1).concat([r.tail.at(-1)]).map((p) => [p[0], p[1]]), showSymbol: true, symbolSize: f ? 6 : 4,
        lineStyle: { width: f ? 2.5 : 1.5, color: c, opacity: 0.55 * dim(r) }, itemStyle: { color: c, opacity: 0.55 * dim(r) }, silent: true, z: f ? 3 : 2 };
    });
    series.push({ type: "scatter", name: "now", z: 4, symbolSize: (v, p) => (isFocus(rot.rows[p.dataIndex]) ? 17 : 13),
      data: rot.rows.map((r) => ({ value: r.tail.at(-1), name: r.name, itemStyle: { color: col(r.quad), opacity: dim(r), borderColor: isFocus(r) ? css("--text") : css("--surface"), borderWidth: 2 },
        label: { position: posOf[r.name], opacity: dim(r) < 1 ? 0.6 : 1, fontWeight: isFocus(r) ? 800 : 600 } })),
      label: { show: true, formatter: (p) => SHORT[p.name] || p.name, position: "right", distance: 6, color: css("--text"), fontSize: narrow ? 11 : 12, fontWeight: 600 },
      labelLayout: { hideOverlap: true } });
    const area = (q, x0, x1, y0, y1) => [{ xAxis: x0, yAxis: y0, itemStyle: { color: css(QUADS[q][0]), opacity: 0.06 }, label: { show: true, position: q === "선도" || q === "약화" ? "insideTopRight" : "insideTopLeft", color: css("--text-3"), fontSize: 12, fontWeight: 700, formatter: q } }, { xAxis: x1, yAxis: y1 }];
    // 사분면 이름 위치를 바깥 모서리에
    series.push({ type: "line", data: [], markArea: { silent: true, data: [
      area("선도", 100, 100 + rx, 100 + ry, 100), area("약화", 100, 100 + rx, 100, 100 - ry), area("후퇴", 100 - rx, 100, 100, 100 - ry), area("개선", 100 - rx, 100, 100 + ry, 100)] },
      markLine: { silent: true, symbol: "none", lineStyle: { color: css("--text-3"), type: "dashed" }, label: { show: false }, data: [{ xAxis: 100 }, { yAxis: 100 }] } });
    mount(el, { ...o, grid: { left: 8, right: 28, top: 12, bottom: 28, containLabel: true },
      tooltip: { ...o.tooltip, trigger: "item", axisPointer: undefined, formatter: (p) => {
        const r = rot.rows.find((x) => x.name === p.name); if (!r) return "";
        const [x, y, d] = r.tail[r.tail.length - 1];
        return `<b>${r.name}</b> · ${r.quad}<br>${vs} 대비 상대강도 ${fmt(x, 1)} · 속도 ${fmt(y, 1)}<br>4주 수익률 ${pct(r.r4w, 1)} · ${d}`; } },
      xAxis: { ...o.xAxis, type: "value", min: +(100 - rx).toFixed(1), max: +(100 + rx).toFixed(1), name: "상대강도 →", nameLocation: "end", nameGap: -60, nameTextStyle: { color: css("--text-3"), fontSize: 11, padding: [28, 0, 0, 0] }, splitLine: { show: false }, axisLabel: { ...o.xAxis.axisLabel, formatter: (x) => fmt(x, 0) } },
      yAxis: { ...o.yAxis, type: "value", min: +(100 - ry).toFixed(1), max: +(100 + ry).toFixed(1), splitLine: { show: false }, axisLabel: { ...o.yAxis.axisLabel, formatter: (x) => fmt(x, 0) } },
      series });
  });
  const order = { 선도: 0, 개선: 1, 약화: 2, 후퇴: 3 };
  const arrow = (deg) => h("span", { class: "rrg-arrow", style: { transform: `rotate(${-deg}deg)` }, "aria-hidden": "true" }, "→");
  const rows = [...rot.rows].sort((a, b) => order[a.quad] - order[b.quad] || b.tail.at(-1)[0] - a.tail.at(-1)[0]);
  k.body.append(table(rows, [
    { k: "name", t: opts.what || "업종", l: true, f: (r) => (r.c ? h("a", { href: `#stock?c=${r.c}`, style: isFocus(r) ? { fontWeight: 800 } : null }, r.name) : market === "kr" ? h("a", { href: `#kr?t=섹터&s=${encodeURIComponent(r.name)}` }, r.name) : r.name) },
    { k: "quad", t: "위치", l: true, f: (r) => h("span", { class: "rrg-q" }, h("i", { style: { background: `var(${QUADS[r.quad][0]})` } }), r.quad) },
    { k: "heading", t: "방향", f: (r) => arrow(r.heading) },
    { k: "x", t: "상대강도", f: (r) => fmt(r.tail.at(-1)[0], 1) }, { k: "y", t: "속도", f: (r) => fmt(r.tail.at(-1)[1], 1) },
    pctCol("r4w", "4주 수익률")], { sortKey: null }));
  return k.el;
}

/** 종목 순환 지도: 한 업종의 시총 상위 종목을 업종 대비 / 시장 대비로. focus = 강조할 종목(종목 페이지) */
async function memberRotationCard(market, sname, focus = null, own = null) {
  const d = await get(market === "us" ? "us_rotation_stocks.json" : "rotation_stocks.json");
  const g = d?.sectors?.[sname];
  if (!g && !own) return null;
  const mode = UI.get("rrg.vs", "업종");
  const key = mode === "업종" ? "sec" : "mkt";
  let rows = [...(g?.[key] || [])];
  if (focus && own?.[key] && !rows.some((r) => r.c === focus)) rows.push({ ...own[key], name: own.name, c: focus });   // 시총 상위 밖이면 추가
  if (!rows.length) return null;
  const vs = mode === "업종" ? `${sname} 업종` : market === "us" ? "S&P 500" : "시장";
  const wrap = h("div");
  const draw = () => wrap.replaceChildren(rotationCard({ asof: d?.asof || "", rows }, market, {
    title: focus ? "순환 지도 위치" : `종목 순환 지도 · ${sname}`, vs, what: "종목", focus, height: 440, robust: true,
    sub: `${vs} 대비 · 주간 · 꼬리 ${rows[0].tail.length}주 · 시총 상위 ${d?.top || 15}종목${d?.asof ? ` · 기준일 ${d.asof}` : ""}`,
    head: h("div", { style: { marginBottom: "10px" } }, seg(["업종", "시장"], mode, (x) => { UI.set("rrg.vs", x); memberRotationCard(market, sname, focus, own).then((el) => el && wrap.replaceWith(el)); })),
    hint: `${mode === "업종" ? `가로 = ${sname} 업종 지수 대비 상대강도(100 오른쪽이 업종 안에서 앞서는 종목)` : `가로 = ${vs} 대비 상대강도`}, 세로 = 그 강도가 좋아지는 속도. ` +
      `종목은 업종보다 빨리 돌고 사분면을 건너뛰기도 해요. 업종 대비로는 '이 업종에서 지금 누가 주도주인가', 시장 대비로는 '이 종목이 시장 전체에서 강한가'를 봐요.` +
      (focus ? " 굵은 테두리 점이 이 종목이에요." : ""),
  }));
  draw();
  return wrap;
}

/* ───────── 수급 (외국인·기관 순매수) ───────── */
const FLOW_C = () => [css("--cat1"), css("--cat2")];   // 외국인 = 파랑, 기관 = 주황
const flowAmt = (x) => (isNum(x) ? `${x > 0 ? "+" : ""}${Math.abs(x) >= 10000 ? fmt(x / 10000, 2) + "조" : fmt(x) + "억"}` : "–");
const streakTxt = (n) => (!n ? "–" : `${Math.abs(n)}일 연속 ${n > 0 ? "순매수" : "순매도"}`);
const streakCell = (n) => (!n ? "–" : h("span", { class: n > 0 ? "up" : "down" }, `${n > 0 ? "+" : "−"}${Math.abs(n)}일`));

/** 외국인·기관 일별 막대 또는 누적 선 (한 축) */
function flowChart(el, d, f, i, mode = "일별") {
  const o = baseOpt(), [cf, ci] = FLOW_C();
  const acc = (a) => { let t = 0; return a.map((x) => (t += x)); };
  const F = mode === "누적" ? acc(f) : f, I = mode === "누적" ? acc(i) : i;
  const line = mode === "누적";
  const ser = (name, data, color) => ({ name, type: line ? "line" : "bar", data: data.map((x) => +(+x).toFixed(1)), showSymbol: false, smooth: false,
    lineStyle: { width: 2, color }, itemStyle: { color, borderRadius: 2 }, barGap: "8%", barCategoryGap: "30%", emphasis: { focus: "series" } });
  mount(el, {
    ...o, grid: { ...o.grid, top: 32 },
    legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, textStyle: { color: css("--text-2"), fontSize: 12 }, data: ["외국인", "기관"] },
    tooltip: { ...o.tooltip, valueFormatter: (x) => flowAmt(x) },
    xAxis: { ...o.xAxis, type: "category", data: d.map((x) => x.slice(5)), axisLabel: { ...o.xAxis.axisLabel, hideOverlap: true } },
    yAxis: { ...o.yAxis, type: "value", axisLabel: { ...o.yAxis.axisLabel, formatter: (x) => (Math.abs(x) >= 10000 ? `${x / 10000}조` : `${x}억`) } },
    series: [ser("외국인", F, cf), ser("기관", I, ci)],
  });
}

async function renderFlows(v, params) {
  const fl = await get("flows.json");
  v.append(pageHead("국내 수급", fl ? `외국인·기관 순매수 · KOSPI·KOSDAQ 보통주 · 기준일 ${fl.asof}` : "외국인·기관 순매수", mktTabs("kr", "수급")));
  if (!fl?.rank) return v.append(h("div", { class: "card empty" }, "수급 데이터를 아직 모으는 중이에요. 다음 마감 수집(16:45) 뒤에 보여요."));
  const periods = Object.keys(fl.rank);
  const per = periods.includes(UI.get("fl.p")) ? UI.get("fl.p") : periods.includes("5일") ? "5일" : periods[0];
  const who = UI.get("fl.w", "외국인"), side = UI.get("fl.s", "buy");
  const set = (k, x) => { UI.set(k, x); route(); };
  const R = fl.rank[per];

  // 시장 전체 흐름
  const tot = fl.total;
  const sumN = (a, n) => a.slice(-n).reduce((p, c) => p + c, 0);
  const mode = UI.get("fl.m", "일별");
  const top = card("시장 전체 순매수", "최근 60거래일 · 억원");
  const el = h("div", { class: "chart", style: { height: "240px" } });
  top.body.append(
    h("div", { class: "kv4 flow-sum" },
      ...[["1일", 1], ["5일", 5], ["20일", 20]].flatMap(([l, n]) => [
        box(`외국인 ${l}`, flowAmt(sumN(tot.f, n)), "", sgn(sumN(tot.f, n))), box(`기관 ${l}`, flowAmt(sumN(tot.i, n)), "", sgn(sumN(tot.i, n)))])),
    h("div", { class: "toolbar", style: { margin: "14px 0 4px" } }, seg(["일별", "누적"], mode, (x) => set("fl.m", x))), el);
  requestAnimationFrame(() => flowChart(el, tot.d, tot.f, tot.i, mode));
  v.append(top.el);

  // 순위
  const k = card(`${who === "동반" ? "외국인·기관 동반" : who} ${side === "buy" ? "순매수" : "순매도"} 상위`, `최근 ${per} 합계`);
  const rows = R[who]?.[side] || [];
  const cols = [nameCol, { k: "s", t: "업종", l: true },
    { k: "v", t: side === "buy" ? "순매수" : "순매도", f: (r) => flowAmt(r.v), cls: (r) => sgn(r.v) },
    ...(who === "동반" ? [{ k: "f", t: "외국인", f: (r) => flowAmt(r.f) }, { k: "i", t: "기관", f: (r) => flowAmt(r.i) }] : []),
    { k: "pc", t: "시총 대비", f: (r) => (isNum(r.pc) ? `${fmt(r.pc, 2)}%` : "–") },
    { k: "sf", t: "외국인 연속", f: (r) => streakCell(r.sf) }, { k: "si", t: "기관 연속", f: (r) => streakCell(r.si) },
    pctCol("r1d", "오늘"), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }];
  k.body.append(
    h("div", { class: "toolbar", style: { marginBottom: "10px", flexWrap: "wrap", gap: "8px" } },
      seg(["외국인", "기관", "동반"], who, (x) => set("fl.w", x)),
      seg(["순매수", "순매도"], side === "buy" ? "순매수" : "순매도", (x) => set("fl.s", x === "순매수" ? "buy" : "sell")),
      h("span", { class: "grow" }), seg(periods, per, (x) => set("fl.p", x))),
    rows.length ? table(rows, cols, { sortKey: null }) : h("div", { class: "empty" }, "해당 종목이 없어요."),
    h("p", { class: "hint" }, "시총 대비 = 기간 순매수 ÷ 시가총액. 작은 종목에 큰돈이 들어올수록 커져요. 연속 = 오늘까지 같은 방향으로 이어진 거래일 수 (+ 순매수, − 순매도). 동반 = 같은 기간 외국인과 기관이 함께 사거나 판 종목."));
  v.append(k.el);
  const sh = await get("shorts.json");
  if (sh?.lists) { const sc = shortsCard(sh); sc.style.marginTop = "16px"; v.append(sc); }
}

const SHORT_DESC = {
  "거래 비중": "오늘 거래대금 중 공매도 비중이 높은 종목 (5일 평균 순). 하락에 베팅하는 매도가 몰리는 중",
  "잔고 비중": "상장주식 대비 공매도 잔고가 많은 종목. 갚아야 할 물량이 많아 반등 때 숏커버로 급등할 수 있지만, 그만큼 약세 확신이 큰 종목",
  "잔고 증가": "최근 20거래일 잔고 비중이 가장 많이 늘어난 종목. 새 하락 베팅이 쌓이는 중",
  "잔고 감소": "잔고 비중이 줄면서 주가가 오른(1개월) 종목. 숏커버(공매도 청산 매수)가 상승을 돕는 중일 수 있어요",
};
function shortsCard(sh) {
  const kinds = Object.keys(sh.lists);
  const kind = kinds.includes(UI.get("sh.k")) ? UI.get("sh.k") : kinds[0];
  const k = card("공매도", `거래 기준일 ${sh.asof}${sh.asof_bal ? ` · 잔고 기준일 ${sh.asof_bal} (KRX 2거래일 늦게 공개)` : ""}`);
  const pctC = (key, t, d = 2) => ({ k: key, t, f: (r) => (isNum(r[key]) ? `${fmt(r[key], d)}%` : "–") });
  const body = h("div");
  const draw = (x) => {
    const cols = [nameCol, { k: "s", t: "업종", l: true },
      ...(x === "거래 비중" ? [pctC("tr", "오늘 비중"), pctC("tr5", "5일 평균")] : []),
      pctC("br", "잔고 비중", 2),
      ...(x !== "거래 비중" ? [{ k: "dbr", t: "20일 변화", f: (r) => (isNum(r.dbr) ? `${r.dbr > 0 ? "+" : ""}${fmt(r.dbr, 2)}%p` : "–"), cls: (r) => (r.dbr > 0 ? "down" : "up") }, pctC("tr5", "거래 비중 5일")] : []),
      pctCol("r1d", "오늘"), pctCol("r1m", "1개월"), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }];
    body.replaceChildren(h("p", { class: "lbl", style: { margin: "0 0 8px" } }, SHORT_DESC[x] || ""), table(sh.lists[x], cols, { sortKey: null }));
  };
  const segEl = seg(kinds, kind, (x) => { UI.set("sh.k", x); segEl.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.textContent === x)); draw(x); });
  k.body.append(h("div", { class: "toolbar", style: { marginBottom: "10px" } }, segEl), body,
    h("p", { class: "hint" }, "20일 이상 평균 거래대금 10억 원 이상 종목만. 공매도 비중이 높다고 꼭 떨어지는 건 아니에요. 잔고가 많이 쌓인 종목이 실적 등으로 오르기 시작하면 숏커버로 오름폭이 커지기도 해요."));
  draw(kind);
  return k.el;
}

/** 종목 차트 탭 아래: 공매도 */
function shortCard(sd) {
  const last = (a) => { for (let i = a.length - 1; i >= 0; i--) if (isNum(a[i])) return [a[i], i]; return [null, -1]; };
  const [tr] = last(sd.tr), [br, bi] = last(sd.br);
  const tr5 = sd.tr.slice(-5).filter(isNum), avg5 = tr5.length ? tr5.reduce((p, c) => p + c, 0) / tr5.length : null;
  const brPrev = bi >= 20 ? sd.br[bi - 20] : sd.br.find(isNum);
  const k = card("공매도", "최근 60거래일 · 잔고는 2거래일 늦게 공개");
  k.el.style.marginTop = "16px";
  const el = h("div", { class: "chart", style: { height: "180px" } });
  k.body.append(h("div", { class: "kv4 flow-sum" },
    box("오늘 거래 비중", isNum(tr) ? `${fmt(tr, 2)}%` : "–", isNum(avg5) ? `5일 평균 ${fmt(avg5, 2)}%` : ""),
    box("잔고 비중", isNum(br) ? `${fmt(br, 2)}%` : "–", isNum(br) && isNum(brPrev) ? `20일 전보다 ${br - brPrev >= 0 ? "+" : ""}${fmt(br - brPrev, 2)}%p` : "")),
    h("div", { class: "lbl", style: { margin: "12px 0 0" } }, "잔고 비중 추이 (상장주식 대비 %)"), el);
  const pts = sd.d.map((d, i) => [d, sd.br[i]]).filter((p) => isNum(p[1]));
  if (pts.length > 2) requestAnimationFrame(() => lineChart(el, { d: pts.map((p) => p[0]), v: pts.map((p) => p[1]) }, { unit: "%", digits: 2, xfmt: (d) => d.slice(5).replace("-", "/") }));
  else el.replaceWith(h("p", { class: "lbl" }, "잔고 데이터가 아직 부족해요."));
  return k.el;
}

/** 종목 차트 탭 아래: 외국인·기관 수급 */
function flowCard(flow) {
  const mode = UI.get("stk.flm", "일별");
  const el = h("div", { class: "chart", style: { height: "220px" } });
  const sum = (a, n) => a.slice(-n).reduce((p, c) => p + c, 0);
  const k = card("수급", "외국인·기관 순매수 · 최근 60거래일 · 억원");
  k.el.style.marginTop = "16px";
  const segEl = seg(["일별", "누적"], mode, (x) => { UI.set("stk.flm", x); segEl.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.textContent === x));
    const c = charts.find((ch) => ch.getDom() === el); if (c) { c.dispose(); charts.splice(charts.indexOf(c), 1); } flowChart(el, flow.d, flow.f, flow.i, x); });
  k.body.append(
    h("div", { class: "kv4 flow-sum" },
      box("외국인", streakTxt(flow.sf), `5일 ${flowAmt(sum(flow.f, 5))} · 20일 ${flowAmt(sum(flow.f, 20))}`, sgn(flow.sf)),
      box("기관", streakTxt(flow.si), `5일 ${flowAmt(sum(flow.i, 5))} · 20일 ${flowAmt(sum(flow.i, 20))}`, sgn(flow.si))),
    h("div", { class: "toolbar", style: { margin: "14px 0 4px" } }, segEl, h("span", { class: "grow" }), h("a", { href: "#kr?t=수급", class: "lbl" }, "수급 순위 →")), el);
  requestAnimationFrame(() => flowChart(el, flow.d, flow.f, flow.i, mode));
  return k.el;
}

/* ───────── 종목 ───────── */
const STOCK_TABS = ["차트", "기업 정보", "비교", "그때 샀다면", "매수 계산", "메모"];
/** 과거 + 최근 봉 데이터를 날짜 기준으로 이어 붙인다 */
function joinBars(arch, recent) {
  if (!arch || !arch.d?.length) return recent;
  const cut = arch.d.findIndex((d) => d >= recent.d[0]);
  const n = cut < 0 ? arch.d.length : cut;
  const out = { d: [...arch.d.slice(0, n), ...recent.d], c: [...arch.c.slice(0, n), ...recent.c] };
  for (const k of ["o", "h", "l", "a"]) {
    if (recent[k]) out[k] = [...(arch[k] ? arch[k].slice(0, n) : Array(n).fill(null)), ...recent[k]];
  }
  out.fin = recent.fin;
  out.flow = recent.flow;
  out.short = recent.short;
  out.profile = recent.profile;
  out.rrg = recent.rrg;
  out.peers = recent.peers;
  return out;
}
async function loadBars(code) {
  const ver = encodeURIComponent(META ? META.generated : "");
  const [recent, arch] = await Promise.all([
    fetch(`data/charts/${code}.json?v=${ver}`).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    fetch(`data/charts_arch/${code}.json?v=${ver}`).then((x) => (x.ok ? x.json() : null)).catch(() => null)]);
  return recent ? joinBars(arch, recent) : null;
}
const sma = (a, n, end = a.length) => (end >= n ? a.slice(end - n, end).reduce((p, c) => p + c, 0) / n : null);
/** 금액: 국내 억원 → 조/억, 미국 백만달러 → $B/$M */
const money = (us_, x) => (!isNum(x) ? "–" : us_ ? (Math.abs(x) >= 1000 ? `$${fmt(x / 1000, 1)}B` : `$${fmt(x)}M`) : eok(x));

async function renderStock(v, params) {
  const { rows, by } = await allStocks();
  if (!rows.length) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const code = params.get("c") || UI.get("stk.c", "005930");
  const r = by[code] || (params.get("c") ? null : by["005930"] || rows[0]);
  if (!r) return v.append(h("div", { class: "card", style: { padding: "28px", textAlign: "center" } },
    h("b", { style: { fontSize: "17px" } }, `'${code}' 종목을 찾지 못했어요`),
    h("p", { class: "muted", style: { margin: "8px 0 0" } }, "우선주·ETF·스팩·거래량이 아주 적은 종목은 수집 대상이 아니에요. 위 검색창에서 종목명으로 찾아보세요.")));
  UI.set("stk.c", r.c);
  const tab = STOCK_TABS.includes(params.get("t")) ? params.get("t") : "차트";
  const us_ = isUS(r);
  const star = h("button", { class: `btn${isWatched(r.c) ? " on" : ""}`, onclick: () => { toggleWatch(r.c); star.classList.toggle("on"); star.lastChild.textContent = isWatched(r.c) ? "관심 해제" : "관심"; } },
    h("span", { "aria-hidden": "true" }, isWatched(r.c) ? "★" : "☆"), isWatched(r.c) ? "관심 해제" : "관심");
  const prev = isNum(r.r1d) ? r.p / (1 + r.r1d / 100) : null;
  v.append(h("section", { class: "stock-head" },
    h("div", {},
      h("nav", { class: "crumb", "aria-label": "위치" },
        h("a", { href: us_ ? "#us" : "#kr" }, us_ ? "미국 시장" : "국내 시장"), h("span", { "aria-hidden": "true" }, "›"),
        h("a", { href: us_ ? `#us?t=종목&sec=${encodeURIComponent(r.s)}` : `#kr?t=섹터&s=${encodeURIComponent(r.s)}` }, `${r.s} 업종`),
        us_ ? null : h("span", { "aria-hidden": "true" }, "›"),
        us_ ? null : h("a", { href: `#kr?t=종목&sec=${encodeURIComponent(r.s)}` }, "같은 업종 종목")),
      h("div", { style: { display: "flex", alignItems: "baseline", gap: "8px", flexWrap: "wrap" } }, h("h1", {}, r.n), h("span", { class: "code", style: { fontSize: "13px" } }, us_ ? r.c : `${r.c} · ${r.m}`)),
      h("div", { style: { display: "flex", alignItems: "baseline", gap: "10px", marginTop: "2px", flexWrap: "wrap" } },
        h("span", { "data-live-code": us_ ? null : r.c, "data-fmt": "head", style: { display: "contents" } },
          h("b", { class: "price num lv" }, us_ ? `$${fmt(r.p, 2)}` : `${fmt(r.p)}원`),
          h("span", { class: `lc chg num ${sgn(r.r1d)}` }, isNum(prev) ? `${r.r1d > 0 ? "+" : ""}${us_ ? "$" + fmt(r.p - prev, 2) : fmt(r.p - prev) + "원"} (${pct(r.r1d)})` : pct(r.r1d)),
          us_ ? h("span", { class: "lbl" }, "종가 기준") : h("span", { class: "pill lbadge live-badge", hidden: true }, "실시간")))),
    h("div", { class: "acts" }, star, h("a", { class: "btn primary", href: `#stock?c=${r.c}&t=매수 계산` }, "매수 계산 · 일지에 추가"))));
  v.append(h("nav", { class: "subnav", "aria-label": "종목 메뉴" }, STOCK_TABS.map((t) => h("a", { href: `#stock?c=${r.c}&t=${t}`, class: t === tab ? "on" : null }, t))));
  const data = await loadBars(r.c);
  if (!data) return v.append(h("div", { class: "card empty" }, "차트 데이터가 없습니다."));
  if (tab === "차트") return stockChartTab(v, r, data);
  if (tab === "기업 정보") {
    const pc = profileCard(r, data.profile); pc.style.marginBottom = "16px"; v.append(pc);
    const ec = await stockEventsCard(r); if (ec) { ec.style.marginBottom = "16px"; v.append(ec); }
    return companyTab(v, r, data.fin);
  }
  if (tab === "비교") return compareTab(v, r, data);
  if (tab === "그때 샀다면") return thenTab(v, r, data);
  if (tab === "매수 계산") return positionSizer(v, r, data);
  return memoTab(v, r);
}

/** 종목 페이지 '비교' 탭: 닮은 종목(1년 주가 상관) · 업종 대표(시총 상위)와 순환 지도 + 지표 비교 */
async function compareTab(v, r, data) {
  const us_ = isUS(r), market = us_ ? "us" : "kr";
  const [{ by }, rs] = await Promise.all([allStocks(), get(us_ ? "us_rotation_stocks.json" : "rotation_stocks.json")]);
  const own = data.rrg || {};
  const sname = own.sname || r.s;
  const peers = data.peers || [];
  const groups = [peers.length ? "닮은 종목" : null, rs?.sectors?.[sname] ? "업종 대표" : null].filter(Boolean);
  if (!groups.length) return v.append(h("div", { class: "card empty" }, "비교 데이터가 아직 없어요. 다음 장 마감 수집 뒤 채워져요."));
  const g = groups.includes(UI.get("cmp.g")) ? UI.get("cmp.g") : groups[0];
  const mode = g === "닮은 종목" ? "시장" : UI.get("rrg.vs", "업종");
  const key = mode === "업종" ? "sec" : "mkt";
  const corr = Object.fromEntries(peers.map((p) => [p.c, p.r]));
  let mapRows;
  if (g === "닮은 종목") {
    mapRows = [own.mkt ? { ...own.mkt, name: r.n, c: r.c } : null, ...peers.filter((p) => p.q).map((p) => ({ ...p.q, name: by[p.c]?.n || p.c, c: p.c }))].filter(Boolean);
  } else {
    mapRows = [...(rs.sectors[sname][key] || [])];
    if (own[key] && !mapRows.some((x) => x.c === r.c)) mapRows.push({ ...own[key], name: r.n, c: r.c });
  }
  const codes = g === "닮은 종목" ? [r.c, ...peers.map((p) => p.c)] : [...new Set([...mapRows.map((x) => x.c), r.c])];
  const quad = Object.fromEntries(mapRows.map((x) => [x.c, x.quad]));
  const rows = codes.map((c) => by[c] && { ...by[c], corr: corr[c], quad: quad[c], self: c === r.c }).filter(Boolean);
  const vsName = mode === "업종" ? `${sname} 업종` : us_ ? "S&P 500" : "시장";
  const head = h("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "10px" } },
    seg(groups, g, (x) => { UI.set("cmp.g", x); route(); }),
    g === "업종 대표" ? seg(["업종", "시장"], mode, (x) => { UI.set("rrg.vs", x); route(); }) : h("span", { class: "lbl", style: { alignSelf: "center" } }, "닮은 종목은 업종이 섞여 있어 시장 대비로만 그려요"));
  // 비교군 중앙값 대비 요약
  const others = rows.filter((x) => !x.self);
  const med = (k) => { const a = others.map((x) => x[k]).filter(isNum).sort((p, q) => p - q); return a.length ? a[Math.floor(a.length / 2)] : null; };
  const me = rows.find((x) => x.self) || r;
  const diff = (k, lab, unit = "%p") => { const m = med(k); return isNum(me[k]) && isNum(m) ? h("li", {}, `${lab} `, h("b", { class: `num ${sgn(me[k] - m)}` }, `${me[k] - m > 0 ? "+" : ""}${fmt(me[k] - m, 1)}${unit}`), h("span", { class: "lbl" }, ` (이 종목 ${fmt(me[k], 1)} · 비교군 중앙값 ${fmt(m, 1)})`)) : null; };
  const val = (k, lab) => { const m = med(k); return isNum(me[k]) && isNum(m) ? h("li", {}, `${lab} `, h("b", {}, `${fmt(me[k], 1)}배`), h("span", { class: "lbl" }, ` · 비교군 중앙값 ${fmt(m, 1)}배 → ${me[k] > m * 1.2 ? "비싼 편" : me[k] < m * 0.8 ? "싼 편" : "비슷"}`)) : null; };
  const sum = card(g === "닮은 종목" ? "닮은 종목과 비교" : `${sname} 대표 기업과 비교`, g === "닮은 종목" ? "최근 1년 주가 상관계수 상위 8종목" : `시총 상위 ${rs?.top || 15}종목`);
  sum.body.append(
    h("p", { class: "lbl", style: { margin: "0 0 8px" } }, g === "닮은 종목"
      ? `업종 분류(${sname})는 넓어서, 지난 1년 동안 하루하루 주가가 가장 비슷하게 움직인 종목을 골랐어요. 경쟁사·같은 밸류체인·같은 테마가 주로 잡혀요. 상관계수 1에 가까울수록 같이 움직여요.`
      : `같은 WICS 업종(${sname})의 시가총액 상위 기업이에요. 업종의 대표 선수들 사이에서 이 종목이 어디쯤인지 봐요.`),
    h("ul", { class: "cmp-sum" }, diff("r1m", "1개월 수익률"), diff("r3m", "3개월 수익률"), diff("r1y", "1년 수익률"), diff("rs", "RS", ""), val("per", "PER"), val("pbr", "PBR")),
    table(rows, [
      { k: "n", t: "종목", l: true, f: (x) => h("a", { href: `#stock?c=${x.c}&t=비교`, style: x.self ? { fontWeight: 800 } : null }, x.self ? `▶ ${x.n}` : x.n) },
      ...(g === "닮은 종목" ? [{ k: "corr", t: "상관", f: (x) => (x.self ? "–" : fmt(x.corr, 2)) }] : []),
      { k: "quad", t: `순환 (${vsName} 대비)`, l: true, f: (x) => (x.quad ? h("span", { class: "pill", style: { background: `color-mix(in srgb, var(${QUADS[x.quad]?.[0]}) 18%, transparent)` } }, x.quad) : "–") },
      pctCol("r1m", "1개월"), pctCol("r3m", "3개월"), pctCol("r1y", "1년"),
      { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) }, pctCol("hi52", "52주 고점비"),
      { k: "per", t: "PER", f: (x) => (isNum(x.per) && x.per > 0 ? fmt(x.per, 1) : "–") }, { k: "pbr", t: "PBR", f: (x) => (isNum(x.pbr) ? fmt(x.pbr, 2) : "–") },
      { k: "cap", t: "시총", f: (x) => capFmt(x) }], { sortKey: g === "닮은 종목" ? null : "cap" }));
  v.append(sum.el);
  if (mapRows.length >= 2) {
    const mc = rotationCard({ asof: rs?.asof || "", rows: mapRows }, market, {
      title: "순환 지도", vs: vsName, what: "종목", focus: r.c, height: 440, robust: true, head,
      sub: `${vsName} 대비 · 주간 · 꼬리 ${mapRows[0].tail.length}주${rs?.asof ? ` · 기준일 ${rs.asof}` : ""}`,
      hint: `가로 = ${vsName} 대비 상대강도, 세로 = 그 강도가 좋아지는 속도. 굵은 테두리 점이 이 종목이에요. ` +
        (g === "닮은 종목" ? "같이 움직이는 종목들보다 오른쪽 위에 있으면 무리 안에서 앞서가는 중이고, 왼쪽 아래면 뒤처지는 중이에요." : "업종 대표들 사이에서 지금 누가 주도하는지 봐요."),
    });
    mc.style.marginTop = "16px";
    v.append(mc);
  } else v.prepend(head);
}

/* 차트 탭: 봉 차트 + 매수 전 체크리스트 + 주요 지표 */
async function stockChartTab(v, r, data) {
  const us_ = isUS(r);
  const rg = await get(us_ ? "us_regime.json" : "regime.json");
  const span = UI.get("stk.span", "1년");
  const tools = [["none", "커서"], ["trend", "추세선"], ["hline", "수평선"]];
  const drawBar = h("div", { class: "draw-tools" });
  const legend = h("div", { class: "legend" });
  const el = h("div", { class: "stock-chart" });
  const chartCard = h("section", { class: "card" },
    h("div", { class: "toolbar" }, seg(["3개월", "6개월", "1년", "3년", "5년"], span, (p) => {
      UI.set("stk.span", p); stockChart && stockChart.showDays(SPAN_DAYS[p]);
      chartCard.querySelectorAll(".toolbar .seg button").forEach((b) => b.classList.toggle("on", b.textContent === p));
    }), h("span", { class: "grow" }), drawBar),
    h("div", { class: "toolbar sub" }, maChips(), h("span", { class: "grow" }), h("span", { class: "lbl" }, `${data.d[0].slice(0, 7)} ~ · 수정주가 · 거래대금 ${us_ ? "백만달러" : "억원"}`)),
    legend, el);
  requestAnimationFrame(() => {
    stockChart = window.StockChart.mount(el, legend, data, { code: r.c, draw: true, unit: us_ ? "M$" : "억", digits: us_ ? 2 : 0, days: SPAN_DAYS[span] });
    paintAllLive();
    const redraw = () => {
      drawBar.replaceChildren(
        h("div", { class: "seg" }, tools.map(([m, l]) => h("button", { class: stockChart.mode === m ? "on" : null, onclick: () => { stockChart.setMode(m); redraw(); } }, l))),
        h("button", { class: "ghost", title: "되돌리기", "aria-label": "되돌리기", onclick: () => stockChart.undo(), disabled: stockChart.count ? null : true }, "↶"),
        h("button", { class: "ghost", onclick: () => stockChart.clear(), disabled: stockChart.count ? null : true }, "지우기"),
        ...(stockChart.pending ? [h("span", { class: "draw-status" }, "두 번째 지점을 누르세요")] : []));
    };
    stockChart.onChange(redraw);
    redraw();
  });
  // 체크리스트
  const c = data.c, n = c.length, p = c[n - 1];
  const m50 = sma(c, 50), m150 = sma(c, 150), m200 = sma(c, 200), m200p = sma(c, 200, n - 21);
  const trendOk = [m50, m150, m200, m200p].every(isNum) && p > m50 && m50 > m150 && m150 > m200 && m200 > m200p;
  const fin = data.fin || {};
  const yoy = (a, i) => (a && i >= 4 && isNum(a[i]) && isNum(a[i - 4]) && a[i - 4] > 0 ? (a[i] / a[i - 4] - 1) * 100 : null);
  const qi = (fin.q || []).length - 1;
  const g0 = yoy(fin.op, qi), g1 = yoy(fin.op, qi - 1);
  let streak = 0; for (let i = qi; i > qi - 4; i--) { if ((yoy(fin.op, i) ?? -1) >= 20) streak++; else break; }
  const items = [
    [isNum(r.rs) && r.rs >= 70 ? "ok" : isNum(r.rs) && r.rs >= 50 ? "mid" : "no", `상대강도 RS ${isNum(r.rs) ? fmt(r.rs) : "–"}`, isNum(r.rs) ? `시장 상위 ${fmt(100 - r.rs)}% 안의 1년 수익률 (기준 70 이상)` : "데이터 없음"],
    [!isNum(g0) ? "mid" : g0 >= 20 ? "ok" : g0 > 0 ? "mid" : "no", "실적 성장",
      !isNum(g0) ? "비교할 분기 실적이 아직 없어요" : `최근 분기 영업이익 전년비 ${pct(g0, 0)}${streak >= 2 ? ` · ${streak}분기 연속 +20% 이상` : ""}${isNum(g1) ? (g0 > g1 ? " · 가속" : " · 가속은 아님") : ""}`],
    [trendOk ? "ok" : isNum(m50) && p > m50 ? "mid" : "no", "상승 추세",
      isNum(m200) ? `종가가 50일선 ${pct((p / m50 - 1) * 100, 1)}, 200일선 ${pct((p / m200 - 1) * 100, 1)}${trendOk ? " · 이평선 정배열" : ""}` : "200일 이상 데이터가 필요해요"],
    [isNum(r.hi52) && r.hi52 >= -25 ? "ok" : "no", "52주 고점 근처", `고점 대비 ${pct(r.hi52, 1)} (기준: −25% 이내)`],
    [rg?.score >= 60 ? "ok" : rg?.score >= 40 ? "mid" : "no", "시장 국면", rg ? `${GUIDE(rg.score)[1].replace(" 국면", "")} · 체력 ${fmt(rg.score)}점` : "–"],
  ];
  const okN = items.filter((x) => x[0] === "ok").length;
  const verdict = okN >= 4 && trendOk ? ["good", "매수 후보"] : okN >= 2 ? ["watch", "관찰"] : ["def", "보류"];
  const ICON = { ok: ["var(--ok)", "M5 12l5 5 9-10", "충족"], no: ["var(--warn)", "M6 6l12 12M18 6L6 18", "미충족"], mid: ["var(--text-3)", "M5 12h14", "보통"] };
  const icon = (s) => { const [col, d, lab] = ICON[s]; const g = svgEl("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: col, "stroke-width": 2.4, "stroke-linecap": "round", role: "img", "aria-label": lab }); g.append(svgEl("path", { d })); return g; };
  const stat = (l, val) => h("div", { class: "stat" }, h("span", {}, l), h("b", { class: "num" }, val));
  const aside = h("aside", { class: "stack aside-sticky" },
    h("section", { class: "card" },
      h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, h("b", { style: { fontSize: "16px" } }, "매수 전 체크리스트"), h("span", { class: `pill ${verdict[0]}` }, verdict[1])),
      h("p", { class: "lbl", style: { margin: "6px 0 4px" } }, `5개 중 ${okN}개 충족 · 미너비니·오닐 기준을 단순화`),
      h("ul", { class: "checklist" }, items.map(([s, t, d]) => h("li", {}, icon(s), h("div", {}, h("b", {}, t), h("div", { class: "lbl", style: { marginTop: "2px" } }, d)))))),
    h("section", { class: "card", style: { paddingBottom: "8px" } }, h("b", { style: { fontSize: "16px" } }, "주요 지표"),
      stat("시가총액", capFmt(r)),
      stat(us_ ? "PER · PBR" : "PER · PBR (최근 4분기)", `${isNum(r.per) ? fmt(r.per, 1) + "배" : "–"} · ${isNum(r.pbr) ? fmt(r.pbr, 2) + "배" : "–"}`),
      stat("배당수익률", isNum(r.div) ? `${fmt(r.div, 2)}%` : "–"),
      stat("20일 평균 거래대금", capFmt(r, "val20")),
      stat("1년 수익률", pct(r.r1y, 1))));
  const left = h("div", { class: "col-stack" }, chartCard);
  v.append(h("div", { class: "two" }, left, aside));
  stageCard(r, data).then((el) => { el.classList.add("wide"); left.append(el); }).catch(() => {});   // 차트 아래 넓은 칸에 (오른쪽 칸이 너무 길어지지 않게)
  if (data.flow?.d?.length) v.append(flowCard(data.flow));
  if (data.short?.d?.length) v.append(shortCard(data.short));
}

/* 기업 정보 탭 */
const AX = [["growth", "성장"], ["profit", "수익성"], ["stable", "재무 안정"], ["value", "가격 매력"], ["div", "배당"]];
function radarSvg(score) {
  const cx = 150, cy = 140, R = 100;
  const pt = (i, v) => { const a = -Math.PI / 2 + i * 2 * Math.PI / 5; return [cx + R * v / 100 * Math.cos(a), cy + R * v / 100 * Math.sin(a)]; };
  const g = svgEl("svg", { viewBox: "-10 0 320 290", style: "width:100%;max-width:330px;display:block", role: "img", "aria-label": AX.map(([k, l]) => `${l} ${score[k] ?? "–"}`).join(", ") });
  for (const lv of [25, 50, 75, 100]) g.append(svgEl("polygon", { points: AX.map((_, i) => pt(i, lv).map((x) => x.toFixed(1)).join(",")).join(" "), fill: "none", stroke: "var(--line)" }));
  AX.forEach((_, i) => { const [x, y] = pt(i, 100); g.append(svgEl("line", { x1: cx, y1: cy, x2: x.toFixed(1), y2: y.toFixed(1), stroke: "var(--line)" })); });
  g.append(svgEl("polygon", { points: AX.map(([k], i) => pt(i, score[k] ?? 0).map((x) => x.toFixed(1)).join(",")).join(" "), fill: "var(--series)", "fill-opacity": 0.18, stroke: "var(--series)", "stroke-width": 2 }));
  AX.forEach(([k, l], i) => {
    const [x, y] = pt(i, 124); const anchor = Math.abs(x - cx) < 20 ? "middle" : x > cx ? "start" : "end";
    const t1 = svgEl("text", { x: x.toFixed(1), y: y.toFixed(1), "text-anchor": anchor, "font-size": 13, "font-weight": 600, fill: "var(--text)" }); t1.textContent = l;
    const t2 = svgEl("text", { x: x.toFixed(1), y: (y + 15).toFixed(1), "text-anchor": anchor, "font-size": 11, fill: "var(--text-3)" }); t2.textContent = isNum(score[k]) ? `${score[k]}점` : "–";
    g.append(t1, t2);
  });
  return g;
}
function scoreSentence(s) {
  const GOOD = { growth: "빠르게 크는", profit: "돈을 잘 버는", stable: "재무가 튼튼한", value: "이익에 비해 주가가 싼", div: "배당을 많이 주는" };
  const BAD = { growth: "성장이 더딘 편", profit: "수익성이 낮은 편", stable: "빚이 많은 편", value: "이익에 비해 주가가 비싼 편", div: "배당은 적은 편" };
  const good = AX.filter(([k]) => s[k] >= 70).map(([k]) => GOOD[k]);
  const bad = AX.filter(([k]) => isNum(s[k]) && s[k] <= 30).map(([k]) => BAD[k]);
  return [good.length ? `${good.join(" · ")} 회사예요.` : "눈에 띄는 강점은 아직 없어요.", bad.length ? `다만 ${bad.join(", ")}이에요.` : ""];
}
function colBars(labels, vals, fmtF) {
  const mx = Math.max(...vals.filter(isNum).map((x) => Math.abs(x)), 1);
  return h("div", {},
    h("div", { class: "cols" }, vals.map((x, i) => h("div", { class: i === vals.length - 1 ? "last" : null },
      h("span", { class: "num" }, isNum(x) ? fmtF(x) : "–"), h("i", { class: x < 0 ? "neg" : null, style: { height: `${isNum(x) ? Math.max(2, Math.abs(x) / mx * 100) : 0}px` } })))),
    h("div", { class: "qlabels" }, labels.map((l) => h("span", {}, l))));
}
function companyTab(v, r, fin) {
  const us_ = isUS(r);
  if (!fin || !fin.q) {
    const kv = [["PER", r.per, "배"], ["PBR", r.pbr, "배"], ["배당수익률", r.div, "%"]].filter(([, x]) => isNum(x));
    const kc = card("실적", us_ ? "Yahoo Finance" : "OpenDART");
    return v.append(kc.el), kc.body.append(
      h("p", { class: "hint", style: { margin: "0 0 10px" } }, us_ ? "아직 실적을 받지 못한 종목이에요. 미국 실적은 하루에 나눠 받아서 며칠 안에 채워져요."
        : "DART 재무 API에 분기 실적이 없는 종목이에요. 인프라 펀드·투자회사, 기업인수목적회사(스팩), 상장 직후라 아직 정기보고서를 내지 않은 회사가 여기에 해당해요. 다음 정기보고서가 나오면 자동으로 채워져요."),
      kv.length ? h("div", { class: "kv4" }, kv.map(([k, x, u]) => h("div", {}, h("div", { class: "lbl" }, `${k} (거래소)`), h("b", { class: "num" }, `${fmt(x, 2)}${u}`)))) : null);
  }
  if (fin.irregular) v.append(h("p", { class: "hint", style: { margin: "0 0 12px" } }, "결산 주기가 달력 분기와 달라(리츠·인프라 등) 분기로 나누지 않고 보고서 기간 금액을 그대로 보여줘요. '반기'와 '사업' 보고서는 기간 길이가 달라 서로 바로 비교하면 안 돼요."));
  const s = fin.score || {}, m = fin.m || {}, peer = fin.peer || {}, val = fin.val || {};
  // 1) 한눈에 보기
  if (fin.score) {
    const [g1, g2] = scoreSentence(s);
    v.append(h("section", { class: "card score-card" }, h("div", {}, radarSvg(s)),
      h("div", {},
        h("div", { class: "lbl" }, `한눈에 보기 · ${us_ ? "S&P 500·나스닥 100" : "국내 상장사"} 전체와 비교한 백분위 (100점 = 가장 좋음)`),
        h("p", { class: "score-sum" }, g1, g2 ? h("br") : null, g2 ? h("span", {}, g2) : null),
        AX.map(([k, l]) => h("div", { class: "comp-row", style: { gridTemplateColumns: "76px minmax(0,1fr) 34px" } }, h("span", { class: "muted" }, l),
          h("span", { class: "bar8" }, h("i", { style: { width: `${s[k] ?? 0}%`, background: s[k] >= 60 ? "var(--ok)" : s[k] >= 35 ? "var(--text-3)" : "var(--warn)" } })),
          h("b", { class: "num" }, isNum(s[k]) ? s[k] : "–"))),
        h("p", { class: "hint" }, `${fin.asof || fin.q[fin.q.length - 1]} 실적 · 최근 4분기 합계 기준. 점수는 비교용 참고치예요.`))));
  }
  // 2) 실적 흐름
  const mode = fin.irregular ? "분기" : UI.get("fin.mode", "분기");
  const idx = fin.q.map((_, i) => i).filter((i) => isNum(fin.rev?.[i]) || isNum(fin.op?.[i]));
  let labels = idx.map((i) => fin.q[i]), rev = idx.map((i) => fin.rev?.[i]), op = idx.map((i) => fin.op?.[i]);
  if (mode === "연간") {
    const yrs = {};
    idx.forEach((i) => { const y = fin.q[i].slice(0, fin.q[i].indexOf(".")); (yrs[y] ||= []).push(i); });
    const full = Object.entries(yrs).filter(([, a]) => a.length === 4);
    labels = full.map(([y]) => `${y}년`); rev = full.map(([, a]) => a.reduce((p, i) => p + (fin.rev[i] || 0), 0)); op = full.map(([, a]) => a.reduce((p, i) => p + (fin.op[i] || 0), 0));
  }
  const opm = rev.map((x, i) => (isNum(x) && x > 0 && isNum(op[i]) ? op[i] / x * 100 : null));
  const yoy = (a, i) => (i >= 4 && isNum(a?.[i]) && isNum(a?.[i - 4]) && a[i - 4] > 0 ? (a[i] / a[i - 4] - 1) * 100 : null);
  const li = (fin.q || []).length - 1;
  const opY = yoy(fin.op, li), opQ = isNum(fin.op?.[li]) && isNum(fin.op?.[li - 1]) && fin.op[li - 1] > 0 ? (fin.op[li] / fin.op[li - 1] - 1) * 100 : null;
  const unit = us_ ? "백만달러" : "원";
  const mf = (x) => money(us_, x);
  const tbl = idx.map((i) => ({ q: fin.q[i], rev: fin.rev?.[i], op: fin.op?.[i], ni: fin.ni?.[i], opm: isNum(fin.op?.[i]) && fin.rev?.[i] > 0 ? fin.op[i] / fin.rev[i] * 100 : null, ry: yoy(fin.rev, i), oy: yoy(fin.op, i) })).reverse();
  v.append(h("section", { class: "card" },
    h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, h("b", { style: { fontSize: "17px" } }, "실적 흐름"),
      seg(["분기", "연간"], mode, (x) => { UI.set("fin.mode", x); route(); }),
      h("span", { class: "lbl", style: { marginLeft: "auto" } }, us_ ? "Yahoo Finance · 백만달러" : "OpenDART · 연결 우선")),
    isNum(fin.op?.[li]) ? h("p", { style: { margin: "12px 0 0", fontSize: "15px" } }, `최근 분기 영업이익 `, h("b", { class: "num" }, mf(fin.op[li])),
      isNum(opY) ? [" — 1년 전보다 ", h("b", { class: `num ${sgn(opY)}` }, pct(opY, 0))] : null,
      isNum(opQ) ? [", 직전 분기보다 ", h("b", { class: `num ${sgn(opQ)}` }, pct(opQ, 0))] : null) : null,
    h("div", { class: "sm3" },
      h("div", {}, h("h3", {}, "매출"), colBars(labels.map(shortQ), rev, mf)),
      h("div", {}, h("h3", {}, "영업이익"), colBars(labels.map(shortQ), op, mf)),
      h("div", {}, h("h3", {}, "영업이익률"), colBars(labels.map(shortQ), opm, (x) => `${fmt(x, 1)}%`))),
    h("details", { class: "more" }, h("summary", {}, "표로 보기"),
      table(tbl, [{ k: "q", t: "분기", l: true }, { k: "rev", t: `매출 (${us_ ? "백만달러" : "억원"})`, f: (x) => fmt(x.rev) }, { k: "op", t: "영업이익", f: (x) => fmt(x.op), cls: (x) => sgn(x.op) },
        { k: "opm", t: "영업이익률", f: (x) => (isNum(x.opm) ? `${fmt(x.opm, 1)}%` : "–") }, { k: "ni", t: "순이익", f: (x) => fmt(x.ni), cls: (x) => sgn(x.ni) },
        ...(tbl.some((x) => isNum(x.ry)) ? [pctCol("ry", "매출 YoY"), pctCol("oy", "영업이익 YoY")] : [])], { sortKey: null }),
      h("p", { class: "hint" }, us_ ? "최근 4~6분기" : "4분기는 연간에서 1~3분기를 빼서 계산"))));
  void unit;
  // 3) 업종 비교 + 재무 구조
  const row = (name, tip, mine, pv, better, f) => {
    if (!isNum(mine)) return null;
    const good = isNum(pv) ? (better === "high" ? mine >= pv : mine <= pv) : null;
    const word = good == null ? "" : better === "high" ? (good ? "업종보다 높음" : "업종보다 낮음") : name.startsWith("PER") || name.startsWith("PBR") ? (good ? "업종보다 쌈" : "업종보다 비쌈") : (good ? "업종보다 낮음" : "업종보다 높음");
    return h("tr", {}, h("th", { scope: "row" }, name, h("span", { class: "lbl" }, tip)), h("td", { class: "num", style: { fontWeight: 700 } }, f(mine)),
      h("td", { class: "num muted" }, isNum(pv) ? f(pv) : "–"), h("td", {}, good == null ? null : h("span", { class: `pill ${good ? "good" : "mid"}` }, word)));
  };
  const P = (x) => `${fmt(x, 1)}%`, X = (x) => `${fmt(x, 1)}배`, X2 = (x) => `${fmt(x, 2)}배`, G = (x) => `${x > 0 ? "+" : ""}${fmt(x, 1)}%`;
  const per = r.per ?? val.per, pbr = r.pbr ?? val.pbr;
  const rowsC = [row("영업이익률", "매출 100원 중 영업으로 남기는 돈", m.opm, peer.opm, "high", P), row("ROE", "자기 돈으로 1년에 버는 비율", m.roe, peer.roe, "high", P),
    row("매출 성장 (1년)", "최근 4분기 합 ÷ 그 전 4분기 합", m.revg, peer.revg, "high", G), row("부채비율", "빌린 돈 ÷ 자기 돈", m.debt, peer.debt, "low", P),
    row("PER", "최근 4분기 이익이 그대로면 시총만큼 버는 데 걸리는 해", per, peer.per, "low", X), row("PBR", "순자산 대비 시총", pbr, peer.pbr, "low", X2)].filter(Boolean);
  const cmpCard = rowsC.length ? h("section", { class: "card", style: { paddingBottom: "10px" } },
    h("div", { class: "card-h" }, h("b", {}, "같은 업종과 비교"), h("span", { class: "src" }, peer.sector ? `${peer.sector} ${fmt(peer.n)}개 중간값` : "")),
    h("table", { class: "cmp" }, h("thead", {}, h("tr", {}, h("th", { class: "l" }, "지표"), h("th", {}, r.n.length > 8 ? "이 종목" : r.n), h("th", {}, "업종 중간"), h("th", {}, ""))), h("tbody", {}, rowsC))) : null;
  const eq = fin.equity, lb = fin.liab;
  const struct = h("section", { class: "card" }, h("b", { style: { fontSize: "17px" } }, "재무 구조"),
    isNum(eq) && isNum(lb) ? [
      h("p", { style: { margin: "8px 0 14px", fontSize: "15px" } }, "자산 ", h("b", { class: "num" }, mf(eq + lb)), " 중 ", h("b", { class: "num" }, `${fmt(eq / (eq + lb) * 100)}%`), "가 자기 돈(자본)이에요."),
      h("div", { class: "split", role: "img", "aria-label": `부채 ${mf(lb)}, 자본 ${mf(eq)}` },
        h("div", { style: { width: `${lb / (eq + lb) * 100}%`, background: "color-mix(in srgb, var(--text) 22%, var(--surface))", color: "var(--text)" } }, "부채"),
        h("div", { style: { width: `${eq / (eq + lb) * 100}%`, background: "var(--series)", color: "#fff" } }, "자본")),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "8px", fontSize: "13px" } }, h("span", {}, "부채 ", h("b", { class: "num" }, mf(lb))), h("span", {}, "자본 ", h("b", { class: "num" }, mf(eq))))]
      : h("p", { class: "hint" }, isNum(eq) ? `자본 ${mf(eq)}` : "재무상태표 데이터가 없어요."),
    h("div", { class: "kv4" },
      box(us_ ? "EPS (최근 4분기)" : "주당순이익 EPS (직전 연도)", isNum(val.eps) ? (us_ ? `$${fmt(val.eps, 2)}` : `${fmt(val.eps)}원`) : "–"),
      box(us_ ? "ROE" : "주당순자산 BPS (직전 연도)", us_ ? (isNum(val.roe) ? `${fmt(val.roe, 1)}%` : "–") : isNum(val.bps) ? `${fmt(val.bps)}원` : "–"),
      box("주당배당금", isNum(val.dps) ? `${fmt(val.dps)}원` : "–"),
      box("배당수익률", isNum(r.div ?? val.div) ? `${fmt(r.div ?? val.div, 2)}%` : "–")),
    !us_ && isNum(val.per_krx) ? h("p", { class: "hint" }, `KRX 공시 PER ${fmt(val.per_krx, 1)}배 · PBR ${fmt(val.pbr_krx, 2)}배는 직전 사업연도 실적 기준이라, 위 표(최근 4분기 기준)와 다를 수 있어요.`) : null);
  v.append(h("div", { class: "grid", style: { gridTemplateColumns: cmpCard ? "minmax(0,1.4fr) minmax(0,1fr)" : "minmax(0,1fr)" } }, cmpCard, struct));
}
const shortQ = (q) => (/^\d{2}\.\dQ$/.test(q) ? q : /^(\d{4})Q(\d)$/.test(q) ? q.replace(/^\d{2}(\d{2})Q(\d)$/, "$1.$2Q") : q);

/* 그때 샀다면 탭 */
async function thenTab(v, r, data) {
  const us_ = isUS(r);
  const [mk, um, strat] = await Promise.all([get("market.json"), get("us_market.json"), get(us_ ? "us_strategy.json" : "strategy.json")]);
  const ixName = us_ ? "S&P 500" : r.m === "KOSDAQ" ? "코스닥" : "코스피";
  const ix = us_ ? um?.index?.["S&P 500"] : mk?.index?.[r.m === "KOSDAQ" ? "KOSDAQ" : "KOSPI"];
  const st = UI.get(`then.${r.c}`, null) || { date: "", amt: us_ ? 10000 : 10000000, cmp: "" };
  const D = data.d, C = data.c, N = D.length;
  const ago = (days) => { const d = new Date(D[N - 1]); d.setDate(d.getDate() - days); return d.toISOString().slice(0, 10); };
  if (!st.date || st.date < D[0]) st.date = ago(365) < D[0] ? D[0] : ago(365);
  const out = h("div");
  const dateIn = h("input", { type: "date", value: st.date, min: D[0], max: D[N - 1], onchange: (e) => { st.date = e.target.value; draw(); } });
  const amtIn = h("input", { type: "number", value: st.amt, inputmode: "numeric", style: { width: "160px" }, onchange: (e) => { st.amt = +e.target.value || st.amt; draw(); } });
  const cmpIn = h("input", { placeholder: "비교할 종목 코드·티커", value: st.cmp, style: { width: "180px" }, onchange: (e) => { st.cmp = e.target.value.trim().toUpperCase(); draw(); } });
  const presets = [["1개월 전", 30], ["3개월 전", 91], ["6개월 전", 182], ["연초", null], ["1년 전", 365], ["3년 전", 1095]];
  const won = (x) => (us_ ? `$${fmt(x, 0)}` : x >= 1e8 ? `${fmt(x / 1e8, 2)}억원` : `${fmt(x / 1e4)}만원`);
  async function draw() {
    UI.set(`then.${r.c}`, st);
    const i0 = Math.max(0, D.findIndex((d) => d >= st.date));
    const buy = C[i0], now = C[N - 1], amt = st.amt;
    const val = amt * now / buy, ret = (now / buy - 1) * 100;
    let pk = i0; for (let i = i0; i < N; i++) if (C[i] > C[pk]) pk = i;
    let mdd = 0, mddI = i0, run = C[i0], runI = i0, mddPeak = i0;
    for (let i = i0; i < N; i++) { if (C[i] > run) { run = C[i]; runI = i; } const d = C[i] / run - 1; if (d < mdd) { mdd = d; mddI = i; mddPeak = runI; } }
    const fromPeak = (now / C[pk] - 1) * 100;
    // 지수
    let ixRet = null, ixLine = null;
    if (ix?.d?.length) {
      const j0 = ix.d.findIndex((d) => d >= D[i0]);
      if (j0 >= 0) { ixRet = (ix.v[ix.v.length - 1] / ix.v[j0] - 1) * 100; const map = {}; ix.d.forEach((d, j) => (map[d] = ix.v[j])); let last = ix.v[j0]; ixLine = D.slice(i0).map((d) => (last = map[d] ?? last) / ix.v[j0] * 100); }
    }
    // 비교 종목
    let cmpLine = null, cmpName = "";
    if (st.cmp) {
      const { by } = await allStocks();
      const cr = by[st.cmp];
      const cd = cr ? await loadBars(cr.c) : null;
      if (cd) { cmpName = cr.n; const map = {}; cd.d.forEach((d, j) => (map[d] = cd.c[j])); const b0 = cd.c[Math.max(0, cd.d.findIndex((d) => d >= D[i0]))]; let last = b0; cmpLine = D.slice(i0).map((d) => (last = map[d] ?? last) / b0 * 100); }
    }
    const line = C.slice(i0).map((x) => x / buy * 100);
    // 나눠 샀다면: 같은 총액을 매달 첫 거래일에 나눠서
    const months = []; let lastM = "";
    for (let i = i0; i < N; i++) { const m = D[i].slice(0, 7); if (m !== lastM) { months.push(i); lastM = m; } }
    const per = amt / months.length; const shares = months.reduce((p, i) => p + per / C[i], 0);
    const dca = shares * now, dcaRet = (dca / amt - 1) * 100;
    // 비슷한 상황
    const bk = (strat?.similar?.buckets || []).find((b) => isNum(r.hi52) && r.hi52 <= b.hi && r.hi52 > b.lo);
    const W = 760, H = 240, all = [...line, ...(ixLine || []), ...(cmpLine || [])].filter(isNum);
    const lo = Math.min(...all, 100), hi = Math.max(...all, 100);
    const X = (i, n) => (n > 1 ? i / (n - 1) * W : 0), Y = (x) => 8 + (1 - (x - lo) / (hi - lo || 1)) * (H - 16);
    const path = (a) => "M" + a.map((x, i) => `${X(i, a.length).toFixed(1)},${Y(x).toFixed(1)}`).join(" L");
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", style: "width:100%;height:280px;margin-top:8px;display:block;overflow:visible", role: "img",
      "aria-label": `산 날을 100으로 놓은 비교. ${r.n} ${fmt(line[line.length - 1])}${ixLine ? `, ${ixName} ${fmt(ixLine[ixLine.length - 1])}` : ""}` });
    svg.append(svgEl("line", { x1: 0, x2: W, y1: Y(100).toFixed(1), y2: Y(100).toFixed(1), stroke: "var(--line)", "stroke-dasharray": "4 4", "vector-effect": "non-scaling-stroke" }));
    if (cmpLine) svg.append(svgEl("path", { d: path(cmpLine), fill: "none", stroke: "var(--warn)", "stroke-width": 1.5, "vector-effect": "non-scaling-stroke" }));
    if (ixLine) svg.append(svgEl("path", { d: path(ixLine), fill: "none", stroke: "var(--text-3)", "stroke-width": 1.5, "stroke-dasharray": "5 4", "vector-effect": "non-scaling-stroke" }));
    svg.append(svgEl("path", { d: path(line), fill: "none", stroke: "var(--series)", "stroke-width": 2.5, "vector-effect": "non-scaling-stroke" }));
    const big = (l, val_, sub, cls = "") => h("div", { class: "bigbox" }, h("span", { class: "lbl" }, l), h("b", { class: `num ${cls}` }, val_), h("span", { class: "lbl" }, sub));
    const pxF = (x) => priceFmt(r, x) + (us_ ? "" : "원");
    out.replaceChildren(
      h("p", { class: "tw-result" }, `${D[i0].slice(0, 4)}년 ${+D[i0].slice(5, 7)}월 ${+D[i0].slice(8)}일에 ${won(amt)}어치 샀다면, 지금 `, h("b", { class: `num ${sgn(ret)}` }, won(val)), "이에요."),
      h("p", { style: { margin: 0, color: "var(--text-2)" } }, isNum(ixRet) ? `같은 기간 ${ixName}에 넣었다면 ${won(amt * (1 + ixRet / 100))}. ` : "",
        pk !== N - 1 && fromPeak < -10 ? ["다만 ", `${md(D[pk])} 고점에서 지금까지 `, h("b", { class: "num down" }, pct(fromPeak, 1)), "를 견뎌야 했어요."] : ""),
      h("div", { class: "grid g4", style: { marginTop: "16px", gap: "10px" } },
        big("지금 평가금액", won(val), `${pct(ret, 1)} · ${pxF(buy)} → ${pxF(now)}`, sgn(ret)),
        big(`${ixName}였다면`, isNum(ixRet) ? won(amt * (1 + ixRet / 100)) : "–", isNum(ixRet) ? pct(ixRet, 1) : ""),
        big("가장 많았을 때", won(amt * C[pk] / buy), `${D[pk]} · ${pxF(C[pk])}`),
        big("보유 중 최대 하락", pct(mdd * 100, 1), `${md(D[mddPeak])} 고점 → ${md(D[mddI])}`, "down")),
      h("div", { class: "legend2" }, h("span", {}, h("i", { style: { background: "var(--series)" } }), r.n),
        ixLine ? h("span", {}, h("i", { style: { borderTop: "2px dashed var(--text-3)", height: 0 } }), ixName) : null,
        cmpLine ? h("span", {}, h("i", { style: { background: "var(--warn)" } }), cmpName) : null,
        h("span", { style: { marginLeft: "auto" } }, cmpIn)),
      svg,
      h("div", { class: "lbl", style: { display: "flex", justifyContent: "space-between" } }, h("span", {}, `${D[i0]} 매수 (=100)`), h("span", {}, D[N - 1])),
      h("div", { class: "grid g2", style: { marginTop: "16px" } },
        h("div", { class: "card inner" }, h("b", { style: { fontSize: "16px" } }, "나눠 샀다면?"),
          h("p", { class: "lbl", style: { margin: "4px 0 12px" } }, `같은 ${won(amt)}을 매달 첫 거래일에 ${months.length}번 나눠서 vs 처음에 한 번에`),
          h("div", { class: "grid g2", style: { gap: "10px" } }, big("매달 나눠서", won(dca), pct(dcaRet, 1), sgn(dcaRet)), big("한 번에", won(val), pct(ret, 1), sgn(ret))),
          h("p", { class: "hint" }, dcaRet < ret ? "앞에서 많이 오른 종목은 나눠 살수록 비싼 가격에 더 많이 사게 돼요." : "중간에 빠졌다 오른 종목은 나눠 산 쪽이 평균 단가가 낮아져요.")),
        h("div", { class: "card inner" }, h("b", { style: { fontSize: "16px" } }, "비슷한 상황에서는?"),
          bk ? [
            h("p", { class: "lbl", style: { margin: "4px 0 12px" } }, `지금처럼 52주 고점에서 ${-bk.hi}~${-bk.lo}% 빠져 있던 ${us_ ? "종목" : "거래대금 10억 이상 종목"} ${fmt(bk.n)}건의 60거래일 뒤`),
            h("div", { class: "grid g2", style: { gap: "10px" } }, big("중간값", pct(bk.med60, 1), "절반은 이보다 나빴어요", sgn(bk.med60)), big("오른 비율", `${bk.pos60}%`, `10건 중 ${Math.round(bk.pos60 / 10)}건`)),
            h("p", { class: "hint" }, `하위 10% ${pct(bk.p10, 1)} ~ 상위 10% ${pct(bk.p90, 1)} · ${strat.similar.from?.slice(0, 7)}~${strat.similar.to?.slice(0, 7)} 데이터 · 미래를 보장하지 않아요.`)]
            : h("p", { class: "hint" }, "비교할 과거 표본이 아직 부족해요."))));
  }
  v.append(h("section", { class: "card" },
    h("div", { class: "tw-form" },
      h("label", {}, "산 날짜", dateIn), h("label", {}, `투자 금액 (${us_ ? "$" : "원"})`, amtIn),
      h("div", { class: "tabs" }, presets.map(([l, d]) => h("button", { style: { border: "1px solid var(--line)" }, onclick: () => {
        st.date = d == null ? `${D[N - 1].slice(0, 4)}-01-01` : ago(d); if (st.date < D[0]) st.date = D[0]; dateIn.value = st.date; draw();
      } }, l))),
      h("span", { class: "lbl", style: { marginLeft: "auto" } }, `수정주가 기준 · ${D[0].slice(0, 7)}부터 가능 · 수수료·세금 제외`)),
    out));
  await draw();
}

/* 메모 탭 */
function memoTab(v, r) {
  const key = `dk.memo.${r.c}`;
  const ta = h("textarea", { class: "memo", placeholder: "매수 이유, 지켜볼 지표, 손절·목표 기준 등을 적어 두세요. 이 브라우저에만 저장돼요." });
  ta.value = LS.get(key, "");
  const st = h("span", { class: "lbl" }, "");
  ta.addEventListener("input", () => { LS.set(key, ta.value); st.textContent = "저장됨"; });
  const trades = LS.get("dk.journal", []).filter((t) => t.c === r.c);
  v.append(h("div", { class: "two" },
    h("section", { class: "card" }, h("div", { class: "card-h" }, h("b", {}, "메모"), h("span", { class: "src" }, st)), ta),
    h("section", { class: "card" }, h("b", { style: { fontSize: "16px" } }, "이 종목 매매 기록"),
      trades.length ? trades.map((t) => h("div", { class: "stat" }, h("span", {}, `${t.date} ${t.status === "open" ? "보유" : "매도"}`), h("b", { class: "num" }, `${priceFmt(r, t.entry)} × ${fmt(t.qty)}`)))
        : h("p", { class: "hint" }, "아직 기록이 없어요. '매수 계산' 탭에서 일지에 추가할 수 있어요."),
      h("a", { href: "#journal", style: { display: "inline-block", marginTop: "10px", fontSize: "13px" } }, "매매 일지 열기 →"))));
}
/* ───────── 스크리너 ───────── */
const SCREENS = ["RS 순위", "모멘텀", "실적 가속", "저변동성", "VCP", "예상 진입", "눌림 반전", "초기 전환", "기술 신호", "전략 성적표", "백테스트"];
const SETUP_KINDS = ["예상 진입", "눌림 반전", "초기 전환"];
const SCREEN_DESC = {
  "RS 순위": "시장 전체에서 최근 1년(최근 3개월에 2배 가중) 수익률이 몇 등인지 보여줘요. 다른 전략의 기본 재료예요.",
  "모멘텀": "지난 12개월 동안 많이 오른 종목(최근 1개월 제외)이에요. 상승장에서 가장 꾸준한 전략이지만, 하락장 직후 반등장에서는 크게 깨질 수 있어요.",
  "실적 가속": "영업이익이 1년 전보다 20% 넘게 늘고 매출도 는 흑자 종목이에요. 증가 속도가 직전 분기보다 빨라지면 '가속'이에요.",
  "저변동성": "하루하루 덜 흔들리는 종목이에요. 하락장에서 덜 빠지는 경향이 있어 방어용으로 써요. 상승장에서는 시장보다 덜 오를 수 있어요.",
  "VCP": "강한 종목이 쉬면서 출렁임이 점점 줄어드는 자리(미너비니 변동성 수축 패턴)예요. 피벗 돌파를 기다려요.",
  "예상 진입": "돌파를 기다리지 않고, 고점 바로 아래에서 조용히 좁아진 날 미리 사는 자리예요. 한국 백테스트에서 가장 강했던 진입 방식이에요(승률이 돌파 매수의 두 배).",
  "눌림 반전": "강한 종목이 고점에서 10~25% 밀렸다가 장중 신저가 뒤 위쪽에서 마감한 날이에요. 미국에서 가장 좋았던 진입 방식이에요.",
  "초기 전환": "바닥(1단계)에서 상승(2단계)으로 넘어가는 중인 종목이에요. 가격은 이미 회복했고 느린 이평선 배열만 남았어요.",
  "기술 신호": "볼린저 밴드·MACD·RSI 같은 보조지표 신호 중, 우리 데이터 백테스트에서 실제로 통했던 것만 모았어요. 관심·보유 종목에 뜨면 신호 탐지기가 알려줘요.",
  "전략 성적표": "과거 데이터로 각 전략을 매주 검사해, 그 뒤 수익률을 같은 날 시장 평균과 비교했어요.",
};
const SCORE_NAME = { "RS 순위": "RS 상위", "모멘텀": "모멘텀", "저변동성": "저변동성" };

async function renderScreen(v, params) {
  const mk = params.get("m") || UI.get("sc.m", "국내");
  const kind = SCREENS.includes(params.get("k")) ? params.get("k") : SCREENS.includes(UI.get("sc.k")) ? UI.get("sc.k") : "RS 순위";
  UI.set("sc.m", mk); UI.set("sc.k", kind);
  const us_ = mk === "미국";
  const tsig = await get(us_ ? "us_signals.json" : "signals.json");
  const [st, d, vcp, rg, su] = await Promise.all([get(us_ ? "us_stocks.json" : "stocks.json"), get(us_ ? "us_strategy.json" : "strategy.json"), get(us_ ? "us_vcp.json" : "vcp.json"), get(us_ ? "us_regime.json" : "regime.json"), get(us_ ? "us_setups.json" : "setups.json")]);
  const best = bestNow(d?.score);
  const fit = rg && isNum(rg.score) ? (rg.score >= 60 ? ["모멘텀", "VCP"] : rg.score >= 40 ? ["모멘텀", "실적 가속"] : ["저변동성"]) : [];
  const counts = { "RS 순위": st?.rows?.length, "모멘텀": d?.momentum?.length, "실적 가속": (d?.accel || []).filter((x) => x.accel).length,
    "저변동성": d?.lowvol?.length, "VCP": vcp?.rows?.length,
    "예상 진입": su?.anticip?.filter((x) => x.tier === "확인").length, "눌림 반전": su?.pullback?.length, "초기 전환": su?.early_total, "기술 신호": tsig?.rows?.length };
  const BEST_SETUP = us_ ? "눌림 반전" : "예상 진입";
  const scoreOf = (k) => (d?.score?.rows || []).find((x) => x.name === (SCORE_NAME[k] || k));
  const pick = (k) => { UI.set("sc.k", k); location.hash = `#screen?k=${k}&m=${mk}`; };
  v.append(pageHead("종목 고르기", `방법을 고르면 오늘 조건에 맞는 종목을 보여줘요.${rg && isNum(rg.score) ? ` 지금은 ${GUIDE(rg.score)[1]}이에요.` : ""}`,
    seg(["국내", "미국"], mk, (x) => { UI.set("sc.m", x); location.hash = `#screen?k=${kind}&m=${x}`; })));
  v.append(h("div", { class: "scards" }, SCREENS.map((k) => {
    if (k === "백테스트") return h("button", { class: `scard${k === kind ? " on" : ""}`, style: { border: "1px dashed var(--line)", background: k === kind ? "var(--surface)" : "transparent" }, onclick: () => pick(k) },
      h("span", { class: "t" }, h("b", {}, "백테스트 →")), h("span", { class: "lbl" }, "조건 바꿔 보기"));
    if (k === "전략 성적표") return h("button", { class: `scard${k === kind ? " on" : ""}`, style: { border: "1px dashed var(--line)", background: k === kind ? "var(--surface)" : "transparent" }, onclick: () => pick(k) },
      h("span", { class: "t" }, h("b", {}, "전략 성적표 →")), h("span", { class: "lbl" }, "6개 전략 비교"));
    const sc = scoreOf(k);
    const badge = k === BEST_SETUP ? h("span", { class: "pill good", style: { fontSize: "10.5px", padding: "2px 6px" } }, "백테스트 1위") : fit.includes(k) ? h("span", { class: "pill good", style: { fontSize: "10.5px", padding: "2px 6px" } }, "지금 장에 맞음") : best && SCORE_NAME[k] === best.name ? h("span", { class: "pill", style: { fontSize: "10.5px", padding: "2px 6px" } }, "최근 1위") : null;
    return h("button", { class: `scard${k === kind ? " on" : ""}`, "aria-pressed": k === kind ? "true" : "false", onclick: () => pick(k) },
      h("span", { class: "t" }, h("b", {}, k), badge),
      SCREEN_STYLE[k] ? h("span", { class: "lbl sc-style" }, SCREEN_STYLE[k]) : null,
      h("span", { class: "b" }, h("span", { class: "lbl" }, h("b", { class: "num", style: { color: "var(--text)" } }, isNum(counts[k]) ? fmt(counts[k]) : "–"), "종목"),
        sc && isNum(sc.ex20_recent) ? h("span", { class: `num ${sgn(sc.ex20_recent)}`, style: { fontSize: "13px", fontWeight: 600 } }, `최근 ${sc.ex20_recent > 0 ? "+" : ""}${fmt(sc.ex20_recent, 1)}%p`) : h("span", { class: "lbl" }, "성적 집계 전")));
  })));
  const body = h("section", { class: "card", style: { marginTop: "16px" } });
  v.append(body);
  const sc = scoreOf(kind);
  body.append(h("div", { class: "sdesc" }, h("p", {}, SCREEN_STYLE[kind] ? h("b", {}, `${SCREEN_STYLE[kind]} · `) : null, SCREEN_DESC[kind]),
    sc ? h("div", { class: "perf" },
      h("div", {}, h("div", { class: "lbl" }, "과거 60일 초과"), h("b", { class: `num ${sgn(sc.ex60)}` }, `${sc.ex60 > 0 ? "+" : ""}${fmt(sc.ex60, 1)}%p`)),
      h("div", {}, h("div", { class: "lbl" }, "최근 3개월"), h("b", { class: `num ${sgn(sc.ex20_recent)}` }, `${sc.ex20_recent > 0 ? "+" : ""}${fmt(sc.ex20_recent, 1)}%p`)),
      h("div", {}, h("div", { class: "lbl" }, "시장을 이긴 회차"), h("b", { class: "num" }, `${sc.win}%`))) : null));
  const liqTxt = us_ ? "S&P 500 + 나스닥 100" : "20일 평균 거래대금 10억원 이상 종목";
  if (kind === "전략 성적표") return renderScorecard(body, d?.score, us_, liqTxt);
  if (kind === "백테스트") { body.querySelector(".sdesc")?.remove(); return backtestBody(body, us_); }
  if (kind === "VCP") return vcpBody(body, vcp, us_);
  if (SETUP_KINDS.includes(kind)) return setupBody(body, su, kind, us_);
  if (kind === "기술 신호") return techSignalBody(body, tsig, us_);
  if (kind === "RS 순위") return rsBody(body, st, us_, params);
  return strategyBody(body, d, kind, us_, liqTxt);
}

function strategyBody(v, d, kind, us_, liqTxt) {
  if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없어요. 다음 수집 후 채워져요."));
  const trendCol = { k: "trend", t: "추세", f: (x) => (x.trend ? h("span", { class: "ok", style: { fontWeight: 600 } }, "상승") : h("span", { class: "muted" }, "–")) };
  const common = [nameCol, { k: "s", t: "업종", l: true }, { k: "p", t: "현재가", f: (x) => priceFmt(x) }, pctCol("r1d", "오늘")];
  const tail = [{ k: "rs", t: "RS", f: (x) => rsBadge(x.rs) }, pctCol("hi52", "52주 고점비"), { k: "per", t: "PER", f: (x) => (isNum(x.per) ? fmt(x.per, 1) : "–") }, { k: "cap", t: "시총", f: (x) => capFmt(x) }];
  let rows, cols, note = "";
  if (kind === "모멘텀") {
    rows = d.momentum || [];
    cols = [...common, pctCol("mom", "12-1개월"), trendCol, { k: "vol", t: "변동성(연)", f: (x) => (isNum(x.vol) ? `${fmt(x.vol, 0)}%` : "–") }, ...tail];
  } else if (kind === "저변동성") {
    rows = d.lowvol || [];
    cols = [...common, { k: "vol", t: "변동성(연)", f: (x) => `${fmt(x.vol, 1)}%` }, pctCol("mom", "12-1개월"), trendCol, ...tail];
  } else {
    const accelOnly = UI.get("sc.acc", true);
    rows = (d.accel || []).filter((x) => !accelOnly || x.accel);
    const yo = (k, t) => ({ k, t, f: (x) => (isNum(x[k]) ? pct(x[k], 0) : "–"), cls: (x) => sgn(x[k]) });
    cols = [nameCol, { k: "s", t: "업종", l: true }, { k: "q", t: "분기", l: true }, yo("op_yoy", "영업이익 YoY"), yo("op_yoy_prev", "직전 분기"), yo("op_yoy_prev2", "2분기 전"), pctCol("rev_yoy", "매출 YoY"),
      { k: "opm", t: "영업이익률", f: (x) => (isNum(x.opm) ? `${fmt(x.opm, 1)}%` : "–") },
      { k: "accel", t: "가속", f: (x) => (x.accel ? h("span", { class: "pill good" }, "가속") : h("span", { class: "muted" }, "–")) }, ...tail];
    note = `${us_ ? "Yahoo Finance 분기 실적(최근 5~6분기)이라 직전 분기 비교가 비어 있는 종목이 많아요." : "OpenDART 분기 실적(연결 우선)."} 일회성 이익일 수 있으니 공시를 확인하세요.`;
    v.append(h("div", { class: "filters" }, seg(["가속만", "전체"], accelOnly ? "가속만" : "전체", (x) => { UI.set("sc.acc", x === "가속만"); route(); })));
  }
  v.append(rows.length ? table(rows, cols, { sortKey: null }) : h("div", { class: "empty" }, "조건을 만족하는 종목이 없어요."),
    h("p", { class: "hint" }, `${fmt(rows.length)}종목 · ${liqTxt} · 기준일 ${d.asof}${note ? " · " + note : ""}`));
}

function vcpBody(v, d, us_) {
  if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없어요."));
  const r = d.rules || {};
  const tier = UI.get("sc.vt", "전체");
  const hide4 = UI.get(us_ ? "sc.v4" : "sc.v4k", !!us_);   // 4단계 이상: 미국은 성과가 나빠 기본 숨김, 한국은 오히려 나쁘지 않아 표시
  const rows = d.rows.filter((x) => (tier === "전체" || (x.tier || "확인") === tier) && !(hide4 && x.grade === "주의"));
  const n4 = d.rows.filter((x) => x.grade === "주의").length;
  const GR = { A: ["good", "A"], B: ["", "B"], C: ["off", "C"], 주의: ["def", "4단계+"] };
  const fn = d.funnel ? Object.entries(d.funnel) : [];
  const nT = (x) => x.tier || "확인";
  v.append(
    fn.length ? h("div", { class: "funnel" }, fn.map(([k, n], i) => h("span", {}, i ? h("i", {}, "→") : null, h("b", { class: "num" }, fmt(n)), " ", k))) : null,
    h("div", { class: "filters", style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" } },
      seg(["전체", "확인", "관찰"], tier, (x) => { UI.set("sc.vt", x); route(); }),
      n4 ? h("label", { class: "lbl", style: { display: "flex", gap: "6px", alignItems: "center" } },
        h("input", { type: "checkbox", checked: hide4 ? true : null, onchange: (e) => { UI.set(us_ ? "sc.v4" : "sc.v4k", e.target.checked); route(); } }), `4단계 이상 숨기기 (${n4}개)`) : null),
    guideBox("이렇게 써요 · VCP", [
      ["수축 찾기:", `고점에서 ${r.start ?? 4}% 넘게 빠지면 수축이 시작되고, 그 하락폭의 ${Math.round((r.recover ?? 0.9) * 100)}%를 되돌리면 수축이 끝나요. 끝에서부터 앞 수축이 더 깊은 동안만 이어 붙여요(예: 25% → 12% → 5%).`],
      ["고르기:", "등급 A(2~3번 수축 + 마지막 수축 6% 이하 + 베이스 8주 이상)부터 봐요. '확인'은 거래대금까지 말라 있는 종목이에요."],
      ["사기:", "마지막 수축의 고점(피벗)을 넘는 날 사거나, 피벗 바로 아래 조용한 날 미리 사요('예상 진입' 화면과 함께 보세요)."],
      ["손절:", "마지막 수축의 저점 아래 또는 매수가 −5~7% 고정. 한 번에 계좌의 1%만 위험에 둬요(손절 −7%면 비중 약 14%)."],
      ["4단계 이상:", us_ ? "미국에서는 수축이 4번 이상인 종목의 성과가 가장 나빠 기본으로 숨겨요." : "한국에서는 수축이 4번 이상이어도 성과가 나쁘지 않아 그대로 보여줘요. 분석글의 주장과 달랐던 부분이에요."],
    ], "2022~26 백테스트: 분석글의 수축 판정(4%·90% 규칙)이 이전 지그재그 판정보다 성과가 좋아 바꿨어요. VCP는 수익을 키우기보다 손절을 짧게 잡게 해 주는 패턴이고, 승률 40% 안팎이라 6연패도 흔해요."),
    rows.length ? table(rows, [nameCol,
      { k: "grade", t: "등급", l: true, f: (x) => (x.grade ? h("span", { class: `pill ${GR[x.grade][0]}`, title: (x.good || []).join(" · ") || "해당 없음" }, GR[x.grade][1]) : "–") },
      { k: "tier", t: "단계", l: true, f: (x) => h("span", { class: `pill ${nT(x) === "확인" ? "good" : "mid"}` }, nT(x)) },
      { k: "s", t: "업종", l: true }, { k: "p", t: "현재가", f: (x) => priceFmt(x) }, { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) },
      { k: "depths", t: "조정 폭 (T)", l: true, f: (x) => h("span", { class: "num" }, x.depths.map((y) => `${y}%`).join(" → "), h("small", { class: "muted" }, ` ${x.depths.length}T`)) },
      { k: "base", t: "베이스", f: (x) => (isNum(x.base) ? `${Math.round(x.base / 5)}주` : "–") },
      { k: "dry", t: "거래대금 변화", f: (x) => pct(x.dry, 0) },
      { k: "pivot", t: "피벗", f: (x) => priceFmt(x, x.pivot) },
      { k: "to_pivot", t: "피벗까지", f: (x) => (x.to_pivot < 0 ? h("span", { class: "up" }, `돌파 ${fmt(-x.to_pivot, 1)}%`) : `${fmt(x.to_pivot, 1)}% 남음`) },
      { k: "cap", t: "시총", f: (x) => capFmt(x) }], { sortKey: null }) : h("div", { class: "empty" }, "조건을 만족하는 종목이 없어요."),
    h("details", { class: "more" }, h("summary", {}, `조건 보기 · 기준일 ${d.asof}`),
      h("ul", { class: "method" },
        h("li", {}, `추세: 종가 > 50일 > 150일 > 200일선, 200일선이 한 달 전보다 높음 · RS ${r.rs_min} 이상 · 52주 고점 대비 ${r.from_high}% 이내${r.min_val20 ? ` · 20일 평균 거래대금 ${r.min_val20}억원 이상` : ""}`),
        h("li", {}, `수축: 최근 ${r.base_max ?? 130}거래일 고가·저가에서 고점 대비 ${r.start ?? 4}% 하락 → 수축 시작, 하락폭 ${Math.round((r.recover ?? 0.9) * 100)}% 되돌림 → 수축 끝. 끝에서부터 차례로 얕아진 수축 2번 이상, 첫 수축 ${r.first_max ?? 50}% 이하`),
        h("li", {}, `베이스: 첫 수축이 시작된 고점에서 ${r.base_min ?? 15}거래일 이상`),
        h("li", {}, `확인: 마지막 조정 ${r.last_max}% 이하 + 최근 10일 거래대금이 50일 평균의 ${Math.round(r.dryup * 100)}% 이하 + 피벗 아래 ${r.pivot_below ?? 12}% ~ 위 ${r.pivot_above ?? 5}% · 관찰: 하나가 덜 된 종목`),
        h("li", {}, "등급: A = 2~3단계 + 마지막 수축 6% 이하 + 베이스 8주 이상 모두 충족, B = 둘, C = 하나 이하, 4단계+ = 수축이 4번 이상(미국 백테스트에서 성과가 가장 나빴던 구간). 표의 등급에 마우스를 올리면 충족한 항목이 보여요"),
        h("li", {}, "기계적인 근사라 실제 판단 전에는 차트로 꼭 확인하세요"))));
}

function rsBody(v, st, us_, params, sortKey = "rs") {
  if (!st) return v.append(h("div", { class: "empty" }, "데이터가 아직 없어요."));
  const key = us_ ? "sc.fu" : "sc.fk";
  const s = UI.get(key, { q: "", m: "전체", sec: "전체", min: 0, cap: 0 });
  if (params.get("q")) s.q = params.get("q");
  if (params.get("sec")) s.sec = params.get("sec");
  const secs = ["전체", ...new Set(st.rows.map((r) => r.s))].sort();
  const caps = us_ ? [[0, "시총 전체"], [100, "$10B 이상"], [500, "$50B 이상"], [2000, "$200B 이상"]] : [[0, "시총 전체"], [1000, "1,000억 이상"], [5000, "5,000억 이상"], [10000, "1조 이상"]];
  const out = h("div");
  const apply = () => {
    UI.set(key, s);
    const q = s.q.trim().toLowerCase();
    const rows = st.rows.filter((r) => (!q || r.n.toLowerCase().includes(q) || r.c.toLowerCase().includes(q))
      && (s.m === "전체" || r.m === s.m) && (s.sec === "전체" || r.s === s.sec) && (!s.min || (r.rs ?? 0) >= s.min) && (!s.cap || (r.cap ?? 0) >= s.cap));
    out.replaceChildren(table(rows, [nameCol, ...(us_ ? [] : [{ k: "m", t: "시장", l: true }]), { k: "s", t: "업종", l: true },
      { k: "p", t: "현재가", f: (r) => priceFmt(r) }, pctCol("r1d", "오늘"), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) },
      { k: "rs_chg", t: "RS 1주", f: (r) => (isNum(r.rs_chg) ? `${r.rs_chg > 0 ? "+" : ""}${fmt(r.rs_chg)}` : "–"), cls: (r) => sgn(r.rs_chg) },
      pctCol("r3m", "3개월"), pctCol("hi52", "52주 고점비"), pctCol("ma200", "200일선 이격"),
      { k: "per", t: "PER", f: (r) => (isNum(r.per) ? fmt(r.per, 1) : "–") }, { k: "cap", t: "시총", f: (r) => capFmt(r) }], { sortKey }),
    h("p", { class: "hint" }, `${fmt(rows.length)}종목 중 상위 300개 · 열 이름을 누르면 정렬 · RS = 최근 3개월에 2배 가중한 1년 수익률의 백분위`));
  };
  const sel = (opts, k2) => h("select", { onchange: (e) => { s[k2] = e.target.value; apply(); } }, opts.map((o) => h("option", { selected: s[k2] === o ? true : null }, o)));
  v.append(h("div", { class: "filters" },
    h("input", { placeholder: us_ ? "종목명·티커" : "종목명·코드", value: s.q, oninput: (e) => { s.q = e.target.value; apply(); } }),
    us_ ? null : sel(["전체", "KOSPI", "KOSDAQ"], "m"), sel(secs, "sec"),
    h("select", { onchange: (e) => { s.min = +e.target.value; apply(); } }, [0, 70, 80, 90].map((x) => h("option", { value: x, selected: s.min === x ? true : null }, x ? `RS ${x} 이상` : "RS 전체"))),
    h("select", { onchange: (e) => { s.cap = +e.target.value; apply(); } }, caps.map(([x, l]) => h("option", { value: x, selected: s.cap === x ? true : null }, l)))), out);
  apply();
}

/* ───────── 진입 자리 (예상 진입 · 눌림 반전 · 초기 전환) · 와인스타인 단계 · 과열 ───────── */
/** "이렇게 써요" 설명 상자: 번호 단계 + 근거 한 줄 */
function guideBox(title, steps, foot = "") {
  return h("div", { class: "guide" }, h("b", {}, title),
    h("ol", {}, steps.map((s) => h("li", {}, Array.isArray(s) ? [h("b", {}, s[0]), " ", s[1]] : s))),
    foot ? h("small", { class: "muted" }, foot) : null);
}
const STAGES = {
  1: ["1단계 · 바닥", "", "주가가 150일선 아래에 있고 선이 평평해진 구간이에요. 하락은 멈췄지만 아직 힘이 없어요. 사기보다는 2단계로 넘어갈 종목을 미리 골라 두는 구간이에요."],
  2: ["2단계 · 상승", "good", "주가가 150일선 위에 있고 선이 뚜렷하게 오르는(20일 동안 +2% 넘게) 구간이에요. 와인스타인이 '사는 구간'이라고 한 곳이에요."],
  3: ["3단계 · 천정", "mid", "주가는 150일선 위지만 선이 평평해진 구간이에요. 오르던 힘이 빠지고 파는 사람이 늘어나는 자리라, 새로 사기보다 보유 비중을 줄일 때예요."],
  4: ["4단계 · 하락", "def", "주가가 150일선 아래이고 선이 내려가는(20일 동안 −2% 넘게) 구간이에요. 사지 않는 구간이에요."],
};
// 2022~26 백테스트: 단계별 다음 20일 평균 수익 · 오를 확률 (전 종목)
const STAGE_BT = { KR: { 1: [-1.0, 42.6], 2: [-0.5, 41.1], 3: [-1.5, 37.6], 4: [-0.9, 43.1] }, US: { 1: [1.9, 58.3], 2: [1.5, 55.0], 3: [0.7, 53.1], 4: [1.7, 55.1] } };
const stgPill = (g) => (STAGES[g] ? h("span", { class: `pill ${STAGES[g][1]}`, title: STAGES[g][2] }, STAGES[g][0].replace(" · ", " ")) : h("span", { class: "muted" }, "–"));
/** 일봉 종가로 와인스타인 단계: 150일선 위/아래 + 150일선 20일 기울기 ±2% */
function stageOf(c) {
  const n = c.length, m = sma(c, 150), mp = sma(c, 150, n - 20), m60 = sma(c, 150, n - 60);
  if (!isNum(m) || !isNum(mp)) return null;
  const slope = (m / mp - 1) * 100, above = c[n - 1] > m;
  const g = above ? (slope > 2 ? 2 : 3) : (slope < -2 ? 4 : 1);
  return { g, slope, gap: (c[n - 1] / m - 1) * 100, ma: m, turn: g === 3 && isNum(m60) && m60 > m };   // turn: 150일선이 석 달 전보다 낮음 → 바닥에서 막 올라옴
}
/** 한국 과열 점검 (일봉): 거래대금 폭발 · 200일선 이격 · 돌파 시도 뒤 윗꼬리 · 상승일 거래 쏠림 */
function heatOf(data, accQ80) {
  const c = data.c, a = data.a || [], hi = data.h || c, lo = data.l || c, n = c.length;
  const avg = (arr) => { const x = arr.filter(isNum); return x.length ? x.reduce((p, q) => p + q, 0) / x.length : null; };
  let vm = null;
  for (let i = Math.max(51, n - 5); i < n; i++) { const b = avg(a.slice(i - 50, i)); if (isNum(a[i]) && b > 0) vm = Math.max(vm ?? 0, a[i] / b); }
  const m200 = sma(c, 200), ext = isNum(m200) ? c[n - 1] / m200 : null;
  let wick = false;
  for (let i = Math.max(21, n - 3); i < n; i++) {
    const h20 = Math.max(...hi.slice(i - 20, i).filter(isNum)), rg = hi[i] - lo[i];
    if (isNum(hi[i]) && hi[i] > h20 && rg > 0 && (c[i] - lo[i]) / rg < 0.5) wick = true;
  }
  let up = 0, dn = 0;
  for (let i = Math.max(1, n - 50); i < n; i++) { if (!isNum(a[i])) continue; if (c[i] > c[i - 1]) up += a[i]; else if (c[i] < c[i - 1]) dn += a[i]; }
  const acc = dn > 0 ? up / dn : null;
  return [
    ["거래대금 폭발", isNum(vm) && vm >= 5, isNum(vm) ? `최근 5일 중 가장 많은 날이 50일 평균의 ${fmt(vm, 1)}배 (5배 이상이면 경고)` : "데이터 없음"],
    ["상승일 거래 쏠림", isNum(acc) && isNum(accQ80) && acc >= accQ80, isNum(acc) ? `50일 동안 오른 날 거래대금이 내린 날의 ${fmt(acc, 2)}배${isNum(accQ80) ? ` (상위 20% 기준 ${fmt(accQ80, 2)}배)` : ""}` : "데이터 없음"],
    ["200일선에서 너무 멀어짐", isNum(ext) && ext >= 1.5, isNum(ext) ? `200일선 대비 ${pct((ext - 1) * 100, 0)} (+50% 이상이면 경고)` : "200일 이상 데이터가 필요해요"],
    ["돌파 시도 뒤 윗꼬리", wick, wick ? "최근 3일 안에 20일 고점을 넘었다가 봉의 아래쪽 절반에서 마감한 날이 있어요" : "최근 3일 안에 없음"],
  ];
}
/** 종목 페이지: 와인스타인 단계(1~4단계 설명) + 한국 과열 점검 */
async function stageCard(r, data) {
  const us_ = isUS(r);
  const s = stageOf(data.c);
  const k = h("section", { class: "card stage-card" });
  k.append(h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } }, h("b", { style: { fontSize: "16px" } }, "추세 단계 (와인스타인)"), s ? stgPill(s.g) : null));
  if (!s) return k.append(h("p", { class: "lbl" }, "150일선을 계산하려면 170거래일 이상 데이터가 필요해요.")), k;
  const bt = STAGE_BT[us_ ? "US" : "KR"];
  k.append(
    h("p", { class: "lbl", style: { margin: "6px 0 10px" } }, `종가가 150일선 ${pct(s.gap, 1)} · 150일선 20일 기울기 ${pct(s.slope, 1)}`),
    h("ol", { class: "stage-steps" }, [1, 2, 3, 4].map((g) => h("li", { class: g === s.g ? "on" : null },
      h("div", { class: "st-h" }, h("b", {}, STAGES[g][0]), h("span", { class: "num lbl" }, `20일 뒤 평균 ${pct(bt[g][0], 1)} · 오를 확률 ${fmt(bt[g][1], 0)}%`)),
      h("p", {}, STAGES[g][2])))),
    s.g === 3 ? h("p", { class: "hint warn" }, s.turn ? "3단계로 나오지만 150일선이 석 달 전보다 낮아요. 바닥(1단계)에서 막 올라온 1→2단계 전환일 수 있으니 선이 다시 오르기 시작하는지 지켜보세요."
      : "3단계는 한국·미국 모두 네 단계 중 다음 20일 성과가 가장 나빴어요. 새로 사기보다 보유 중이면 손절선을 올리거나 비중을 줄이는 쪽을 검토하세요.") : null,
    h("p", { class: "lbl", style: { margin: "8px 0 0" } }, `수익 숫자는 2022~26년 ${us_ ? "S&P 500·나스닥 100" : "국내 전 종목"} 백테스트예요. ${us_ ? "미국은 강세장이라 모든 단계가 플러스였고, 1단계가 가장 좋았어요." : "한국은 2단계라고 특별히 좋지 않았어요. 2단계 여부는 참고만 하고 '3단계 피하기'에 쓰세요."}`));
  if (!us_) {
    const su = await get("setups.json");
    const hs = heatOf(data, su?.acc_q80);
    const n = hs.filter((x) => x[1]).length;
    k.append(h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "16px" } }, h("b", { style: { fontSize: "15px" } }, "과열 점검"),
      h("span", { class: `pill ${n ? "off" : "good"}` }, n ? `${n}개 해당` : "과열 없음")),
    h("ul", { class: "checklist heat-list" }, hs.map(([t, on, d]) => h("li", {}, h("span", { class: `pill ${on ? "off" : ""}`, style: { minWidth: "44px", textAlign: "center", alignSelf: "flex-start" } }, on ? "경고" : "없음"),
      h("div", {}, h("b", {}, t), h("div", { class: "lbl", style: { marginTop: "2px" } }, d))))),
    h("p", { class: "lbl", style: { margin: "6px 0 0" } }, "한국에서는 거래량이 터지거나 이미 많이 오른 종목의 다음 60일 성과가 가장 나빴어요(상승일 거래 쏠림 상위 20%: 60일 뒤 평균 −4.5%). 미국과 반대라 한국에만 표시해요."));
  }
  return k;
}

const SETUP_BT = {
  "예상 진입": { KR: "한국 60일 평균 +3.1% · 승률 35% (돌파 매수 +1.6% · 18%)", US: "미국 60일 평균 +2.4% · 승률 48% (돌파 매수 +4.0% · 44%)" },
  "눌림 반전": { KR: "한국 60일 평균 +1.7% · 승률 20% (무작위 +1.1%)", US: "미국 60일 평균 +6.7% · 승률 38%, 네 가지 진입 방식 중 가장 좋았어요" },
  "초기 전환": { KR: "템플릿 8개를 다 채운 종목과 돌파 성과가 비슷하거나 나았어요(200일선 상승 중일 때만)", US: "템플릿 8개를 다 채운 종목과 돌파 성과가 비슷하거나 나았어요(200일선 상승 중일 때만)" },
};
const SETUP_GUIDE = {
  "예상 진입": [
    ["찾기:", "추세 템플릿을 통과한 강한 종목 중 20일 고점 5% 안에서 최근 5일 고저 범위가 6% 이하로 좁아진 종목이에요."],
    ["기다리기:", "'확인'은 오늘 거래대금이 50일 평균보다 적은 조용한 날이에요. '관찰'은 범위가 6~8%이거나 오늘 거래가 많아 하루 이틀 더 지켜볼 종목이에요."],
    ["사기:", "돌파를 기다리지 않고 조용한 날 미리 사요. 돌파 당일 추격보다 싸게 사고 손절을 짧게 잡을 수 있어요."],
    ["손절:", "최근 5일 저가 아래에 둬요(표의 '손절'). 보통 2~6%라 비중을 크게 가져가도 계좌 위험은 1% 안팎이에요."],
    ["피하기:", "과열 표시(거래 폭발·윗꼬리 등)가 붙은 종목은 순서가 뒤로 밀려 있어요. 한국에서 이런 종목은 성과가 나빴어요."],
  ],
  "눌림 반전": [
    ["찾기:", "200일선 위, 50일선이 200일선 위, RS 70 이상인 강한 종목이 52주 고점 대비 −10~25%까지 밀린 상태예요."],
    ["신호:", "5일 신저가를 찍고도 그날 봉의 위쪽 30% 안에서 마감한 날(장중 반전)이에요. 최근 5거래일 신호를 보여줘요."],
    ["사기:", "신호 다음 날 신호일 고가를 넘으면 사요. 신호일 저가를 깼거나 신호일 고가보다 5% 넘게 달아난 종목은 목록에서 빠져요."],
    ["손절:", "신호일 저가 아래예요. 다시 저가를 깨면 반전 실패로 보고 바로 정리해요."],
    ["시장:", "미국 강세장에서 가장 잘 통했어요. 한국은 효과가 작아 참고용이에요."],
  ],
  "초기 전환": [
    ["찾기:", "가격 조건(50·150·200일선 위, 52주 저점 +25% 이상, 고점 −25% 안, RS 70 이상)은 됐는데 느린 이평선 배열만 덜 된 종목이에요."],
    ["조건:", "200일선이 한 달 전보다 높아야 해요. 200일선이 내려가는 중이면 성과가 나빠서 뺐어요."],
    ["단계:", "1단계 바닥에서 2단계로 넘어가는 종목이라 150일선이 아직 평평해 '3단계'로 표시되는 경우가 많아요. 이 목록에서는 경고가 아니에요."],
    ["사기:", "'오늘 돌파'(20일 고점을 거래대금 늘며 넘음) 표시가 붙은 종목을 먼저 봐요. 나머지는 관심 종목에 넣고 돌파를 기다려요."],
    ["손절:", "돌파일 저가나 매수가 −7~8% 중 가까운 쪽이에요."],
  ],
};
function setupBody(v, su, kind, us_) {
  if (!su) return v.append(h("div", { class: "empty" }, "데이터가 아직 없어요. 다음 장 마감 수집 후 채워져요."));
  const key = kind === "예상 진입" ? "anticip" : kind === "눌림 반전" ? "pullback" : "early";
  const all = su[key] || [];
  const r = su.rules || {};
  const tier = UI.get("sc.at", "전체");
  const noHeat = !us_ && UI.get("sc.nh", false);
  let rows = all.filter((x) => !(noHeat && x.heat?.length));
  if (key === "anticip") rows = rows.filter((x) => tier === "전체" || x.tier === tier);
  const nHeat = all.filter((x) => x.heat?.length).length;
  const heatCol = { k: "heat", t: "과열", l: true, f: (x) => (x.heat?.length ? h("span", { class: "pill off", title: x.heat.join(" · ") }, x.heat.length === 1 ? x.heat[0] : `${x.heat.length}개`) : h("span", { class: "muted" }, "–")) };
  const stop = { k: "stop_pct", t: "손절", f: (x) => h("span", {}, priceFmt(x, x.stop), h("small", { class: "muted" }, ` ${fmt(x.stop_pct, 1)}%`)) };
  const stg = { k: "stg", t: "추세 단계", l: true, f: (x) => stgPill(x.stg) };
  const common = [nameCol, { k: "s", t: "업종", l: true }, { k: "p", t: "현재가", f: (x) => priceFmt(x) }, pctCol("r1d", "오늘"), { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) }];
  let cols;
  if (key === "anticip") cols = [nameCol, { k: "tier", t: "상태", l: true, f: (x) => h("span", { class: `pill ${x.tier === "확인" ? "good" : "mid"}`, title: x.miss.length ? `덜 된 조건: ${x.miss.join(", ")}` : "" }, x.tier) }, ...common.slice(1),
    { k: "rng5", t: "5일 범위", f: (x) => `${fmt(x.rng5, 1)}%` }, { k: "vq", t: "오늘 거래", f: (x) => (isNum(x.vq) ? `평균의 ${x.vq}%` : "–") },
    { k: "to_pivot", t: "20일 고점까지", f: (x) => h("span", {}, priceFmt(x, x.pivot), h("small", { class: "muted" }, ` ${fmt(x.to_pivot, 1)}%`)) }, stop, stg, ...(us_ ? [] : [heatCol]), { k: "cap", t: "시총", f: (x) => capFmt(x) }];
  else if (key === "pullback") cols = [nameCol, { k: "ago", t: "신호", l: true, f: (x) => h("span", { class: `pill ${x.ago === 0 ? "good" : ""}` }, x.ago === 0 ? "오늘" : `${x.ago}일 전`) }, ...common.slice(1),
    pctCol("dd", "고점 대비"), { k: "clv", t: "종가 위치", f: (x) => `${Math.round(x.clv * 100)}%` }, pctCol("ma50", "50일선 대비"), stop, stg, ...(us_ ? [] : [heatCol]), { k: "cap", t: "시총", f: (x) => capFmt(x) }];
  else cols = [nameCol, { k: "brk", t: "오늘", l: true, f: (x) => (x.brk ? h("span", { class: "pill good" }, "오늘 돌파") : h("span", { class: "muted" }, "대기")) }, ...common.slice(1),
    { k: "need", t: "남은 조건", l: true, f: (x) => h("span", { class: "lbl" }, x.need.join(" · ")) }, pctCol("ma200", "200일선 대비"), pctCol("hi52", "52주 고점비"), stg, ...(us_ ? [] : [heatCol]), { k: "cap", t: "시총", f: (x) => capFmt(x) }];
  v.append(
    guideBox(`이렇게 써요 · ${kind}`, SETUP_GUIDE[kind], `백테스트(2022~26): ${SETUP_BT[kind][us_ ? "US" : "KR"]}. 손절 −8%, 60일 보유 기준.`),
    h("div", { class: "filters", style: { display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" } },
      key === "anticip" ? seg(["전체", "확인", "관찰"], tier, (x) => { UI.set("sc.at", x); route(); }) : null,
      !us_ && nHeat ? h("label", { class: "lbl", style: { display: "flex", gap: "6px", alignItems: "center" } },
        h("input", { type: "checkbox", checked: noHeat ? true : null, onchange: (e) => { UI.set("sc.nh", e.target.checked); route(); } }), `과열 종목 빼기 (${nHeat}개)`) : null),
    rows.length ? table(rows, cols, { sortKey: null }) : h("div", { class: "empty" }, "오늘은 조건에 맞는 종목이 없어요. 이런 자리는 매일 나오지 않아요."),
    h("p", { class: "hint" }, `${fmt(rows.length)}종목${key === "early" && su.early_total > rows.length ? ` (전체 ${su.early_total}개 중 RS 순 상위)` : ""} · 템플릿 통과 ${fmt(su.tt)}종목 · ${us_ ? "S&P 500 + 나스닥 100" : `20일 평균 거래대금 ${r.min_val20 || 10}억원 이상 ${fmt(su.universe)}종목`} · 기준일 ${su.asof} · 기계적인 근사라 차트로 꼭 확인하세요`));
}

/** 매매 일지: 보유 종목 매도 가이드 (한국 20일선 · 미국 50일선 추적, +2R이면 본전 손절) */
async function sellGuideCard(open, px, onApply) {
  const k = card("매도 가이드", "보유 종목마다 지금 지킬 규칙", "종가 기준");
  const bars = await Promise.all(open.map((t) => loadBars(t.c).catch(() => null)));
  const ST = { sell: ["def", "매도"], check: ["off", "매도 검토"], be: ["good", "본전으로"], trail: ["", "추적 중"], hold: ["", "유지"] };
  const rows = open.map((t, i) => {
    const b = bars[i], us_ = (px[t.c]?.m || t.m) === "US", N = us_ ? 50 : 20;
    const p = isNum(px[t.c]?.p) ? px[t.c].p : b?.c?.at(-1) ?? t.entry;
    const risk = t.entry - (t.stop0 ?? t.stop);
    const from = b ? b.d.findIndex((d) => d >= t.date) : -1;
    const hs = b && from >= 0 ? (b.h || b.c).slice(from).filter(isNum) : [];
    const maxP = Math.max(p, ...hs);
    const R = risk > 0 ? (p - t.entry) / risk : null, maxR = risk > 0 ? (maxP - t.entry) / risk : null;
    const ma = b ? sma(b.c, N) : null;
    let st = "hold", why = "처음 정한 손절가를 지키는 단계예요. +1R이 되면 이평선 추적을 시작해요.", sug = t.stop;
    if (p <= t.stop) { st = "sell"; why = "종가가 손절가 아래예요. 계획대로 정리하세요."; }
    else if (isNum(maxR) && maxR >= 1 && isNum(ma) && p < ma) { st = "check"; why = `+1R을 넘긴 뒤 종가가 ${N}일선(${priceFmt({ ...t, m: us_ ? "US" : t.m }, ma)}) 아래로 마감했어요. 추적 규칙상 매도 차례예요.`; }
    else if (isNum(maxR) && maxR >= 2 && t.stop < t.entry) { st = "be"; sug = t.entry; why = `최고 +${fmt(maxR, 1)}R까지 갔어요. 손절가를 매수가로 올려 이 매매를 '지지 않는 매매'로 만드세요.`; }
    else if (isNum(maxR) && maxR >= 1) { st = "trail"; why = `종가가 ${N}일선 아래로 마감하면 팔아요. 지금 ${N}일선 대비 ${pct((p / ma - 1) * 100, 1)}.`; }
    return { ...t, m: us_ ? "US" : px[t.c]?.m || t.m, n: px[t.c]?.n || t.n, p, R, maxR, ma, N, st, why, sug };
  });
  k.body.append(
    guideBox("매도 규칙 (백테스트 근거)", [
      ["손절:", "종가가 매수 때 정한 손절가 아래면 예외 없이 판다."],
      ["추적 시작:", "+1R(손절 폭만큼 이익)을 넘으면 한국은 20일선, 미국은 50일선 아래로 종가 마감할 때 판다."],
      ["본전 손절:", "+2R을 한 번이라도 넘으면 손절가를 매수가로 올린다. 이 뒤로는 져도 0R이에요."],
      ["예외 없음:", "규칙이 매도라고 하면 '조금만 더'를 하지 않는다. 일지의 '손절 지연' 실수가 여기서 생겨요."],
    ], "2022~26 청산 규칙 비교에서 한국은 20일선 추적이 가장 좋았고, 미국은 강세장이라 200일선까지 오래 들고 간 쪽이 가장 좋았어요. 미국은 하락장 대비로 50일선을 기본으로 둬요."),
    table(rows, [nameCol,
      { k: "R", t: "지금", f: (x) => (isNum(x.R) ? `${x.R > 0 ? "+" : ""}${fmt(x.R, 2)}R` : "–"), cls: (x) => sgn(x.R) },
      { k: "maxR", t: "최고", f: (x) => (isNum(x.maxR) ? `${x.maxR > 0 ? "+" : ""}${fmt(x.maxR, 1)}R` : "–") },
      { k: "ma", t: "추적선", f: (x) => (isNum(x.ma) ? h("span", {}, `${x.N}일선 `, priceFmt(x, x.ma)) : "–") },
      { k: "stop", t: "손절가", f: (x) => (x.sug !== x.stop ? h("span", {}, priceFmt(x, x.stop), " → ", h("b", {}, priceFmt(x, x.sug))) : priceFmt(x, x.stop)) },
      { k: "st", t: "지금 할 일", l: true, f: (x) => h("span", { class: `pill ${ST[x.st][0]}` }, ST[x.st][1]) },
      { k: "why", t: "이유", l: true, f: (x) => h("span", { class: "lbl why" }, x.why) },
      { k: "id", t: "", f: (x) => (x.st === "be" ? h("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); onApply(x.id, x.sug); } }, "본전으로 올리기") : null) }], { sortKey: null }));
  return k.el;
}
const PLAN_Q = [
  ["why", "왜 사나?", "어떤 자리인지(예상 진입·돌파·눌림 반전·초기 전환), 무엇이 좋아 보였는지"],
  ["wrong", "어디서 틀렸다고 인정하나?", "손절가와 그 근거 (5일 저가, 신호일 저가, 50일선 등)"],
  ["sell", "어떻게 팔 건가?", "추적선(20일·50일선), +2R 본전 이동, 목표가"],
  ["mkt", "시장은 지금 어떤가?", "국면 점수, 지수 추세, 주도 업종"],
];
const STYLES = ["단기 (며칠)", "스윙 (2~8주)", "포지션 (몇 달)"];
const STYLE_DESC = "단기: 며칠 안에 끝내는 매매(예상 진입·돌파 직후 탄력) · 스윙: 몇 주 추세를 타는 매매(20일선 추적) · 포지션: 몇 달 보유(50일·200일선 추적)";
/** 네 질문 입력칸 (obj에 바로 저장, onSave가 있으면 바뀔 때마다 호출) */
function planFields(obj, onSave) {
  return h("div", { class: "plan-q" }, PLAN_Q.map(([k, q, ph]) => h("label", {}, h("span", {}, q),
    h("textarea", { rows: 2, placeholder: ph, onclick: (e) => e.stopPropagation(), oninput: (e) => { obj[k] = e.target.value; }, onchange: () => onSave && onSave() }, obj[k] || ""))));
}

/* ───────── 시황 페이지 ───────── */
async function renderBrief(v, params) {
  const d = await get("briefs.json");
  const list = d?.briefs || [];
  v.append(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, "시황"), h("p", { class: "page-sub" }, "매일 아침 07:50, 저녁 17:50에 시황 봇이 쓰는 한미 증시 요약이에요.")),
    h("a", { class: "btn primary", href: tgLink(), target: "_blank", rel: "noopener", style: { minHeight: "44px" } }, "텔레그램으로 받아보기 ↗")));
  if (!list.length) return v.append(h("div", { class: "card empty" }, "아직 올라온 시황이 없어요. 첫 시황이 발송되면 여기에 쌓여요."));
  const f = UI.get("bf.f", "전체");
  const shown = list.filter((b) => f === "전체" || (f === "아침" ? b.mode === "am" : b.mode === "pm"));
  const id = params.get("id") && list.some((b) => b.id === params.get("id")) ? params.get("id") : (shown[0] || list[0]).id;
  const i = list.findIndex((b) => b.id === id), b = list[i];
  const older = list[i + 1], newer = list[i - 1];
  v.append(h("div", { class: "brief-grid" },
    h("aside", { class: "card", style: { padding: "12px" } },
      h("div", { style: { marginBottom: "8px" } }, seg(["전체", "아침", "저녁"], f, (x) => { UI.set("bf.f", x); route(); })),
      h("div", { class: "blist" }, shown.map((x, j) => h("a", { href: `#brief?id=${x.id}`, class: x.id === id ? "on" : null },
        h("span", { class: "pill", style: { fontSize: "11px", padding: "2px 7px" } }, x.mode === "am" ? "아침" : "저녁"), h("span", { class: "num" }, briefDay(x)),
        j === 0 && f === "전체" ? h("span", { class: "lbl", style: { marginLeft: "auto" } }, "최신") : null))),
      h("p", { class: "lbl", style: { margin: "10px 4px 2px" } }, "최근 60편까지 보관")),
    h("article", { class: "card read" },
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, h("span", { class: "pill" }, b.label),
        h("span", { class: "lbl" }, `${b.date.slice(0, 4)}년 ${+b.date.slice(5, 7)}월 ${+b.date.slice(8)}일 ${(b.sent_at || "").slice(11, 16)} 발송`)),
      h("h2", {}, b.text.split("\n")[0].replace(/^\S+\s/, "").replace(/[[\]]/g, "")),
      briefView(briefLines(b.text)),
      h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: "18px", paddingTop: "14px", borderTop: "1px solid var(--line)", fontSize: "14px" } },
        older ? h("a", { href: `#brief?id=${older.id}` }, `← ${briefDay(older)} ${older.mode === "am" ? "아침" : "저녁"}`) : h("span"),
        newer ? h("a", { href: `#brief?id=${newer.id}` }, `${briefDay(newer)} ${newer.mode === "am" ? "아침" : "저녁"} →`) : h("span", { class: "lbl" }, "가장 최근 글")))));
}
function renderScorecard(v, sc, us_, liqTxt) {
  if (!sc || !sc.rows) return v.append(h("div", { class: "empty" }, "성적표를 계산할 만큼 데이터가 쌓이지 않았습니다."));
  const best = bestNow(sc);
  const link = { "모멘텀": "모멘텀", "저변동성": "저변동성" };
  v.append(h("div", {},
    h("div", { class: "lbl", style: { display: "flex", gap: "12px", flexWrap: "wrap", marginBottom: "8px" } }, h("span", {}, `${sc.from} ~ ${sc.to} · ${sc.checks}회 검사 · ${liqTxt}`),
      h("span", {}, `같은 기간 시장 평균 60일 수익률 ${pct(sc.base60, 1)}`)),
    table(sc.rows, [
      { k: "name", t: "전략", l: true, f: (x) => h("span", {}, link[x.name] ? h("a", { href: "#screen", onclick: (e) => { e.preventDefault(); UI.set("sc.k", link[x.name]); location.hash = `#screen?k=${link[x.name]}`; } }, x.name) : x.name,
        best && best.name === x.name ? h("span", { class: "pill good", style: { marginLeft: "6px" } }, "최근 1위") : null) },
      { k: "desc", t: "조건", l: true, f: (x) => h("span", { class: "muted" }, x.desc) },
      { k: "ex60", t: "60일 초과수익", f: (x) => `${x.ex60 > 0 ? "+" : ""}${fmt(x.ex60, 2)}%p`, cls: (x) => sgn(x.ex60) },
      { k: "win", t: "시장을 이긴 회차", f: (x) => `${x.win}%` },
      { k: "hit", t: "종목 적중률", f: (x) => `${x.hit}%` },
      { k: "ex20_recent", t: `최근 20일 초과 (${md(sc.recent_from)}~)`, f: (x) => (isNum(x.ex20_recent) ? `${x.ex20_recent > 0 ? "+" : ""}${fmt(x.ex20_recent, 2)}%p` : "–"), cls: (x) => sgn(x.ex20_recent) },
      { k: "series", t: "회차별 60일 초과수익", l: true, f: (x) => h("span", { class: "ml-spark" }, svgBars(x.series)) },
      { k: "n", t: "평균 종목 수" }], { sortKey: null }),
    h("ul", { class: "method" },
      h("li", {}, "5거래일마다 그날 조건에 맞는 종목을 모두 같은 비중으로 샀다고 보고, 20·60거래일 뒤 수익률에서 같은 날 전체 종목 평균을 뺀 값입니다. 거래비용은 빼지 않았습니다."),
      h("li", {}, "시장을 이긴 회차: 검사한 날 중 그 전략의 평균이 시장 평균보다 높았던 비율. 종목 적중률: 고른 종목 중 시장 평균보다 오른 종목의 비율."),
      h("li", {}, us_ ? "미국은 현재 S&P 500·나스닥 100 구성종목으로만 계산해, 중간에 빠진 종목이 없는 만큼 결과가 실제보다 좋게 나올 수 있습니다." : "국내는 쌓인 가격 이력이 아직 짧아 기간이 늘수록 결과가 바뀔 수 있습니다."),
      h("li", {}, "과거 결과는 미래를 보장하지 않으며 투자 권유가 아닙니다."))));
}
/** 회차별 초과수익 막대 (SVG, 0 기준 위/아래) */
function svgBars(vals) {
  const w = 120, hh = 22, n = vals.length || 1, m = Math.max(1, ...vals.map((x) => Math.abs(x)));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hh}`); svg.setAttribute("width", w); svg.setAttribute("height", hh); svg.setAttribute("aria-hidden", "true");
  const bw = w / n;
  vals.forEach((x, i) => {
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    const ht = Math.max(0.5, Math.abs(x) / m * (hh / 2 - 1));
    r.setAttribute("x", i * bw + 0.3); r.setAttribute("width", Math.max(0.6, bw - 0.6));
    r.setAttribute("y", x >= 0 ? hh / 2 - ht : hh / 2); r.setAttribute("height", ht);
    r.setAttribute("fill", x >= 0 ? css("--up") : css("--down"));
    svg.append(r);
  });
  return svg;
}

/* ───────── 매크로: 목록 + 큰 차트 하나 ───────── */
/* ───────── 경제·시장 일정 (TradingView·Investing 경제 캘린더 참고) ───────── */
const WD = ["일", "월", "화", "수", "목", "금", "토"];
/** cal = calendar.json. days: 오늘부터 며칠까지, compact: 오른쪽 레일용 (중요도 2 이상, 최대 5건) */
function calendarCard(cal, { days = 30, compact = false } = {}) {
  const now = new Date(Date.now() + 9 * 3600e3);             // 한국 날짜
  const today = now.toISOString().slice(0, 10);
  const until = new Date(now.getTime() + days * 864e5).toISOString().slice(0, 10);
  let ev = (cal?.events || []).filter((e) => e.d >= today && e.d <= until);
  if (compact) ev = ev.filter((e) => e.imp >= 2).slice(0, 5);
  if (!ev.length) return null;
  const dLabel = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)} (${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]})${d === today ? " · 오늘" : ""}`;
  // 월간 지표(날짜가 1일)는 몇 월 값인지 붙이고, 매일 나오는 금리는 값만
  const prevTxt = (p) => (p ? `직전 ${fmt(p.v, p.unit === "천명" ? 0 : p.unit === "%" ? 2 : 1)}${p.unit}${p.d.endsWith("-01") ? ` (${+p.d.slice(5, 7)}월)` : ""}` : "");
  const byDay = {};
  for (const e of ev) (byDay[e.d] ||= []).push(e);
  const body = h("div", { class: "cal" });
  for (const [d, list] of Object.entries(byDay)) {
    body.append(h("div", { class: "cal-day" }, dLabel(d)));
    for (const e of list) body.append(h("div", { class: `cal-row imp${e.imp}`, title: e.src || "" },
      h("span", { class: "cal-t mono" }, e.t || ""),
      h("span", { class: "cal-n" }, h("span", { class: "cal-r" }, e.region), e.name),
      compact ? null : h("span", { class: "cal-p lbl" }, prevTxt(e.prev)),
      h("span", { class: "cal-i", "aria-label": `중요도 ${e.imp}` }, "●".repeat(e.imp))));
  }
  const head = compact
    ? h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "6px" } }, h("h2", {}, "다가오는 일정"), h("a", { class: "lbl", href: "#macro" }, "전체 보기"))
    : h("div", { class: "card-h" }, h("b", {}, "경제·시장 일정"), h("span", { class: "src" }, `앞으로 ${days}일 · 한국 시각 · 미국 FRED 발표 일정, 국내는 규칙 계산`));
  return h("section", { class: "card" }, head, body);
}
const SPANS = { "1개월": 31, "3개월": 92, "6개월": 183, "1년": 366, "3년": 1100 };
async function renderMacro(v) {
  const mc = await get("macro.json");
  if (!mc || !Object.keys(mc).length) return v.append(h("div", { class: "empty" }, "매크로 데이터가 없습니다."));
  const span = UI.get("mc.span", "1년");
  const names = Object.keys(mc);
  const sel = names.includes(UI.get("mc.sel")) ? UI.get("mc.sel") : names[0];
  v.append(pageHead("매크로", "국내 · 미국 금리, 물가·고용, 금융여건", seg(Object.keys(SPANS), span, (p) => { UI.set("mc.span", p); route(); })));
  const ORDER = ["국내", "미국 금리", "미국 물가·고용", "미국 금융여건"];
  const groups = {};
  for (const [name, s] of Object.entries(mc)) (groups[s.group || (s.src === "FRED" ? "미국 금융여건" : "국내")] ||= []).push([name, s]);
  const stat = (s) => {
    const c = cut(s, SPANS[span]);
    if (c.v.length < 2) return null;
    const last = c.v[c.v.length - 1], first = c.v[0];
    const isRate = s.unit === "%" || s.unit === "%p";
    const d = isRate ? 2 : Math.abs(last) >= 100 ? 0 : 2;
    const ch = isRate ? last - first : first ? (last / first - 1) * 100 : null;
    if (s.unit === "천명") { const dv = last - first; return { c, last, d, isRate, ch: dv, txt: `${dv > 0 ? "+" : ""}${fmt(dv)}` }; }
    return { c, last, d, isRate, ch, txt: isRate ? `${ch > 0 ? "+" : ""}${(ch * 100).toFixed(0)}bp` : pct(ch, 1) };
  };
  const unitTxt = (s) => (["%", "%p", "원", "$", "천명", "건"].includes(s.unit) ? s.unit : "");
  const listEl = h("div", { class: "macro-list" });
  for (const gname of [...ORDER, ...Object.keys(groups).filter((x) => !ORDER.includes(x))]) {
    if (!groups[gname]) continue;
    listEl.append(h("div", { class: "ml-group" }, gname));
    for (const [name, s] of groups[gname]) {
      const st = stat(s);
      if (!st) continue;
      const sp = h("span", { class: "ml-spark" }, svgSpark(st.c.v));
      listEl.append(h("button", { class: `ml-row ${name === sel ? "on" : ""}`, onclick: () => { UI.set("mc.sel", name); route(); } },
        h("span", { class: "ml-name" }, name), sp,
        h("span", { class: "ml-val mono" }, `${fmt(st.last, st.d)}${unitTxt(s)}`),
        h("span", { class: `ml-chg mono ${sgn(st.ch)}` }, st.txt)));
    }
  }
  const s = mc[sel], st = stat(s);
  const big = card(sel, st ? `${fmt(st.last, st.d)}${unitTxt(s)} · ${span} ${st.txt}` : "", s.src);
  const el = h("div", { class: "chart", style: { height: "360px" } });
  big.body.append(el);
  const calCard = calendarCard(await get("calendar.json"), { days: 30 });
  if (calCard) { calCard.style.marginBottom = "16px"; v.append(calCard); }
  v.append(h("div", { class: "macro-wrap" }, h("div", { class: "card macro-side" }, listEl), h("div", { class: "macro-main" }, big.el)));
  if (st) requestAnimationFrame(() => lineChart(el, st.c, { unit: st.isRate ? s.unit : "", digits: st.d }));
}
/** 목록용 아주 작은 선 그래프 (SVG) */
function svgSpark(vals) {
  const w = 64, hgt = 20, lo = Math.min(...vals), hi = Math.max(...vals), r = hi - lo || 1;
  const step = Math.max(1, Math.floor(vals.length / 60));
  const pts = vals.filter((_, i) => i % step === 0 || i === vals.length - 1).map((x, i, a) => `${(i / (a.length - 1)) * w},${hgt - ((x - lo) / r) * hgt}`).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${hgt}`); svg.setAttribute("width", w); svg.setAttribute("height", hgt); svg.setAttribute("aria-hidden", "true");
  const pl = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  pl.setAttribute("points", pts); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", "currentColor"); pl.setAttribute("stroke-width", "1.3");
  svg.append(pl);
  return svg;
}

/* ───────── 매수 수량 계산 (position sizer) ───────── */
async function positionSizer(v, r, data) {
  const us_ = isUS(r);
  const rg = await get(us_ ? "us_regime.json" : "regime.json");
  const cfg = LS.get(`dk.ps.${us_ ? "us" : "kr"}`, { acct: us_ ? 10000 : 10000000, risk: 1, cap: 25 });
  const lows = (data.l || data.c).slice(-10).filter(isNum);
  const low10 = lows.length ? Math.min(...lows) : null;
  const ma50 = data.c.length >= 50 ? data.c.slice(-50).reduce((a, b) => a + b, 0) / 50 : null;
  const st = { entry: r.p, stop: Math.round(r.p * 0.93 * (us_ ? 100 : 1)) / (us_ ? 100 : 1) };
  const plan = { tag: "", style: "" };
  const dg = us_ ? 2 : 0;
  const num = (val, on, step = "any") => h("input", { type: "number", step, value: val, inputmode: "decimal", oninput: (e) => on(parseFloat(e.target.value)) });
  const out = h("div", { class: "ps-out" });
  const stopIn = num(st.stop, (x) => { st.stop = x; calc(); });
  const field = (label, input, hint = "") => h("label", { class: "ps-f" }, h("span", {}, label), input, hint && h("small", {}, hint));
  const presets = [["-5%", st.entry * 0.95], ["-7%", st.entry * 0.93], ["-8%", st.entry * 0.92],
    ...(isNum(low10) && low10 < st.entry ? [["10일 저가", low10 * 0.995]] : []), ...(isNum(ma50) && ma50 < st.entry ? [["50일선", ma50 * 0.99]] : [])];
  function calc() {
    LS.set(`dk.ps.${us_ ? "us" : "kr"}`, cfg);
    const { entry, stop } = st;
    if (!(entry > 0) || !(stop > 0) || stop >= entry || !(cfg.acct > 0)) return out.replaceChildren(h("div", { class: "hint" }, "손절가는 매수가보다 낮아야 합니다."));
    const riskAmt = cfg.acct * cfg.risk / 100, per = entry - stop;
    let qty = Math.floor(riskAmt / per);
    const capQty = Math.floor(cfg.acct * cfg.cap / 100 / entry);
    const capped = qty > capQty;
    if (capped) qty = capQty;
    const amt = qty * entry, money = (x) => (us_ ? `$${fmt(x, 0)}` : `${fmt(x)}원`);
    const ex = rg?.exposure?.range;
    out.replaceChildren(
      h("div", { class: "facts-row" },
        fact("매수 수량", `${fmt(qty)}주`, capped ? `종목당 최대 ${cfg.cap}%로 제한됨` : ""),
        fact("매수 금액", money(amt), `계좌의 ${fmt(amt / cfg.acct * 100, 1)}%`),
        fact("손절 폭", `-${fmt(per / entry * 100, 1)}%`, `${priceFmt(r, stop)}에서 손절`, "down"),
        fact("손절 시 손실", money(qty * per), `계좌의 -${fmt(qty * per / cfg.acct * 100, 2)}%`, "down"),
        fact("목표 2R · 3R", `${fmt(entry + 2 * per, dg)} · ${fmt(entry + 3 * per, dg)}`, `+${fmt(2 * per / entry * 100, 1)}% · +${fmt(3 * per / entry * 100, 1)}%`, "up")),
      per / entry > 0.08 ? h("p", { class: "hint warn" }, `손절 폭이 ${fmt(per / entry * 100, 1)}%로 넓습니다. 미너비니·오닐은 7~8% 이내를 권합니다. 손절가를 올리거나 수량을 줄이세요.`) : null,
      ex ? h("p", { class: "hint" }, `시장 국면 ${rg.exposure.label}: 전체 주식 비중 ${ex[0]}~${ex[1]}% 권장. 이 종목까지 합친 비중이 이 범위를 넘지 않게 조절하세요.`) : null,
      h("div", { style: { marginTop: "12px" } }, h("button", { class: "btn primary", onclick: (e) => {
        addTrade({ c: r.c, n: r.n, m: r.m, entry, stop, qty, date: today(), target: entry + 2 * per, note: "", ...plan });
        e.currentTarget.textContent = "일지에 추가됨 ✓";
      } }, "매매 일지에 추가")));
  }
  const k = card("매수 수량 계산", "손절 기준 위험 관리", "이 브라우저에만 저장");
  k.body.append(
    h("div", { class: "ps-grid" },
      field(`계좌 금액 (${us_ ? "$" : "원"})`, num(cfg.acct, (x) => { cfg.acct = x; calc(); })),
      field("1회 최대 손실 (%)", num(cfg.risk, (x) => { cfg.risk = x; calc(); }, "0.1"), "보통 0.5~2%"),
      field("종목당 최대 비중 (%)", num(cfg.cap, (x) => { cfg.cap = x; calc(); }, "1")),
      field("매수가", num(st.entry, (x) => { st.entry = x; calc(); }), "기본값: 현재가"),
      field("손절가", stopIn, h("span", { class: "ps-pre" }, presets.map(([l, x]) => h("button", { type: "button", onclick: (e) => {
        e.preventDefault(); st.stop = us_ ? Math.round(x * 100) / 100 : Math.round(x); stopIn.value = st.stop; calc(); } }, l))))),
    h("details", { class: "plan-item", style: { marginTop: "14px" } },
      h("summary", {}, h("b", {}, "사기 전에 네 질문 답하기"), h("span", { class: "lbl" }, " · 일지에 함께 저장돼요")),
      h("div", { class: "plan-sel" },
        h("label", {}, h("span", {}, "진입 자리"), h("select", { onchange: (e) => { plan.tag = e.target.value; } }, ["", ...TAGS].map((o) => h("option", { value: o }, o || "—")))),
        h("label", {}, h("span", {}, "스타일"), h("select", { onchange: (e) => { plan.style = e.target.value; } }, ["", ...STYLES].map((o) => h("option", { value: o }, o || "—"))))),
      h("p", { class: "lbl", style: { margin: "6px 0 8px" } }, STYLE_DESC),
      planFields(plan)),
    out);
  v.append(k.el);
  calc();
}

/* ───────── 매매 일지 (이 브라우저에만 저장) ───────── */
const JKEY = "dk.journal";
/** 보유 종목 위험 점검: 비중·손절 시 총손실·업종 쏠림·종목 간 상관관계 (시장별 계좌 금액은 '매수 계산'에서 입력한 값) */
async function riskCard(open, px) {
  const k = card("포트폴리오 위험 점검", "보유 종목 기준 · 종가");
  const groups = [["kr", open.filter((t) => (px[t.c]?.m || t.m) !== "US")], ["us", open.filter((t) => (px[t.c]?.m || t.m) === "US")]].filter(([, a]) => a.length);
  const bars = await Promise.all(open.map((t) => loadBars(t.c).catch(() => null)));
  const barOf = Object.fromEntries(open.map((t, i) => [t.id, bars[i]]));
  const cols = h("div", { class: groups.length > 1 ? "grid g2" : "" });
  k.body.append(cols);
  for (const [mk, list] of groups) {
    const box_ = h("div");
    cols.append(box_);
    const us_ = mk === "us";
    const cfg = LS.get(`dk.ps.${mk}`, { acct: us_ ? 10000 : 10000000 });
    const rg = await get(us_ ? "us_regime.json" : "regime.json");
    const money = (x) => (us_ ? `$${fmt(x, 0)}` : `${fmt(x)}원`);
    const pos = list.map((t) => {
      const p = isNum(px[t.c]?.p) ? px[t.c].p : t.entry;
      return { ...t, n: px[t.c]?.n || t.n, s: px[t.c]?.s || "기타", p, val: p * t.qty, risk: Math.max(0, (p - t.stop) * t.qty) };
    });
    const tot = pos.reduce((a, x) => a + x.val, 0), risk = pos.reduce((a, x) => a + x.risk, 0);
    const broke = pos.filter((x) => x.p <= x.stop);
    const w = tot / cfg.acct * 100, rk = risk / cfg.acct * 100;
    const ex = rg?.exposure?.range;
    const big = [...pos].sort((a, b) => b.val - a.val)[0];
    const bySec = {};
    pos.forEach((x) => { bySec[x.s] = (bySec[x.s] || 0) + x.val; });
    const secs = Object.entries(bySec).sort((a, b) => b[1] - a[1]);
    // 상관관계: 최근 60거래일 일간 수익률
    const rets = pos.map((x) => { const b = barOf[x.id]; if (!b?.c?.length) return null; const c = b.c.slice(-61); return { d: b.d.slice(-60), r: c.slice(1).map((v, i) => v / c[i] - 1) }; });
    const corr = (a, b) => {
      if (!a || !b) return null;
      const m = new Map(a.d.map((d, i) => [d, a.r[i]])); const xs = [], ys = [];
      b.d.forEach((d, i) => { if (m.has(d)) { xs.push(m.get(d)); ys.push(b.r[i]); } });
      if (xs.length < 20) return null;
      const mx = xs.reduce((p, c) => p + c, 0) / xs.length, my = ys.reduce((p, c) => p + c, 0) / ys.length;
      let sxy = 0, sx = 0, sy = 0; xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sx += (x - mx) ** 2; sy += (ys[i] - my) ** 2; });
      return sx && sy ? sxy / Math.sqrt(sx * sy) : null;
    };
    const pairs = [];
    for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) { const c = corr(rets[i], rets[j]); if (isNum(c)) pairs.push([pos[i], pos[j], c]); }
    const avgC = pairs.length ? pairs.reduce((p, x) => p + x[2], 0) / pairs.length : null;
    const hot = pairs.filter((x) => x[2] >= 0.7).sort((a, b) => b[2] - a[2]);

    const checks = [
      [!ex ? "mid" : w <= ex[1] ? "ok" : "no", "주식 비중", `계좌의 ${fmt(w, 0)}% 투자 중${ex ? ` · 지금 국면(${rg.exposure.label}) 권장 ${ex[0]}~${ex[1]}%` : ""}${ex && w > ex[1] ? " → 줄일 차례" : ""}`],
      [broke.length ? "no" : rk <= 6 ? "ok" : rk <= 10 ? "mid" : "no", "손절 시 총손실", `모든 종목이 손절선까지 가면 ${money(risk)} (계좌의 −${fmt(rk, 1)}%) · 보통 6% 이내를 권해요${broke.length ? ` · ${broke.map((x) => x.n).join(", ")}은(는) 이미 손절선 아래예요` : ""}`],
      [big.val / cfg.acct * 100 <= 25 ? "ok" : "no", "한 종목 쏠림", `가장 큰 종목 ${big.n} ${fmt(big.val / cfg.acct * 100, 0)}%`],
      [secs[0][1] / tot * 100 <= 50 || pos.length < 3 ? "ok" : "no", "업종 쏠림", `${secs[0][0]} ${fmt(secs[0][1] / tot * 100, 0)}% (보유 금액 중)`],
      [!isNum(avgC) ? "mid" : avgC < 0.5 ? "ok" : avgC < 0.7 ? "mid" : "no", "종목끼리 같이 움직임",
        !isNum(avgC) ? "2종목 이상, 60일 데이터가 있어야 계산돼요" : `평균 상관계수 ${fmt(avgC, 2)}${hot.length ? ` · 거의 같이 움직이는 쌍: ${hot.slice(0, 3).map(([a, b, c]) => `${a.n}–${b.n} ${fmt(c, 2)}`).join(", ")}` : ""}`],
    ];
    const ST = { ok: ["good", "좋음"], no: ["att", "점검"], mid: ["", "보통"] };
    box_.append(
      groups.length > 1 ? h("h3", { style: { fontSize: "15px", margin: "6px 0 8px" } }, us_ ? "미국" : "국내") : null,
      h("p", { class: "lbl", style: { margin: "0 0 6px" } }, `계좌 ${money(cfg.acct)} 기준 · 계좌 금액은 종목 페이지 '매수 계산'에서 바꿀 수 있어요`),
      h("ul", { class: "checklist" }, checks.map(([st, t, d]) => h("li", {},
        h("span", { class: `pill ${ST[st][0]}`, style: { minWidth: "44px", textAlign: "center" } }, ST[st][1]),
        h("div", {}, h("b", {}, t), h("div", { class: "lbl", style: { marginTop: "2px" } }, d))))),
      h("div", { class: "risk-secs" }, secs.map(([s, v]) => h("div", {}, h("span", {}, s), h("i", { style: { width: `${v / tot * 100}%` } }), h("b", { class: "num" }, `${fmt(v / tot * 100, 0)}%`)))));
  }
  return k.el;
}
const TAGS = ["예상 진입", "VCP", "돌파", "눌림 반전", "초기 전환", "모멘텀", "실적 가속", "저변동성", "기타"];
const MISSES = ["없음", "손절 지연", "추격 매수", "너무 일찍 익절", "계획 없이 매수", "비중 과다", "국면 무시"];
const daysBetween = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 864e5) : null);

/** 마감한 매매 성과 분석: 누적 R, R 분포, 묶음별 성적, 습관 점검 */
function journalStats(closed, rOf, px) {
  const T = closed.map((t) => ({ ...t, n: t.n || px[t.c]?.n || t.c, r: rOf(t, t.exit), hold: daysBetween(t.date, t.exitDate), us: (px[t.c]?.m || t.m) === "US",
    pnl: (t.exit - t.entry) * (t.qty || 0) })).filter((t) => isNum(t.r))
    .sort((a, b) => String(a.exitDate || "").localeCompare(String(b.exitDate || "")) || a.id - b.id);
  if (!T.length) return h("div");
  const sum = (a) => a.reduce((p, c) => p + c, 0), avg = (a) => (a.length ? sum(a) / a.length : null);
  const wins = T.filter((t) => t.r > 0), loss = T.filter((t) => t.r <= 0);
  const wr = wins.length / T.length, aw = avg(wins.map((t) => t.r)) || 0, al = avg(loss.map((t) => t.r)) || 0;
  const expR = wr * aw + (1 - wr) * al;
  // 누적 R · 최대 낙폭 · 최대 연속 손실
  let acc = 0, peak = 0, mdd = 0, streak = 0, maxStreak = 0;
  const curve = T.map((t) => {
    acc += t.r; peak = Math.max(peak, acc); mdd = Math.min(mdd, acc - peak);
    streak = t.r <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak);
    return +acc.toFixed(2);
  });
  const krPnl = sum(T.filter((t) => !t.us).map((t) => t.pnl)), usPnl = sum(T.filter((t) => t.us).map((t) => t.pnl));
  const wrap = h("div");
  wrap.append(secHead("성과 분석", h("span", { class: "lbl" }, `마감 ${T.length}건 기준`)));
  wrap.append(h("div", { class: "card facts-row" },
    fact("1회 기대값", `${expR > 0 ? "+" : ""}${fmt(expR, 2)}R`, expR > 0 ? "매매할수록 이익 쪽" : "지금 방식은 매매할수록 손실", sgn(expR)),
    fact("누적", `${acc > 0 ? "+" : ""}${fmt(acc, 1)}R`,
      [T.some((t) => !t.us) ? `국내 ${krPnl >= 0 ? "+" : ""}${fmt(krPnl)}원` : "", T.some((t) => t.us) ? `미국 ${usPnl >= 0 ? "+" : "-"}$${fmt(Math.abs(usPnl), 0)}` : ""].filter(Boolean).join(" · "), sgn(acc)),
    fact("최대 낙폭", `${fmt(mdd, 1)}R`, "누적 R 고점 대비", mdd < 0 ? "down" : ""),
    fact("최대 연속 손실", `${maxStreak}번`, "이만큼 연달아 져도 버틸 비중인지")));

  const g = h("div", { class: "grid g2", style: { marginTop: "16px" } });
  const k1 = card("누적 R", "매도일 순서");
  const el1 = h("div", { class: "chart", style: { height: "220px" } });
  k1.body.append(el1);
  requestAnimationFrame(() => {
    const o = baseOpt(), col = css("--series");
    mount(el1, { ...o,
      tooltip: { ...o.tooltip, formatter: (p) => { const t = T[p[0].dataIndex]; return `${t.exitDate || ""} ${t.n}<br>이번 ${t.r > 0 ? "+" : ""}${fmt(t.r, 2)}R · 누적 <b>${fmt(p[0].value, 2)}R</b>`; } },
      xAxis: { ...o.xAxis, type: "category", data: T.map((t, i) => i + 1) },
      yAxis: { ...o.yAxis, type: "value", axisLabel: { ...o.yAxis.axisLabel, formatter: (x) => `${x}R` } },
      series: [{ type: "line", data: curve, symbolSize: 7, lineStyle: { width: 2, color: col }, itemStyle: { color: col },
        markLine: { silent: true, symbol: "none", data: [{ yAxis: 0 }], lineStyle: { color: css("--text-3"), type: "dashed" }, label: { show: false } } }] });
  });
  const B = [["−2R 이하", (r) => r <= -2], ["−2~−1R", (r) => r > -2 && r <= -1.05], ["−1~0R", (r) => r > -1.05 && r <= 0],
    ["0~1R", (r) => r > 0 && r <= 1], ["1~2R", (r) => r > 1 && r <= 2], ["2~3R", (r) => r > 2 && r <= 3], ["3R 이상", (r) => r > 3]];
  const cnt = B.map(([, f]) => T.filter((t) => f(t.r)).length);
  const k2 = card("R 분포", "막대 = 매매 건수");
  const el2 = h("div", { class: "chart", style: { height: "220px" } });
  k2.body.append(el2);
  requestAnimationFrame(() => {
    const o = baseOpt();
    mount(el2, { ...o,
      tooltip: { ...o.tooltip, trigger: "item", axisPointer: undefined, formatter: (p) => `${p.name}<br><b>${p.value}건</b>` },
      xAxis: { ...o.xAxis, type: "category", data: B.map((b) => b[0]), axisLabel: { ...o.xAxis.axisLabel, interval: 0, fontSize: 10.5, rotate: el2.clientWidth < 480 ? 40 : 0 } },
      yAxis: { ...o.yAxis, type: "value", minInterval: 1 },
      series: [{ type: "bar", barWidth: "60%", data: cnt.map((n, i) => ({ value: n, itemStyle: { color: i < 3 ? css("--down") : css("--up"), borderRadius: [4, 4, 0, 0] } })),
        label: { show: true, position: "top", color: css("--text-2"), fontSize: 11, formatter: (p) => (p.value ? p.value : "") } }] });
  });
  g.append(k1.el, k2.el);
  wrap.append(g);

  // 묶음별 성적
  const groupBy = (keyFn) => {
    const m = new Map();
    for (const t of T) { const k = keyFn(t); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
    return [...m].map(([k, a]) => ({ k, n: a.length, wr: a.filter((t) => t.r > 0).length / a.length * 100, ar: avg(a.map((t) => t.r)), sr: sum(a.map((t) => t.r)) }));
  };
  const holdKey = (t) => (!isNum(t.hold) ? null : t.hold <= 5 ? "1~5일" : t.hold <= 20 ? "6~20일" : t.hold <= 60 ? "21~60일" : "61일 이상");
  const views = { "전략": (t) => t.tag || "미지정", "스타일": (t) => t.style || "미지정", "보유 기간": holdKey, "실수 유형": (t) => t.miss || "미지정",
    "시장": (t) => (t.us ? "미국" : px[t.c]?.m || "국내"), "업종": (t) => px[t.c]?.s || "기타" };
  const gv = Object.keys(views).includes(UI.get("jr.g")) ? UI.get("jr.g") : "전략";
  const k3 = card("묶음별 성적", "어디서 벌고 어디서 잃는지");
  const body3 = h("div");
  const draw = (x) => body3.replaceChildren(table(groupBy(views[x]), [{ k: "k", t: x, l: true }, { k: "n", t: "건수" },
    { k: "wr", t: "승률", f: (r) => `${fmt(r.wr, 0)}%` },
    { k: "ar", t: "평균 R", f: (r) => `${r.ar > 0 ? "+" : ""}${fmt(r.ar, 2)}R`, cls: (r) => sgn(r.ar) },
    { k: "sr", t: "합계 R", f: (r) => `${r.sr > 0 ? "+" : ""}${fmt(r.sr, 1)}R`, cls: (r) => sgn(r.sr) }], { sortKey: "sr" }));
  const segEl = seg(Object.keys(views), gv, (x) => { UI.set("jr.g", x); segEl.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.textContent === x)); draw(x); });
  k3.body.append(h("div", { class: "toolbar", style: { marginBottom: "10px" } }, segEl), body3);
  draw(gv);

  // 습관 점검
  const hw = avg(wins.map((t) => t.hold).filter(isNum)), hl = avg(loss.map((t) => t.hold).filter(isNum));
  const big = T.filter((t) => t.r < -1.1).length;
  const missTop = groupBy((t) => (t.miss && t.miss !== "없음" ? t.miss : null)).sort((a, b) => b.n - a.n)[0];
  const tagged = T.filter((t) => t.miss).length;
  const checks = [
    [!wins.length || !loss.length ? "mid" : aw >= Math.abs(al) * 1.5 ? "ok" : aw >= Math.abs(al) ? "mid" : "no", "이익을 손실보다 크게",
      `평균 이익 +${fmt(aw, 2)}R vs 평균 손실 ${fmt(al, 2)}R${loss.length && wins.length && aw < Math.abs(al) ? " · 이익을 너무 빨리 확정하고 있어요" : ""}`],
    [!isNum(hw) || !isNum(hl) ? "mid" : hw >= hl ? "ok" : "no", "이긴 종목을 더 오래",
      isNum(hw) && isNum(hl) ? `이긴 매매 평균 ${fmt(hw, 0)}일 · 진 매매 평균 ${fmt(hl, 0)}일 보유${hw < hl ? " · 손실은 끌고 이익은 자르는 패턴" : ""}` : "이긴 매매와 진 매매가 모두 있어야 비교돼요"],
    [big === 0 ? "ok" : big <= T.length * 0.1 ? "mid" : "no", "손절 지키기", `계획한 손실(−1R)보다 크게 잃은 매매 ${big}건 / ${T.length}건`],
    [!tagged ? "mid" : missTop ? "no" : "ok", "가장 잦은 실수",
      missTop ? `${missTop.k} ${missTop.n}번 · 그 매매들의 합계 ${missTop.sr > 0 ? "+" : ""}${fmt(missTop.sr, 1)}R` : tagged ? "기록된 실수가 없어요" : "마감 표의 '실수' 칸을 채우면 패턴이 보여요"],
  ];
  const ST = { ok: ["good", "좋음"], no: ["att", "점검"], mid: ["", "보통"] };
  const k4 = card("습관 점검", "미너비니·오닐식 손익 관리 기준");
  k4.body.append(h("ul", { class: "checklist" }, checks.map(([st, t, d]) => h("li", {},
    h("span", { class: `pill ${ST[st][0]}`, style: { minWidth: "44px", textAlign: "center", alignSelf: "flex-start" } }, ST[st][1]),
    h("div", {}, h("b", {}, t), h("div", { class: "lbl", style: { marginTop: "2px" } }, d))))));
  wrap.append(h("div", { class: "grid g2", style: { marginTop: "16px" } }, k3.el, k4.el));
  return wrap;
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function addTrade(t) { const j = LS.get(JKEY, []); j.push({ id: Date.now(), ...t, status: "open" }); LS.set(JKEY, j); }

async function renderJournal(v) {
  const [kr, us] = await Promise.all([get("stocks.json"), get("us_stocks.json")]);
  const px = Object.fromEntries([...(kr?.rows || []), ...(us?.rows || [])].map((x) => [x.c, x]));
  let j = LS.get(JKEY, []);
  const save = () => { LS.set(JKEY, j); route(); };
  v.append(pageHead("매매 일지", "보유 종목 손절선 점검과 매매 복기 · 데이터는 이 브라우저에만 저장됩니다",
    h("div", { class: "head-tabs" },
      h("button", { class: "ghost", onclick: () => {
        const blob = new Blob([JSON.stringify(j, null, 1)], { type: "application/json" });
        const a = h("a", { href: URL.createObjectURL(blob), download: `journal-${today()}.json` }); a.click();
      } }, "내보내기"),
      h("label", { class: "ghost file-btn" }, "가져오기", h("input", { type: "file", accept: ".json", onchange: async (e) => {
        try { const x = JSON.parse(await e.target.files[0].text()); if (Array.isArray(x)) { j = x; save(); } } catch { /* 형식 오류 */ }
      } })))));
  const cur = (t) => px[t.c]?.p;
  const rOf = (t, p) => { const risk = t.entry - (t.stop0 ?? t.stop); return isNum(p) && risk > 0 ? (p - t.entry) / risk : null; };   // 1R = 처음 손절 폭 (본전으로 올린 뒤에도 유지)
  const moveStop = (t, x) => { if (t.stop0 == null) t.stop0 = t.stop; t.stop = x; };
  const open = j.filter((t) => t.status === "open"), closed = j.filter((t) => t.status === "closed");
  const mk = (t) => ({ ...t, m: px[t.c]?.m || t.m });
  const pick = (x, key, opts) => h("select", { class: "note-in", style: { width: "auto" }, onclick: (e) => e.stopPropagation(),
    onchange: (e) => { const t = j.find((y) => y.id === x.id); t[key] = e.target.value; LS.set(JKEY, j); if (t.status === "closed") route(); } },
    ["", ...opts, ...(x[key] && !opts.includes(x[key]) ? [x[key]] : [])].map((o) => h("option", { value: o, selected: (x[key] || "") === o ? true : null }, o || "—")));

  // 보유 중
  const k1 = card("보유 중", `${open.length}종목`, "종가 기준");
  if (!open.length) k1.body.append(h("div", { class: "empty" }, "아직 기록이 없습니다. 종목 페이지의 '매수 수량 계산'에서 추가하세요."));
  else k1.body.append(table(open.map((t) => { const p = cur(t); return { ...mk(t), p, ret: isNum(p) ? (p / t.entry - 1) * 100 : null, r: rOf(t, p), toStop: isNum(p) ? (t.stop / p - 1) * 100 : null }; }), [
    nameCol, { k: "date", t: "매수일", l: true },
    { k: "entry", t: "매수가", f: (x) => priceFmt(x, x.entry) }, { k: "p", t: "현재가", f: (x) => (isNum(x.p) ? priceFmt(x, x.p) : "–") },
    pctCol("ret", "수익률", 20), { k: "r", t: "R", f: (x) => (isNum(x.r) ? `${x.r > 0 ? "+" : ""}${fmt(x.r, 2)}R` : "–"), cls: (x) => sgn(x.r) },
    { k: "stop", t: "손절가", f: (x) => priceFmt(x, x.stop) },
    { k: "toStop", t: "손절까지", f: (x) => (!isNum(x.toStop) ? "–" : x.toStop >= 0 ? h("span", { class: "pill off" }, "손절선 이탈") : `${fmt(x.toStop, 1)}%`) },
    { k: "qty", t: "수량", f: (x) => fmt(x.qty) },
    { k: "tag", t: "전략", l: true, f: (x) => pick(x, "tag", TAGS) },
    { k: "style", t: "스타일", l: true, f: (x) => pick(x, "style", STYLES) },
    { k: "id", t: "", f: (x) => h("span", { class: "row-act" },
      h("button", { class: "ghost", title: "손절가를 매수가로 올리기", onclick: (e) => { e.stopPropagation(); const t = j.find((y) => y.id === x.id); moveStop(t, t.entry); save(); } }, "본전 손절"),
      h("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); const t = j.find((y) => y.id === x.id); Object.assign(t, { status: "closed", exit: isNum(x.p) ? x.p : t.entry, exitDate: today() }); save(); } }, "현재가 매도"),
      h("button", { class: "ghost", title: "삭제", onclick: (e) => { e.stopPropagation(); j = j.filter((y) => y.id !== x.id); save(); } }, "×")) }], { sortKey: null }));
  v.append(k1.el);
  if (open.length) {
    const sg = await sellGuideCard(open, px, (id, x) => { const t = j.find((y) => y.id === id); moveStop(t, x); save(); });
    sg.style.marginTop = "16px"; v.append(sg);
    const kp = card("매매 계획 · 네 질문", "사기 전에 답하고, 팔 때 다시 읽기");
    kp.el.style.marginTop = "16px";
    kp.body.append(h("p", { class: "lbl", style: { margin: "0 0 10px" } }, "답을 못 쓰는 매매는 계획 없는 매매예요. 칸을 고치면 바로 저장돼요."),
      ...open.map((t) => { const o = j.find((y) => y.id === t.id); const done = PLAN_Q.filter(([q]) => (o[q] || "").trim()).length;
        return h("details", { class: "plan-item", open: done < 4 && open.length <= 3 ? true : null },
          h("summary", {}, h("b", {}, px[t.c]?.n || t.n), h("span", { class: "lbl" }, ` ${t.date} 매수`), h("span", { class: `pill ${done === 4 ? "good" : "mid"}`, style: { marginLeft: "8px" } }, `${done}/4`)),
          planFields(o, () => LS.set(JKEY, j))); }));
    v.append(kp.el);
    const rc = await riskCard(open, px); rc.style.marginTop = "16px"; v.append(rc);
  }

  // 복기
  const rs = closed.map((t) => rOf(t, t.exit)).filter(isNum);
  const wins = rs.filter((x) => x > 0), loss = rs.filter((x) => x <= 0);
  const sum = (a) => a.reduce((p, c) => p + c, 0);
  v.append(secHead("복기"), h("div", { class: "card facts-row" },
    fact("마감 매매", `${closed.length}건`),
    fact("승률", rs.length ? `${fmt(wins.length / rs.length * 100, 0)}%` : "–"),
    fact("평균 R", rs.length ? `${fmt(sum(rs) / rs.length, 2)}R` : "–", "1R = 계획한 손실 폭"),
    fact("평균 이익 · 손실", rs.length ? `${wins.length ? fmt(sum(wins) / wins.length, 2) : 0}R · ${loss.length ? fmt(sum(loss) / loss.length, 2) : 0}R` : "–"),
    fact("손익비 (PF)", loss.length && sum(loss) < 0 ? fmt(sum(wins) / -sum(loss), 2) : "–", "1보다 커야 수익"),
    fact("-1R보다 크게 잃은 매매", `${rs.filter((x) => x < -1.1).length}건`, "손절을 안 지킨 횟수")));
  if (closed.length) v.append(journalStats(closed, rOf, px));
  if (closed.length) {
    const k2 = card("마감한 매매", "매도가·전략·실수를 고치면 위 분석에 바로 반영돼요");
    k2.el.style.marginTop = "16px";
    k2.body.append(table(closed.map((t) => ({ ...mk(t), ret: (t.exit / t.entry - 1) * 100, r: rOf(t, t.exit) })).reverse(), [
      nameCol, { k: "date", t: "매수일", l: true }, { k: "exitDate", t: "매도일", l: true },
      { k: "entry", t: "매수가", f: (x) => priceFmt(x, x.entry) }, { k: "exit", t: "매도가", f: (x) => h("input", { class: "note-in num", style: { width: "96px", textAlign: "right" }, type: "number", value: isUS(x) ? +(+x.exit).toFixed(2) : Math.round(x.exit), onclick: (e) => e.stopPropagation(),
        onchange: (e) => { const t = j.find((y) => y.id === x.id); if (+e.target.value > 0) { t.exit = +e.target.value; save(); } } }) },
      pctCol("ret", "수익률", 20), { k: "r", t: "R", f: (x) => `${x.r > 0 ? "+" : ""}${fmt(x.r, 2)}R`, cls: (x) => sgn(x.r) },
      { k: "tag", t: "전략", l: true, f: (x) => pick(x, "tag", TAGS) },
      { k: "style", t: "스타일", l: true, f: (x) => pick(x, "style", STYLES) },
      { k: "miss", t: "실수", l: true, f: (x) => pick(x, "miss", MISSES) },
      { k: "note", t: "메모", l: true, f: (x) => h("input", { class: "note-in", value: x.note || "", placeholder: "무엇을 잘했고 무엇을 놓쳤나", onclick: (e) => e.stopPropagation(),
        onchange: (e) => { const t = j.find((y) => y.id === x.id); t.note = e.target.value; LS.set(JKEY, j); } }) },
      { k: "id", t: "", f: (x) => h("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); j = j.filter((y) => y.id !== x.id); save(); } }, "×") }], { sortKey: null }));
    const planned = closed.filter((t) => PLAN_Q.some(([q]) => (t[q] || "").trim()));
    k2.body.append(h("p", { class: "lbl", style: { margin: "10px 0 0" } }, `스타일: ${STYLE_DESC}`),
      planned.length ? h("details", { class: "more", style: { marginTop: "8px" } }, h("summary", {}, `매수 때 써 둔 계획 다시 보기 (${planned.length}건)`),
        ...planned.slice().reverse().map((t) => h("div", { class: "plan-read" }, h("b", {}, `${px[t.c]?.n || t.n} · ${t.date} → ${t.exitDate || ""} · ${(() => { const r_ = rOf(t, t.exit); return isNum(r_) ? `${r_ > 0 ? "+" : ""}${fmt(r_, 2)}R` : ""; })()}`),
          h("dl", {}, PLAN_Q.filter(([q]) => (t[q] || "").trim()).flatMap(([q, label]) => [h("dt", {}, label), h("dd", {}, t[q])]))))) : null);
    v.append(k2.el);
  }
  v.append(h("p", { class: "hint" }, "기록은 이 기기의 이 브라우저에만 남습니다. 다른 기기에서 보려면 '내보내기'로 파일을 받아 '가져오기' 하세요."));
}

/* ───────── 라우터 ───────── */
const secHead = (title, right = null) => h("div", { style: { display: "flex", alignItems: "baseline", justifyContent: "space-between", margin: "24px 0 10px" } }, h("h2", { style: { fontSize: "16px", margin: 0 } }, title), right);
const PAGES = { kr: renderKR, us: renderUS, screen: renderScreen, stock: renderStock, macro: renderMacro, journal: renderJournal, brief: renderBrief };
const ALIAS = { market: "kr", sector: "kr?t=섹터", rs: "screen?k=RS 순위", vcp: "screen?k=VCP" };   // 예전 주소 호환
async function route() {
  let [id, qs] = decodeURIComponent(location.hash.slice(1) || "kr").split("?");
  if (ALIAS[id]) { [id, qs] = ALIAS[id].split("?"); }
  const page = PAGES[id] ? id : "kr";
  const navKey = page === "stock" || page === "brief" ? "kr" : page;
  document.querySelectorAll("#nav a, #btm a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${navKey}`));
  disposeCharts();
  const v = $("#view");
  const fresh = h("div");
  try { await PAGES[page](fresh, new URLSearchParams(qs || "")); } catch (e) { console.error(e); fresh.append(h("div", { class: "card empty" }, `오류: ${e.message}`)); }
  v.replaceChildren(fresh);
  charts.forEach((c) => c.resize());
  if (route.last !== id) window.scrollTo(0, 0);
  route.last = id;
  liveAfterRoute();
}

async function boot() {
  META = await fetch(`data/meta.json?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  $("#updated").textContent = META ? ` · 데이터 갱신 ${META.generated}${META.demo ? " (예시 데이터)" : ""}` : "";
  document.querySelectorAll(".theme button").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.t)));
  window.addEventListener("hashchange", route);
  setupSearch();
  route();
}
boot();
