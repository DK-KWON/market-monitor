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
const isUS = (r) => r && r.m === "US";
/** 미국 금액: 1e8 달러 단위 값 → $1.2T / $34.5B / $120M */
const usd = (x) => {
  if (!isNum(x)) return "–";
  const d = x * 1e8;
  return d >= 1e12 ? `$${(d / 1e12).toFixed(2)}T` : d >= 1e9 ? `$${(d / 1e9).toFixed(1)}B` : `$${Math.round(d / 1e6)}M`;
};
const capFmt = (r, k = "cap") => (isUS(r) ? usd(r[k]) : eok(r[k]));
const priceFmt = (r, x = r.p) => (isUS(r) ? `$${fmt(x, 2)}` : fmt(x));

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
let stockChart = null;
let lwCharts = [];
function disposeCharts() {
  charts.forEach((c) => c.dispose()); charts = [];
  lwCharts.forEach((c) => c.destroy()); lwCharts = [];
  if (stockChart) { stockChart.destroy(); stockChart = null; }
}

/* ───────── 봉 차트 공통 ───────── */
const SPAN_DAYS = { "1개월": 21, "3개월": 63, "6개월": 126, "1년": 252, "3년": 756 };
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
      onclick: () => {
        const cur = SC.loadMA();
        const next = cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p].sort((a, b) => a - b);
        SC.saveMA(next);
        [...lwCharts, stockChart].filter(Boolean).forEach((c) => c.setMA(next));
        route();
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
const nameCol = { k: "n", t: "종목", l: true, f: (r) => h("a", { class: "nm-cell", href: `#stock?c=${r.c}`, onclick: (e) => e.stopPropagation() }, h("b", {}, r.n), h("span", {}, r.c)) };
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

/* ───────── 시장 국면 카드 ───────── */
const md = (d) => (d ? d.slice(5).replace("-", "/") : "");
function regimeCard(v, rg, universe = "KRX 보통주") {
  const ex = rg.exposure || {};
  const dd = rg.distribution || {};
  const ftd = rg.ftd || {};
  const diff = isNum(rg.score_1w) ? rg.score - rg.score_1w : null;
  const tone = rg.score >= 60 ? "up" : rg.score < 40 ? "down" : "";
  const kp = h("div", { class: "grid g4 regime" },
    h("div", { class: "card kpi" }, h("div", { class: "l" }, "시장 체력 점수 (0~100)"),
      h("div", { class: `v ${tone}` }, fmt(rg.score)),
      h("div", { class: "s" }, isNum(diff) ? `1주 전보다 ${diff > 0 ? "+" : ""}${fmt(diff)}` : "")),
    h("div", { class: "card kpi" }, h("div", { class: "l" }, "권장 주식 비중 (규칙 기반)"),
      h("div", { class: "v" }, ex.range ? `${ex.range[0]}~${ex.range[1]}%` : "–"),
      h("div", { class: "s" }, h("span", { class: `pill ${ex.label === "공격" ? "on" : ex.label === "방어" ? "off" : ""}` }, ex.label || ""))),
    h("div", { class: "card kpi" }, h("div", { class: "l" }, "분배일 (최근 25거래일)"),
      h("div", { class: "v" }, Object.entries(dd).map(([k, x], i) => [i ? " · " : "", h("span", { class: x.length >= 5 ? "down" : "" }, `${x.length}`)])),
      h("div", { class: "s" }, Object.keys(dd).join(" · "))),
    h("div", { class: "card kpi" }, h("div", { class: "l" }, `팔로스루 데이 (${rg.main || "KOSPI"})`),
      h("div", { class: `v sm ${ftd.state === "FTD 확인" ? "up" : ""}` }, ftd.state || "–"),
      h("div", { class: "s" }, ftd.state === "FTD 확인" ? `${md(ftd.date)} +${ftd.gain}% · 저점 ${md(ftd.low)}` : ftd.detail || "")));
  v.append(kp);

  const g = h("div", { class: "grid g2" });
  const comp = card("체력 점수 구성", "각 0~100, 단순 평균", universe);
  comp.body.append(h("div", { class: "comp" }, Object.entries(rg.components || {}).map(([k, x]) =>
    h("div", { class: "comp-row" }, h("span", {}, k),
      h("div", { class: "comp-bar" }, h("i", { style: { width: `${isNum(x) ? x : 0}%` } })),
      h("b", {}, isNum(x) ? fmt(x) : "–")))),
  h("div", { class: "hint" }, (ex.notes || []).join(" · ")));
  const hist = card("체력 점수 추이", "최근 6개월");
  const el = h("div", { class: "chart", style: { height: "220px" } });
  hist.body.append(el);
  g.append(comp.el, hist.el);
  v.append(g);
  if (rg.history?.v?.length) requestAnimationFrame(() => lineChart(el, rg.history, { digits: 0 }));
  v.append(h("details", { class: "method" }, h("summary", {}, "계산 방법"),
    h("ul", {},
      h("li", {}, "체력 점수: 200일선·50일선 위 종목 비율, 10일 평균 상승 종목 비율, 10일 신고가/(신고가+신저가), 최근 20거래일 중 KOSPI가 50·200일선 위에 있던 비율을 각각 0~100으로 만든 뒤 평균"),
      h("li", {}, "분배일: 지수가 0.2% 이상 하락하고 거래대금이 전일보다 늘어난 날. 최근 25거래일 기준, 이후 지수가 5% 넘게 오르면 제외"),
      h("li", {}, "팔로스루 데이: 고점 대비 8% 이상 조정 후 저점을 깨지 않은 반등 4일차 이후, 1.5% 이상 상승 + 거래대금 증가"),
      h("li", {}, "권장 비중: 체력 점수로 기본 비중을 정하고 분배일(4회↑ −10%p, 6회↑ −20%p), FTD(+10%p), KOSPI 200일선 아래(최대 40%)로 조정"),
      h("li", {}, "참고: IBD(오닐)·미너비니 방법론과 tradermonty/claude-trading-skills 의 Market Breadth·Distribution Day·FTD·Exposure Coach 아이디어를 국내 데이터에 맞게 단순화한 규칙 기반 참고치이며 투자 권유가 아닙니다"))));
}

/* ───────── 페이지: VCP 후보 ───────── */
async function renderVCP(v) {
  const mk = UI.get("vcp.m", "국내");
  const d = await get(mk === "미국" ? "us_vcp.json" : "vcp.json");
  v.append(h("div", { class: "bar" }, seg(["국내", "미국"], mk, (x) => { UI.set("vcp.m", x); route(); })));
  if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const r = d.rules || {};
  v.append(h("h1", {}, "VCP 후보", h("small", {}, `기준일 ${d.asof} · ${d.rows.length}종목`)));
  v.append(h("p", { class: "lede" }, `상승 추세(종가 > 50일 > 150일 > 200일선, 200일선 상승) 속에서 최근 ${r.segments * r.seg_len}거래일을 ${r.seg_len}일씩 ${r.segments}구간으로 나눴을 때 가격 진폭이 갈수록 줄고(마지막 ${r.last_max}% 이하), 최근 10일 거래대금이 50일 평균보다 ${Math.round((1 - r.dryup) * 100)}% 이상 줄어든 종목입니다. RS ${r.rs_min} 이상, 52주 고점 대비 ${r.from_high}% 이내만 봅니다.`));
  if (!d.rows.length) return v.append(h("div", { class: "card" }, h("div", { class: "empty" }, "오늘은 조건을 모두 만족하는 종목이 없습니다.")));
  v.append(h("div", { class: "card" }, table(d.rows, [nameCol, { k: "m", t: "시장", l: true }, { k: "s", t: "섹터", l: true },
    { k: "p", t: "종가", f: (x) => priceFmt(x) }, { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) },
    { k: "depths", t: "구간 진폭", f: (x) => h("span", { class: "mono" }, x.depths.map((y) => `${y}%`).join(" → ")) },
    { k: "dry", t: "거래대금 변화", f: (x) => pct(x.dry, 0), cls: () => "down" },
    { k: "pivot", t: "피벗", f: (x) => priceFmt(x, x.pivot) },
    { k: "to_pivot", t: "피벗까지", f: (x) => pct(x.to_pivot, 1) },
    pctCol("hi52", "52주 고점비", 30), { k: "cap", t: "시총", f: (x) => capFmt(x) }], { sortKey: null }),
  h("div", { class: "hint" }, "종가만으로 계산한 근사치입니다. 피벗은 마지막 구간의 최고 종가이며, 실제 매수 판단 전에는 일봉 차트(고가·저가·거래량)로 패턴을 확인하세요. 투자 권유가 아닙니다.")));
}

/* ───────── 페이지: 종목 ───────── */
async function renderStock(v, params) {
  const [kr, us] = await Promise.all([get("stocks.json"), get("us_stocks.json")]);
  const rows = [...(kr?.rows || []), ...(us?.rows || [])];
  if (!rows.length) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const byCode = Object.fromEntries(rows.map((r) => [r.c, r]));
  const code = params.get("c") || UI.get("stk.c", rows[0].c);
  const r = byCode[code];
  if (!r) return v.append(h("div", { class: "empty" }, `종목 ${code} 을(를) 찾을 수 없습니다.`));
  UI.set("stk.c", code);
  const us_ = isUS(r);

  // 종목 검색 (국내·미국)
  const list = h("datalist", { id: "stk-list" }, rows.map((x) => h("option", { value: `${x.n} · ${x.c}` })));
  const go = (val) => {
    const t = val.trim(); const m = /·\s*(\S+)$/.exec(t);
    const hit = (m && byCode[m[1]]) || byCode[t.toUpperCase()] || rows.find((x) => x.n === t);
    if (hit) location.hash = `#stock?c=${hit.c}`;
  };
  v.append(h("div", { class: "bar" }, h("input", { list: "stk-list", placeholder: "종목명·코드·티커로 이동", style: { width: "280px" }, onchange: (e) => go(e.target.value), onkeydown: (e) => e.key === "Enter" && go(e.target.value) }), list));

  v.append(h("h1", {}, r.n, h("small", {}, `${r.c} · ${us_ ? "미국" : r.m} · ${r.s}`)));
  const k = (l, val, cls = "") => h("div", { class: "card kpi" }, h("div", { class: "l" }, l), h("div", { class: `v sm ${cls}` }, val));
  v.append(h("div", { class: "grid g4 stock-kpi" },
    k("종가", h("span", {}, priceFmt(r), " ", h("small", { class: sgn(r.r1d) }, pct(r.r1d)))),
    k("RS 점수", h("span", {}, rsBadge(r.rs), " ", h("small", { class: sgn(r.rs_chg) }, isNum(r.rs_chg) ? `1주 ${r.rs_chg > 0 ? "+" : ""}${fmt(r.rs_chg)}` : ""))),
    k("52주 고점 대비", pct(r.hi52, 1), sgn(r.hi52)),
    k("시가총액 · 20일 거래대금", `${capFmt(r)} · ${capFmt(r, "val20")}`)));

  const box = h("div", { class: "card chart-card" });
  v.append(box);
  const data = await fetch(`data/charts/${code}.json?v=${encodeURIComponent(META ? META.generated : "")}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!data || !window.LightweightCharts) return box.append(h("div", { class: "empty" }, "차트 데이터가 없습니다."));
  const tools = [["none", "커서"], ["trend", "추세선"], ["hline", "수평선"]];
  const toolbar = h("div", { class: "draw-bar" });
  const legend = h("div", { class: "legend mono" });
  const el = h("div", { class: "stock-chart" });
  const status = h("span", { class: "draw-status" });
  box.append(toolbar, h("div", { class: "draw-bar" }, maChips()), legend, el,
    h("div", { class: "hint" }, `추세선은 차트에서 두 지점을 차례로 누르고, 수평선은 한 번 누르면 그려집니다. 그린 선은 이 브라우저에 종목별로 저장됩니다. 수정주가 기준 · 거래대금 단위 ${us_ ? "백만달러" : "억원"}.`));
  requestAnimationFrame(() => {
    stockChart = window.StockChart.mount(el, legend, data, { code, draw: true, unit: us_ ? "M$" : "억", digits: us_ ? 2 : 0 });
    const redraw = () => {
      toolbar.replaceChildren(
        h("div", { class: "seg" }, tools.map(([m, l]) => h("button", { class: stockChart.mode === m ? "on" : null, onclick: () => { stockChart.setMode(m); redraw(); } }, l))),
        h("button", { class: "ghost", onclick: () => stockChart.undo(), disabled: stockChart.count ? null : true }, "되돌리기"),
        h("button", { class: "ghost", onclick: () => { if (stockChart.count) stockChart.clear(); }, disabled: stockChart.count ? null : true }, "모두 지우기"),
        status);
      status.textContent = stockChart.pending ? "두 번째 지점을 누르세요" : stockChart.count ? `그린 선 ${stockChart.count}개` : "";
    };
    stockChart.onChange(redraw);
    redraw();
  });
  companyInfo(v, r, data.fin);
}

/* ───────── 기업 정보 (밸류 · 분기 실적 · 재무) ───────── */
function companyInfo(v, r, fin) {
  const us_ = isUS(r);
  v.append(h("h2", { class: "sec-h" }, "기업 정보"));
  if (!fin) return v.append(h("div", { class: "card" }, h("div", { class: "empty" }, us_ ? "아직 실적을 받지 못한 종목입니다. 미국 실적은 하루 120종목씩 채워집니다." : "실적 데이터가 없습니다. OpenDART 키를 등록하면 분기 실적·재무가 표시됩니다.")));
  const val = fin.val || {};
  const unit = us_ ? "백만달러" : "억원";
  const money = (x) => (isNum(x) ? (us_ ? `$${fmt(x)}M` : eok(x)) : "–");
  const last4 = (a) => (a || []).slice(-4);
  const ttm = (a) => { const x = last4(a); return x.length === 4 && x.every(isNum) ? x.reduce((p, c) => p + c, 0) : null; };
  const niTTM = ttm(fin.ni);
  const roe = val.roe ?? (isNum(niTTM) && fin.equity > 0 ? niTTM / fin.equity * 100 : null);
  const debt = fin.liab && fin.equity > 0 ? fin.liab / fin.equity * 100 : null;
  const k = (l, x, s = "") => h("div", { class: "card kpi" }, h("div", { class: "l" }, l), h("div", { class: "v sm" }, x), h("div", { class: "s" }, s));
  v.append(h("div", { class: "grid g4" },
    k("PER", isNum(val.per) ? `${fmt(val.per, 1)}배` : "–", us_ ? "최근 4분기 EPS 기준" : "KRX 기준"),
    k("PBR", isNum(val.pbr) ? `${fmt(val.pbr, 2)}배` : "–", isNum(val.bps) ? `BPS ${fmt(val.bps)}` : ""),
    k(us_ ? "EPS (최근 4분기)" : "EPS", isNum(val.eps) ? (us_ ? `$${fmt(val.eps, 2)}` : fmt(val.eps)) : "–", !us_ && isNum(val.div) ? `배당수익률 ${fmt(val.div, 2)}%` : ""),
    k("ROE · 부채비율", `${isNum(roe) ? fmt(roe, 1) + "%" : "–"} · ${isNum(debt) ? fmt(debt, 0) + "%" : "–"}`, fin.asof ? `재무 ${fin.asof} 기준` : "")));

  if (!fin.q || !fin.rev) return;
  const g = h("div", { class: "grid g2" });
  const revCard = card("분기 매출액", unit, us_ ? "Yahoo Finance" : "OpenDART");
  const opCard = card("분기 영업이익", unit, us_ ? "Yahoo Finance" : "OpenDART");
  const e1 = h("div", { class: "chart", style: { height: "220px" } }), e2 = h("div", { class: "chart", style: { height: "220px" } });
  revCard.body.append(e1); opCard.body.append(e2); g.append(revCard.el, opCard.el); v.append(g);
  requestAnimationFrame(() => { colChart(e1, fin.q, fin.rev, false); colChart(e2, fin.q, fin.op, true); });

  const yoy = (a, i) => (i >= 4 && isNum(a[i]) && isNum(a[i - 4]) && a[i - 4] > 0 ? (a[i] / a[i - 4] - 1) * 100 : null);
  const rowsT = fin.q.map((q, i) => ({ q, rev: fin.rev[i], op: fin.op?.[i], ni: fin.ni?.[i],
    opm: isNum(fin.op?.[i]) && fin.rev[i] > 0 ? fin.op[i] / fin.rev[i] * 100 : null, ry: yoy(fin.rev, i), oy: yoy(fin.op || [], i) })).reverse();
  v.append(h("div", { class: "card" }, table(rowsT, [{ k: "q", t: "분기", l: true }, { k: "rev", t: `매출액 (${unit})`, f: (x) => fmt(x.rev) },
    { k: "op", t: "영업이익", f: (x) => fmt(x.op), cls: (x) => sgn(x.op) }, { k: "opm", t: "영업이익률", f: (x) => (isNum(x.opm) ? `${fmt(x.opm, 1)}%` : "–") },
    { k: "ni", t: "순이익", f: (x) => fmt(x.ni), cls: (x) => sgn(x.ni) }, pctCol("ry", "매출 YoY", 50), pctCol("oy", "영업이익 YoY", 100)], { sortKey: null }),
  h("div", { class: "hint" }, `${us_ ? "Yahoo Finance 분기 손익계산서(최근 4~5분기)" : "OpenDART 주요계정(연결 우선, 4분기는 연간에서 1~3분기를 빼서 계산)"} · 자산 ${money(fin.assets)} · 부채 ${money(fin.liab)} · 자본 ${money(fin.equity)}`)));
}

/** 분기 막대 (값이 음수면 하락색) */
function colChart(el, labels, values, signColor) {
  const o = baseOpt();
  const up = css("--up"), down = css("--down"), base = css("--series");
  mount(el, {
    ...o,
    tooltip: { ...o.tooltip, trigger: "item", axisPointer: undefined, formatter: (p) => `${p.name}<br><b>${fmt(p.value)}</b>` },
    xAxis: { ...o.xAxis, type: "category", data: labels },
    yAxis: { ...o.yAxis, type: "value" },
    series: [{ type: "bar", barWidth: "52%", data: values.map((x) => ({ value: x, itemStyle: { color: signColor ? (x >= 0 ? up : down) : base, borderRadius: x >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } })) }],
  });
}

/* ───────── 페이지: 미국 ───────── */
async function renderUS(v) {
  const [m, st, rg] = await Promise.all([get("us_market.json"), get("us_stocks.json"), get("us_regime.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "미국 데이터가 아직 없습니다."));
  v.append(h("h1", {}, "미국 시장", h("small", {}, `S&P 500 + 나스닥 100 · 기준일 ${m.asof}`)));
  if (rg && isNum(rg.score)) regimeCard(v, rg, "S&P 500 · 나스닥 100 종목");

  const span = UI.get("us.span", "6개월");
  v.append(h("div", { class: "bar" }, seg(Object.keys(SPAN_DAYS), span, (p) => { UI.set("us.span", p); route(); }), maChips()));
  const g = h("div", { class: "grid g2" });
  v.append(g);
  for (const [name, s] of Object.entries(m.index || {})) {
    if (!s.v?.length) continue;
    const n = SPAN_DAYS[span], i0 = Math.max(0, s.v.length - 1 - n);
    const ch = (s.v[s.v.length - 1] / s.v[i0] - 1) * 100;
    g.append(candleCard(name, h("span", { class: sgn(ch) }, `${span} ${pct(ch, 1)}`), "Yahoo", toBars(s, 1e6), { days: n, unit: "백만주", height: 260, volLabel: "거래량" }));
  }

  const periods = m.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];
  const p = UI.get("us.sp", "1개월");
  const g2 = h("div", { class: "grid g2" });
  const k = card("섹터 ETF", `${p} 수익률`, "SPDR 등");
  const el = h("div", { class: "chart", style: { height: `${Math.max(280, (m.sectors || []).length * 28)}px` } });
  k.body.append(h("div", { class: "bar" }, seg(periods, p, (x) => { UI.set("us.sp", x); route(); })), el);
  requestAnimationFrame(() => barChart(el, (m.sectors || []).filter((x) => isNum(x[p])).map((x) => ({ name: `${x.name} ${x.t}`, v: x[p] }))));
  const t = card("섹터 ETF 표");
  t.body.append(table(m.sectors || [], [{ k: "name", t: "섹터", l: true }, { k: "t", t: "ETF", l: true }, ...periods.map((x) => pctCol(x, x, 10))], { sortKey: p }));
  g2.append(k.el, t.el);
  v.append(g2);

  if (st?.rows?.length) {
    const top = card("RS 상위 종목", "S&P 500 + 나스닥 100", "");
    top.body.append(table(st.rows, [nameCol, { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (x) => priceFmt(x) },
      pctCol("r1d", "1일"), { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) },
      { k: "rs_chg", t: "RS 1주", f: (x) => (isNum(x.rs_chg) ? `${x.rs_chg > 0 ? "+" : ""}${fmt(x.rs_chg)}` : "–"), cls: (x) => sgn(x.rs_chg) },
      pctCol("r3m", "3개월", 30), pctCol("hi52", "52주 고점비", 30), pctCol("ma200", "200일선 이격", 30),
      { k: "per", t: "PER", f: (x) => (isNum(x.per) ? fmt(x.per, 1) : "–") }, { k: "cap", t: "시총", f: (x) => usd(x.cap) }], { sortKey: "rs", limit: 600 }),
    h("div", { class: "hint" }, "종목명을 누르면 차트·실적을 볼 수 있습니다. 가격·실적: Yahoo Finance · PER·시총은 최근 4분기 EPS·순이익으로 근사."));
    v.append(h("div", { class: "grid" }, top.el));
  }
}

/* ───────── 페이지: 시장 ───────── */
const SPANS = { "1개월": 31, "3개월": 92, "6개월": 183, "1년": 366, "3년": 1100 };
async function renderMarket(v) {
  const [m, sec, rg] = await Promise.all([get("market.json"), get("sector.json"), get("regime.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  v.append(h("h1", {}, "시장 개요", h("small", {}, `기준일 ${m.asof}`)));
  if (rg && isNum(rg.score)) regimeCard(v, rg);

  const span = UI.get("mk.span", "6개월");
  v.append(h("div", { class: "bar" }, seg(Object.keys(SPAN_DAYS), span, (p) => { UI.set("mk.span", p); route(); }), maChips()));
  const g = h("div", { class: "grid g2" });
  v.append(g);
  for (const [name, s] of Object.entries(m.index || {})) {
    if (!s.v?.length) continue;
    const n = SPAN_DAYS[span], i0 = Math.max(0, s.v.length - 1 - n);
    const ch = (s.v[s.v.length - 1] / s.v[i0] - 1) * 100;
    g.append(candleCard(name, h("span", { class: sgn(ch) }, `${span} ${pct(ch, 1)}`), "KRX", toBars(s, 1e8), { days: n, unit: "억" }));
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
  const ORDER = ["국내", "미국 금리", "미국 물가·고용", "미국 금융여건"];
  const groups = {};
  for (const [name, s] of Object.entries(mc)) (groups[s.group || (s.src === "FRED" ? "미국 금융여건" : "국내")] ||= []).push([name, s]);
  for (const gname of [...ORDER, ...Object.keys(groups).filter((x) => !ORDER.includes(x))]) {
    if (!groups[gname]) continue;
    v.append(h("h2", { class: "sec-h" }, gname));
    const g = h("div", { class: "grid g3" });
    v.append(g);
    for (const [name, s] of groups[gname]) {
      const c = cut(s, SPANS[span]);
      if (c.v.length < 2) continue;
      const last = c.v[c.v.length - 1], first = c.v[0];
      const isRate = s.unit === "%" || s.unit === "%p";
      const d = isRate ? 2 : Math.abs(last) >= 100 ? 0 : 2;
      const diff = isRate ? `${last - first > 0 ? "+" : ""}${((last - first) * 100).toFixed(0)}bp`
        : first !== 0 ? pct((last / first - 1) * 100, 1) : "";
      const unitTxt = ["%", "%p", "원", "$", "천명", "건"].includes(s.unit) ? s.unit : "";
      const k = card(name, `${fmt(last, d)}${unitTxt} · ${span} ${diff}`, s.src);
      const el = h("div", { class: "chart", style: { height: "200px" } });
      k.body.append(el); g.append(k.el);
      requestAnimationFrame(() => lineChart(el, c, { unit: isRate ? s.unit : "", digits: d }));
    }
  }
}

/* ───────── 라우터 ───────── */
const PAGES = { market: renderMarket, sector: renderSector, rs: renderRS, vcp: renderVCP, stock: renderStock, us: renderUS, macro: renderMacro };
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
  window.addEventListener("hashchange", route);
  renderLive();
  route();
}
boot();
