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
  if (!isNum(v) || Math.abs(v) < cap * 0.2) return "";      // 작은 움직임은 색 없이 글자색만
  const a = Math.min(Math.abs(v) / cap, 1) * 0.16 + 0.04;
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

/* ───────── 공통 레이아웃 조각 ───────── */
const md = (d) => (d ? d.slice(5).replace("-", "/") : "");
/** 페이지 머리: 제목 · 보조 설명 · 오른쪽 탭 */
function pageHead(title, sub, right = null) {
  return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, title), sub && h("p", { class: "page-sub" }, sub)), right);
}
/** 섹션 머리 (카드 바깥) */
const secHead = (title, right = null) => h("div", { class: "sec-head" }, h("h2", {}, title), right);
/** 가로로 늘어놓는 숫자 묶음 */
const fact = (label, value, sub = "", cls = "") => h("div", { class: "fact" }, h("div", { class: "fl" }, label), h("div", { class: `fv ${cls}` }, value), sub && h("div", { class: "fs" }, sub));

/* ───────── 지수 차트 카드 (지수 선택 · 기간 · 이동평균을 한 줄에) ───────── */
function indexPanel(v, index, { key, src, scale, unit, volLabel }) {
  const names = Object.keys(index || {}).filter((k) => index[k]?.v?.length);
  if (!names.length) return;
  const pick = names.includes(UI.get(`${key}.ix`)) ? UI.get(`${key}.ix`) : names[0];
  const span = UI.get(`${key}.span`, "6개월");
  const s = index[pick];
  const n = SPAN_DAYS[span], i0 = Math.max(0, s.v.length - 1 - n);
  const ch = (s.v[s.v.length - 1] / s.v[i0] - 1) * 100;
  const legend = h("div", { class: "legend mono" });
  const el = h("div", { class: "index-chart" });
  v.append(h("div", { class: "card chart-card" },
    h("div", { class: "toolbar" },
      h("div", { class: "tabs" }, names.map((x) => h("button", { class: x === pick ? "on" : null, onclick: () => { UI.set(`${key}.ix`, x); route(); } }, x))),
      h("span", { class: `chip-stat ${sgn(ch)}` }, `${span} ${pct(ch, 1)}`),
      h("span", { class: "grow" }),
      seg(Object.keys(SPAN_DAYS), span, (p) => { UI.set(`${key}.span`, p); route(); })),
    h("div", { class: "toolbar sub" }, maChips(), h("span", { class: "grow" }), h("span", { class: "src" }, src)),
    legend, el));
  requestAnimationFrame(() => lwCharts.push(window.StockChart.mount(el, legend, toBars(s, scale), { days: n, unit, digits: 2, volLabel })));
}

/* ───────── 시장 국면 (한 장으로 요약, 세부는 접기) ───────── */
function regimePanel(v, rg, { universe, breadth = null, guide = null } = {}) {
  const ex = rg.exposure || {}, dd = rg.distribution || {}, ftd = rg.ftd || {};
  const diff = isNum(rg.score_1w) ? rg.score - rg.score_1w : null;
  const tone = rg.score >= 60 ? "up" : rg.score < 40 ? "down" : "";
  const spark = h("div", { class: "spark" });
  const comps = Object.entries(rg.components || {});
  const box = h("div", { class: "card regime-card" },
    h("div", { class: "regime-top" },
      h("div", { class: "score" },
        h("div", { class: "fl" }, "시장 체력 점수"),
        h("div", { class: `big ${tone}` }, fmt(rg.score), h("small", {}, " / 100")),
        h("div", { class: "fs" }, h("span", { class: `pill ${ex.label === "공격" ? "on" : ex.label === "방어" ? "off" : ""}` }, ex.label || ""),
          isNum(diff) ? ` 1주 전보다 ${diff > 0 ? "+" : ""}${fmt(diff)}` : "")),
      h("div", { class: "facts" },
        fact("권장 주식 비중", ex.range ? `${ex.range[0]}~${ex.range[1]}%` : "–", "규칙 기반 참고치"),
        fact("분배일 (25일)", Object.values(dd).map((x) => x.length).join(" · "), Object.keys(dd).join(" · ")),
        fact(`팔로스루 데이`, ftd.state || "–", ftd.state === "FTD 확인" ? `${md(ftd.date)} +${ftd.gain}%` : ftd.detail || "", ftd.state === "FTD 확인" ? "up" : ""),
        ...(breadth || [])),
      spark),
    guide,
    h("details", { class: "more" }, h("summary", {}, "구성 요소와 계산 방법"),
      h("div", { class: "comp" }, comps.map(([k, x]) => h("div", { class: "comp-row" }, h("span", {}, k),
        h("div", { class: "comp-bar" }, h("i", { style: { width: `${isNum(x) ? x : 0}%` } })), h("b", {}, isNum(x) ? fmt(x) : "–")))),
      h("p", { class: "hint" }, (ex.notes || []).join(" · ")),
      h("ul", { class: "method" },
        h("li", {}, `체력 점수: ${universe} 중 200일선·50일선 위 종목 비율, 10일 평균 상승 종목 비율, 10일 신고가/(신고가+신저가), 최근 20거래일 중 ${rg.main || "지수"}가 50·200일선 위에 있던 비율의 평균`),
        h("li", {}, "분배일: 지수가 0.2% 이상 하락하고 거래대금(거래량)이 전일보다 늘어난 날, 최근 25거래일 기준"),
        h("li", {}, "팔로스루 데이: 8% 이상 조정 후 저점을 깨지 않은 반등 4일차 이후 1.5% 이상 상승 + 거래 증가"),
        h("li", {}, "IBD·미너비니 방법론과 tradermonty/claude-trading-skills 아이디어를 단순화한 참고치이며 투자 권유가 아닙니다"))));
  v.append(box);
  if (rg.history?.v?.length) requestAnimationFrame(() => sparkLine(spark, rg.history.v));
}
/** 점수 추이 미니 차트 */
function sparkLine(el, vals) {
  const color = css("--series");
  mount(el, {
    grid: { left: 0, right: 0, top: 4, bottom: 4 }, xAxis: { type: "category", show: false, data: vals.map((_, i) => i) },
    yAxis: { type: "value", show: false, min: 0, max: 100 },
    series: [{ type: "line", data: vals, showSymbol: false, lineStyle: { width: 1.5, color },
      areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color + "33" }, { offset: 1, color: color + "00" }]) },
      markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: css("--line"), type: "dashed" }, data: [{ yAxis: 50 }] } }],
  });
}

/** 시장 국면 + 전략 성적표 → 지금 장에 맞는 방식 안내 */
function strategyGuide(rg, strat) {
  const sc = rg.score, best = bestNow(strat?.score);
  const [tone, title, text, picks] = sc >= 60
    ? ["on", "공격 국면", "돌파 매수가 잘 통하는 시기입니다. 모멘텀·RS 상위·VCP 돌파 위주로, 손절 기준(-7~8%)은 그대로 지키세요.", ["모멘텀", "VCP", "실적 가속"]]
    : sc >= 40
      ? ["", "중립 국면", "추세가 확실한 종목만 작은 비중으로. 모멘텀 상위 중 50일선 위 종목과 실적이 좋아지는 종목을 우선 보세요.", ["모멘텀", "실적 가속", "저변동성"]]
      : ["off", "방어 국면", "새 돌파 매수는 실패가 잦습니다. 현금 비중을 높이고 저변동성 종목 위주로, 모멘텀·VCP 목록은 반등에 대비한 관찰용으로 쓰세요.", ["저변동성", "모멘텀", "VCP"]];
  const go = (k) => (e) => { e.preventDefault(); UI.set("sc.k", k); location.hash = "#screen"; };
  return h("div", { class: "guide" },
    h("div", { class: "g-title" }, h("span", { class: `pill ${tone}` }, title), " 지금 장에 맞는 방식"),
    h("p", {}, text),
    h("div", { class: "g-links" }, picks.map((k) => h("a", { href: "#screen", onclick: go(k) }, `${k} →`)),
      best ? h("span", { class: "muted" }, ` · 최근 3개월 성적 1위: ${best.name} (${best.ex20_recent > 0 ? "+" : ""}${fmt(best.ex20_recent, 1)}%p)`) : null,
      h("a", { href: "#screen", onclick: go("전략 성적표"), class: "muted" }, " 전략 성적표 보기")));
}

/* ───────── 시황 노트 (텔레그램 공개 채널) ───────── */
let TG = null;
async function getTelegram() {
  if (TG) return TG;
  if (!CFG.TELEGRAM_URL) return null;
  try { const r = await fetch(CFG.TELEGRAM_URL); TG = r.ok ? await r.json() : null; } catch { TG = null; }
  return TG;
}
/** 글 본문: 줄바꿈 유지, 링크만 a 태그로 (HTML 은 넣지 않음) */
function tgText(s) {
  const out = [];
  for (const part of s.split(/(https?:\/\/[^\s]+)/g)) {
    if (/^https?:\/\//.test(part)) out.push(h("a", { href: part, target: "_blank", rel: "noopener" }, part.replace(/^https?:\/\//, "").slice(0, 40)));
    else if (part) out.push(part);
  }
  return out;
}
function tgWhen(iso) {
  const d = new Date(iso), now = new Date(), m = Math.round((now - d) / 60000);
  if (m < 60) return `${Math.max(1, m)}분 전`;
  if (m < 60 * 24) return `${Math.round(m / 60)}시간 전`;
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
async function telegramCard(v, n = 5) {
  const ch = CFG.TELEGRAM_CHANNEL || "dk_kwon";
  const k = card("시황 노트", "텔레그램", h("a", { href: `https://t.me/${ch}`, target: "_blank", rel: "noopener" }, `@${ch} 구독 ↗`));
  k.el.classList.add("tg-card");
  v.append(k.el);
  const d = await getTelegram();
  const posts = (d?.posts || []).slice(0, n);
  if (!d || d.error) return k.el.remove();          // 워커가 아직 준비되지 않았으면 칸을 숨김
  if (!posts.length) return k.body.append(h("div", { class: "empty" }, "아직 올라온 글이 없어요."));
  k.body.append(h("div", { class: "tg-list" }, posts.map((p) => {
    const nl = p.text.indexOf("\n");
    const head = nl > 0 && nl <= 60 ? p.text.slice(0, nl) : "", rest = head ? p.text.slice(nl + 1) : p.text;
    const long = rest.length > 220;
    const body = h("div", { class: `tg-text${long ? " clamp" : ""}` }, tgText(rest));
    return h("article", { class: "tg-post" },
      h("div", { class: "tg-meta" }, h("span", {}, tgWhen(p.date)), p.views ? h("span", {}, `조회 ${p.views}`) : null,
        h("a", { href: p.url, target: "_blank", rel: "noopener" }, "원문 ↗")),
      p.photo ? h("img", { class: "tg-photo", src: p.photo, alt: "", loading: "lazy" }) : null,
      head ? h("b", { class: "tg-head" }, head) : null,
      body,
      long ? h("button", { class: "ghost tg-more", onclick: (e) => { body.classList.toggle("clamp"); e.currentTarget.textContent = body.classList.contains("clamp") ? "더 보기" : "접기"; } }, "더 보기") : null);
  })));
}

/* ───────── 국내 ───────── */
async function renderKR(v, params) {
  const tab = params.get("t") || UI.get("kr.t", "개요");
  UI.set("kr.t", tab);
  const [m, sec, rg, strat] = await Promise.all([get("market.json"), get("sector.json"), get("regime.json"), get("strategy.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  v.append(pageHead("국내 시장", `KOSPI · KOSDAQ · 기준일 ${m.asof}`, seg(["개요", "섹터"], tab, (t) => { location.hash = `#kr?t=${t}`; })));
  if (tab === "섹터") return renderSector(v, sec);

  indexPanel(v, m.index, { key: "kr", src: "KRX · 거래대금 억원", scale: 1e8, unit: "억" });
  if (rg && isNum(rg.score)) {
    const b = m.breadth || {};
    regimePanel(v, rg, { universe: "KRX 보통주", guide: strategyGuide(rg, strat), breadth: Object.entries(b).map(([k, x]) =>
      fact(`${k} 상승 / 하락`, h("span", {}, h("span", { class: "up" }, fmt(x.up)), " / ", h("span", { class: "down" }, fmt(x.down))), `200일선 위 ${fmt(x.above_ma200)}% · 신고가 ${fmt(x.new_high)}`)) });
  }

  const g = h("div", { class: "grid g2" });
  if (sec?.rows?.length) {
    const k = card("섹터 등락", "1일 · 시총가중", "WICS");
    const el = h("div", { class: "chart", style: { height: `${Math.max(260, sec.rows.length * 26)}px` } });
    k.body.append(el, h("a", { class: "more-link", href: "#kr?t=섹터" }, "섹터 자세히 →"));
    g.append(k.el);
    requestAnimationFrame(() => barChart(el, sec.rows.filter((r) => isNum(r["1일"])).map((r) => ({ name: r.name, v: r["1일"] }))));
  }
  g.append(moversCard({ 상승: m.movers.gainers, 하락: m.movers.losers, "RS 급상승": m.movers.rs_up }, "kr.mv", "시총 1,000억 이상"));
  v.append(secHead("오늘의 흐름"), g);
  await telegramCard(v);
}

/** 특징 종목 카드 (탭) */
function moversCard(map, key, sub) {
  const tab = map[UI.get(key)] ? UI.get(key) : Object.keys(map)[0];
  const k = card("특징 종목", sub);
  const body = h("div");
  const draw = (t) => {
    UI.set(key, t);
    body.replaceChildren(h("div", { class: "bar" }, seg(Object.keys(map), t, draw)),
      table((map[t] || []).slice(0, 10), [nameCol, { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (r) => priceFmt(r) }, pctCol("r1d", "1일", 10),
        t === "RS 급상승" || t === "RS 상위" ? { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) } : { k: "cap", t: "시총", f: (r) => capFmt(r) }], { sortKey: null }));
  };
  draw(tab);
  k.body.append(body);
  return k.el;
}

/* ───────── 섹터 (국내 탭) ───────── */
function renderSector(v, sec) {
  if (!sec) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const periods = sec.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];
  const p = UI.get("sec.p", "1개월");
  const g = h("div", { class: "grid g2" });
  const k = card("섹터 수익률", "WICS 대분류 · 시총가중");
  const el = h("div", { class: "chart", style: { height: `${Math.max(280, sec.rows.length * 30)}px` } });
  k.body.append(h("div", { class: "bar" }, seg(periods, p, (x) => { UI.set("sec.p", x); route(); })), el);
  g.append(k.el);
  requestAnimationFrame(() => barChart(el, sec.rows.filter((r) => isNum(r[p])).map((r) => ({ name: r.name, v: r[p] }))));
  const members = card("구성 종목", " ");
  g.append(members.el);
  const pick = async (name) => {
    const st = await get("stocks.json");
    members.el.querySelector(".sub").textContent = name;
    members.body.replaceChildren(table((st?.rows || []).filter((r) => r.s === name), [nameCol, { k: "cap", t: "시총", f: (r) => eok(r.cap) },
      pctCol("r1d", "1일"), pctCol("r1m", "1개월", 15), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) }], { sortKey: "cap", limit: 50 }));
  };
  const caps = { "1일": 3, "1주": 6, "1개월": 10, "3개월": 20, "6개월": 30, "1년": 50 };
  const t = card("섹터 표", "행을 누르면 구성 종목");
  t.body.append(table(sec.rows, [{ k: "name", t: "섹터", l: true }, { k: "n", t: "종목수" }, { k: "cap", t: "시총", f: (r) => eok(r.cap) },
    ...periods.map((x) => pctCol(x, x, caps[x] || 10)), { k: "up_ratio", t: "1일 상승비율", f: (r) => `${fmt(r.up_ratio)}%` }],
  { sortKey: p, onRow: (r) => pick(r.name) }));
  v.append(g, h("div", { class: "grid" }, t.el));
  if (sec.rows[0]) pick([...sec.rows].sort((a, b) => (b[p] ?? -1e9) - (a[p] ?? -1e9))[0].name);
}

/* ───────── 미국 ───────── */
async function renderUS(v, params) {
  const tab = params.get("t") || UI.get("us.t", "개요");
  UI.set("us.t", tab);
  const [m, st, rg, strat] = await Promise.all([get("us_market.json"), get("us_stocks.json"), get("us_regime.json"), get("us_strategy.json")]);
  if (!m) return v.append(h("div", { class: "empty" }, "미국 데이터가 아직 없습니다."));
  v.append(pageHead("미국 시장", `S&P 500 + 나스닥 100 · 기준일 ${m.asof}`, seg(["개요", "섹터"], tab, (t) => { location.hash = `#us?t=${t}`; })));
  const periods = m.periods || ["1일", "1주", "1개월", "3개월", "6개월", "1년"];

  if (tab === "섹터") {
    const p = UI.get("us.sp", "1개월");
    const g = h("div", { class: "grid g2" });
    const k = card("섹터 ETF 수익률", "SPDR 섹터 ETF · SMH · IGV");
    const el = h("div", { class: "chart", style: { height: `${Math.max(280, (m.sectors || []).length * 28)}px` } });
    k.body.append(h("div", { class: "bar" }, seg(periods, p, (x) => { UI.set("us.sp", x); route(); })), el);
    requestAnimationFrame(() => barChart(el, (m.sectors || []).filter((x) => isNum(x[p])).map((x) => ({ name: `${x.name} ${x.t}`, v: x[p] }))));
    const t = card("섹터 ETF 표");
    t.body.append(table(m.sectors || [], [{ k: "name", t: "섹터", l: true }, { k: "t", t: "ETF", l: true }, ...periods.map((x) => pctCol(x, x, 10))], { sortKey: p }));
    g.append(k.el, t.el);
    return v.append(g);
  }

  indexPanel(v, m.index, { key: "us", src: "Yahoo Finance · 거래량 백만주", scale: 1e6, unit: "백만주", volLabel: "거래량" });
  if (rg && isNum(rg.score)) regimePanel(v, rg, { universe: "S&P 500 · 나스닥 100", guide: strategyGuide(rg, strat) });

  const g = h("div", { class: "grid g2" });
  const p = "1일";
  const k = card("섹터 ETF 등락", "1일");
  const el = h("div", { class: "chart", style: { height: `${Math.max(260, (m.sectors || []).length * 24)}px` } });
  k.body.append(el, h("a", { class: "more-link", href: "#us?t=섹터" }, "섹터 자세히 →"));
  requestAnimationFrame(() => barChart(el, (m.sectors || []).filter((x) => isNum(x[p])).map((x) => ({ name: `${x.name} ${x.t}`, v: x[p] }))));
  g.append(k.el);
  const rows = st?.rows || [];
  const byR = (f, desc = true) => [...rows].filter((r) => isNum(r[f])).sort((a, b) => (desc ? b[f] - a[f] : a[f] - b[f]));
  g.append(moversCard({ 상승: byR("r1d"), 하락: byR("r1d", false), "RS 상위": byR("rs") }, "us.mv", "S&P 500 + 나스닥 100"));
  v.append(secHead("오늘의 흐름"), g);
}

/* ───────── 스크리너 (국내·미국) ───────── */
const SCREENS = ["RS 순위", "모멘텀", "실적 가속", "저변동성", "VCP", "전략 성적표"];
const SCREEN_SUB = {
  "RS 순위": "상대강도(RS) 순위 · IBD 방식 백분위 1~99",
  "모멘텀": "12개월 수익률(최근 1개월 제외) 상위 10% · 가장 오래 검증된 가격 전략",
  "실적 가속": "영업이익이 1년 전보다 20% 이상 늘고 매출도 증가한 흑자 종목 · CAN SLIM의 C·A",
  "저변동성": "최근 60일 변동성 하위 20% · 하락장에서 덜 빠지는 방어 종목",
  "VCP": "미너비니 변동성 수축 패턴(VCP) 근사 후보",
  "전략 성적표": "과거 데이터로 각 전략을 매주 검사해 그 뒤 수익률을 시장 평균과 비교",
};

async function renderStrategy(v, kind, us_) {
  const d = await get(us_ ? "us_strategy.json" : "strategy.json");
  if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다. 다음 수집 후 채워집니다."));
  const liqTxt = us_ ? "S&P 500 + 나스닥 100" : "20일 평균 거래대금 10억원 이상 종목";
  const trendCol = { k: "trend", t: "추세", f: (x) => (x.trend ? h("span", { class: "pill on" }, "상승") : h("span", { class: "muted" }, "–")) };
  const common = [nameCol, { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (x) => priceFmt(x) }, pctCol("r1d", "1일")];
  const tail = [{ k: "rs", t: "RS", f: (x) => rsBadge(x.rs) }, pctCol("hi52", "52주 고점비", 30), { k: "per", t: "PER", f: (x) => (isNum(x.per) ? fmt(x.per, 1) : "–") }, { k: "cap", t: "시총", f: (x) => capFmt(x) }];

  if (kind === "전략 성적표") return renderScorecard(v, d.score, us_, liqTxt);
  const best = bestNow(d.score);
  let rows, cols, note;
  if (kind === "모멘텀") {
    rows = d.momentum || [];
    cols = [...common, pctCol("mom", "12-1개월", 100), trendCol, { k: "vol", t: "변동성", f: (x) => (isNum(x.vol) ? `${fmt(x.vol, 0)}%` : "–") }, ...tail];
    note = "모멘텀은 크게 오른 종목이 한동안 더 오르는 경향을 이용합니다. 추세가 꺾인(50일선 아래) 종목은 빼고 보는 편이 안전하고, 보통 한 달마다 종목을 바꿉니다. 하락장 직후 반등장에서는 크게 깨질 수 있습니다.";
  } else if (kind === "저변동성") {
    rows = d.lowvol || [];
    cols = [...common, { k: "vol", t: "변동성(연)", f: (x) => `${fmt(x.vol, 1)}%` }, pctCol("mom", "12-1개월", 50), trendCol, ...tail];
    note = "변동성이 낮은 종목은 하락장에서 덜 빠지는 경향이 있어 방어용으로 씁니다. 상승장에서는 시장보다 덜 오르는 경우가 많습니다.";
  } else {
    rows = d.accel || [];
    const accelOnly = UI.get("sc.acc", true);
    if (accelOnly) rows = rows.filter((x) => x.accel);
    const yo = (k) => ({ k, t: k === "op_yoy" ? "영업이익 YoY" : k === "op_yoy_prev" ? "직전 분기" : "2분기 전", f: (x) => (isNum(x[k]) ? pct(x[k], 0) : "–"), cls: (x) => sgn(x[k]) });
    cols = [nameCol, { k: "s", t: "섹터", l: true }, { k: "q", t: "분기", l: true }, yo("op_yoy"), yo("op_yoy_prev"), yo("op_yoy_prev2"), pctCol("rev_yoy", "매출 YoY", 50),
      { k: "opm", t: "영업이익률", f: (x) => (isNum(x.opm) ? `${fmt(x.opm, 1)}%` : "–") },
      { k: "accel", t: "가속", f: (x) => (x.accel ? h("span", { class: "pill on" }, "가속") : h("span", { class: "muted" }, "–")) }, ...tail];
    note = `${us_ ? "Yahoo Finance 분기 실적(최근 5~6분기)이라 직전 분기 비교가 비어 있는 종목이 많습니다." : "OpenDART 분기 실적 기준(연결 우선)."} 가속 = 이번 분기 증가율이 직전 분기보다 높음. 실적 발표 직후의 일회성 이익일 수 있으니 공시를 확인하세요. 아직 과거 분기가 충분히 쌓이지 않아 성적표에는 포함되지 않았습니다.`;
    v.append(h("div", { class: "bar" }, seg(["가속만", "전체"], accelOnly ? "가속만" : "전체", (x) => { UI.set("sc.acc", x === "가속만"); route(); })));
  }
  const sc = (d.score?.rows || []).find((r) => r.name === kind);
  v.append(h("div", { class: "card" },
    h("div", { class: "strat-head" },
      h("span", {}, `${fmt(rows.length)}종목 · ${liqTxt} · 기준일 ${d.asof}`),
      sc ? h("span", { class: "chip-stat" }, `과거 60일 초과수익 ${sc.ex60 > 0 ? "+" : ""}${fmt(sc.ex60, 1)}%p · 최근 ${sc.ex20_recent > 0 ? "+" : ""}${fmt(sc.ex20_recent, 1)}%p`) : null,
      best && best.name === kind ? h("span", { class: "pill on" }, "최근 성적 1위") : null),
    h("p", { class: "hint" }, note),
    rows.length ? table(rows, cols, { sortKey: null }) : h("div", { class: "empty" }, "조건을 만족하는 종목이 없습니다.")));
}

/** 최근 3개월 성적이 가장 좋은 전략 */
function bestNow(score) {
  const r = (score?.rows || []).filter((x) => isNum(x.ex20_recent));
  return r.length ? r.reduce((a, b) => (b.ex20_recent > a.ex20_recent ? b : a)) : null;
}

function renderScorecard(v, sc, us_, liqTxt) {
  if (!sc || !sc.rows) return v.append(h("div", { class: "empty" }, "성적표를 계산할 만큼 데이터가 쌓이지 않았습니다."));
  const best = bestNow(sc);
  const link = { "모멘텀": "모멘텀", "저변동성": "저변동성" };
  v.append(h("div", { class: "card" },
    h("div", { class: "strat-head" }, h("span", {}, `${sc.from} ~ ${sc.to} · ${sc.checks}회 검사 · ${liqTxt}`),
      h("span", { class: "chip-stat" }, `같은 기간 시장 평균 60일 수익률 ${pct(sc.base60, 1)}`)),
    table(sc.rows, [
      { k: "name", t: "전략", l: true, f: (x) => h("span", {}, link[x.name] ? h("a", { href: "#screen", onclick: (e) => { e.preventDefault(); UI.set("sc.k", link[x.name]); route(); } }, x.name) : x.name,
        best && best.name === x.name ? h("span", { class: "pill on", style: { marginLeft: "6px" } }, "최근 1위") : null) },
      { k: "desc", t: "조건", l: true, f: (x) => h("span", { class: "muted" }, x.desc) },
      { k: "ex60", t: "60일 초과수익", f: (x) => `${x.ex60 > 0 ? "+" : ""}${fmt(x.ex60, 2)}%p`, cls: (x) => sgn(x.ex60) },
      { k: "win", t: "시장을 이긴 회차", f: (x) => `${x.win}%` },
      { k: "hit", t: "종목 적중률", f: (x) => `${x.hit}%` },
      { k: "ex20_recent", t: `최근 20일 초과 (${md(sc.recent_from)}~)`, f: (x) => (isNum(x.ex20_recent) ? `${x.ex20_recent > 0 ? "+" : ""}${fmt(x.ex20_recent, 2)}%p` : "–"), cls: (x) => sgn(x.ex20_recent) },
      { k: "series", t: "회차별 60일 초과수익", l: true, f: (x) => h("span", { class: "ml-spark bars" }, svgBars(x.series)) },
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

/* ───────── 스크리너 (RS 순위 · VCP, 국내·미국) ───────── */
async function renderScreen(v, params) {
  const mk = params.get("m") || UI.get("sc.m", "국내");
  const kind = params.get("k") || UI.get("sc.k", "RS 순위");
  UI.set("sc.m", mk); UI.set("sc.k", kind);
  const us_ = mk === "미국";
  v.append(pageHead("스크리너", SCREEN_SUB[kind] || "",
    h("div", { class: "head-tabs" }, seg(["국내", "미국"], mk, (x) => { UI.set("sc.m", x); location.hash = "#screen"; route(); }),
      seg(SCREENS, kind, (x) => { UI.set("sc.k", x); location.hash = "#screen"; route(); }))));
  if (["모멘텀", "저변동성", "실적 가속", "전략 성적표"].includes(kind)) return renderStrategy(v, kind, us_);

  if (kind === "VCP") {
    const d = await get(us_ ? "us_vcp.json" : "vcp.json");
    if (!d) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
    const r = d.rules || {};
    const tier = UI.get("sc.vt", "전체");
    const rows = d.rows.filter((x) => tier === "전체" || (x.tier || "확인") === tier);
    const fn = d.funnel ? Object.entries(d.funnel) : [];
    const nT = (x) => (x.tier ? x.tier : "확인");
    v.append(h("div", { class: "card" },
      fn.length ? h("div", { class: "funnel" }, fn.map(([k, n], i) => h("span", { class: "fn-step" }, i ? h("i", {}, "→") : null, h("b", { class: "mono" }, fmt(n)), " ", k))) : null,
      h("details", { class: "more lead" }, h("summary", {}, `조건 보기 · 기준일 ${d.asof}`),
        h("ul", { class: "method" },
          h("li", {}, `추세: 종가 > 50일 > 150일 > 200일선, 200일선이 한 달 전보다 높음 · RS ${r.rs_min} 이상 · 52주 고점 대비 ${r.from_high}% 이내`),
          h("li", {}, `베이스: 최근 ${r.base_max ?? 130}거래일 최고점에서 ${r.base_min ?? 15}거래일 이상 지난 조정 구간`),
          h("li", {}, `조정 찾기: 고가·저가로 최소 ${r.swing ?? 4}%(변동성 큰 종목은 더 크게) 이상 되돌린 고점·저점을 이어 조정을 나눔`),
          h("li", {}, `수축: 첫 조정 ${r.first_min ?? 8}~${r.first_max ?? 50}%로 (거의) 가장 깊고, 마지막 조정이 (거의) 가장 얕으며, 중간에 다시 크게 넓어지지 않음`),
          h("li", {}, `확인: 마지막 조정 ${r.last_max}% 이하 + 최근 10일 거래대금이 50일 평균의 ${Math.round(r.dryup * 100)}% 이하 + 주가가 피벗(마지막 고점) 아래 ${r.pivot_below ?? 12}% ~ 위 ${r.pivot_above ?? 5}% 사이`),
          h("li", {}, `관찰: 마지막 조정이 ${r.watch_last ?? 15}% 이하이지만 10%보다 크거나, 거래대금이 아직 덜 마른 종목`),
          h("li", {}, "기계적인 근사라 실제 판단 전에는 차트로 꼭 확인하세요"))),
      h("div", { class: "bar" }, seg(["전체", "확인", "관찰"], tier, (x) => { UI.set("sc.vt", x); route(); })),
      rows.length ? table(rows, [nameCol, { k: "tier", t: "단계", l: true, f: (x) => h("span", { class: `pill ${nT(x) === "확인" ? "on" : ""}` }, nT(x)) },
        { k: "s", t: "섹터", l: true }, { k: "p", t: "종가", f: (x) => priceFmt(x) }, { k: "rs", t: "RS", f: (x) => rsBadge(x.rs) },
        { k: "depths", t: "조정 폭 (T)", l: true, f: (x) => h("span", { class: "mono" }, x.depths.map((y) => `${y}%`).join(" → "), h("small", { class: "muted" }, ` ${x.depths.length}T`)) },
        { k: "base", t: "베이스", f: (x) => (isNum(x.base) ? `${Math.round(x.base / 5)}주` : "–") },
        { k: "dry", t: "거래대금 변화", f: (x) => pct(x.dry, 0), cls: (x) => (x.dry <= (r.dryup - 1) * 100 ? "down" : "") },
        { k: "pivot", t: "피벗", f: (x) => priceFmt(x, x.pivot) },
        { k: "to_pivot", t: "피벗까지", f: (x) => (x.to_pivot < 0 ? h("span", { class: "up" }, `돌파 ${fmt(-x.to_pivot, 1)}%`) : `${fmt(x.to_pivot, 1)}% 남음`) },
        { k: "cap", t: "시총", f: (x) => capFmt(x) }], { sortKey: null })
        : h("div", { class: "empty" }, "조건을 만족하는 종목이 없습니다.")));
    return;
  }

  const st = await get(us_ ? "us_stocks.json" : "stocks.json");
  if (!st) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const key = us_ ? "sc.fu" : "sc.fk";
  const s = UI.get(key, { q: "", m: "전체", sec: "전체", min: 0, cap: 0 });
  if (params.get("q")) s.q = params.get("q");
  const secs = ["전체", ...new Set(st.rows.map((r) => r.s))].sort();
  const caps = us_ ? [[0, "시총 전체"], [100, "$10B 이상"], [500, "$50B 이상"], [2000, "$200B 이상"]]
    : [[0, "시총 전체"], [1000, "1,000억 이상"], [5000, "5,000억 이상"], [10000, "1조 이상"]];
  const out = h("div");
  const apply = () => {
    UI.set(key, s);
    const q = s.q.trim().toLowerCase();
    const rows = st.rows.filter((r) => (!q || r.n.toLowerCase().includes(q) || r.c.toLowerCase().includes(q))
      && (s.m === "전체" || r.m === s.m) && (s.sec === "전체" || r.s === s.sec)
      && (!s.min || (r.rs ?? 0) >= s.min) && (!s.cap || (r.cap ?? 0) >= s.cap));
    out.replaceChildren(table(rows, [nameCol, ...(us_ ? [] : [{ k: "m", t: "시장", l: true }]), { k: "s", t: "섹터", l: true },
      { k: "p", t: "종가", f: (r) => priceFmt(r) }, pctCol("r1d", "1일"), { k: "rs", t: "RS", f: (r) => rsBadge(r.rs) },
      { k: "rs_chg", t: "RS 1주", f: (r) => (isNum(r.rs_chg) ? `${r.rs_chg > 0 ? "+" : ""}${fmt(r.rs_chg)}` : "–"), cls: (r) => sgn(r.rs_chg) },
      pctCol("r3m", "3개월", 30), pctCol("hi52", "52주 고점비", 30), pctCol("ma200", "200일선 이격", 30),
      { k: "per", t: "PER", f: (r) => (isNum(r.per) ? fmt(r.per, 1) : "–") }, { k: "cap", t: "시총", f: (r) => capFmt(r) }], { sortKey: "rs" }),
    h("div", { class: "hint" }, `${fmt(rows.length)}종목 중 상위 300개 · RS = 최근 3개월에 2배 가중한 1년 수익률의 백분위`));
  };
  const sel = (opts, k2) => h("select", { onchange: (e) => { s[k2] = e.target.value; apply(); } }, opts.map((o) => h("option", { selected: s[k2] === o ? true : null }, o)));
  v.append(h("div", { class: "card" }, h("div", { class: "bar filters" },
    h("input", { placeholder: us_ ? "종목명·티커 검색" : "종목명·코드 검색", value: s.q, oninput: (e) => { s.q = e.target.value; apply(); } }),
    us_ ? null : sel(["전체", "KOSPI", "KOSDAQ"], "m"), sel(secs, "sec"),
    h("select", { onchange: (e) => { s.min = +e.target.value; apply(); } }, [0, 70, 80, 90].map((x) => h("option", { value: x, selected: s.min === x ? true : null }, x ? `RS ${x} 이상` : "RS 전체"))),
    h("select", { onchange: (e) => { s.cap = +e.target.value; apply(); } }, caps.map(([x, l]) => h("option", { value: x, selected: s.cap === x ? true : null }, l)))), out));
  apply();
}

/* ───────── 종목 ───────── */
async function renderStock(v, params) {
  const [kr, us] = await Promise.all([get("stocks.json"), get("us_stocks.json")]);
  const rows = [...(kr?.rows || []), ...(us?.rows || [])];
  if (!rows.length) return v.append(h("div", { class: "empty" }, "데이터가 아직 없습니다."));
  const byCode = Object.fromEntries(rows.map((r) => [r.c, r]));
  const code = params.get("c") || UI.get("stk.c", rows[0].c);
  const r = byCode[code];
  UI.set("stk.c", r ? code : rows[0].c);
  const list = h("datalist", { id: "stk-list" }, rows.map((x) => h("option", { value: `${x.n} · ${x.c}` })));
  const go = (val) => {
    const t = val.trim(); const m = /·\s*(\S+)$/.exec(t);
    const hit = (m && byCode[m[1]]) || byCode[t.toUpperCase()] || rows.find((x) => x.n === t);
    if (hit) location.hash = `#stock?c=${hit.c}`;
  };
  const search = h("div", { class: "search" }, h("input", { list: "stk-list", placeholder: "종목명·코드·티커 검색", onchange: (e) => go(e.target.value), onkeydown: (e) => e.key === "Enter" && go(e.target.value) }), list);
  if (!r) return v.append(pageHead("종목", "", search), h("div", { class: "empty" }, `종목 ${code} 을(를) 찾을 수 없습니다.`));
  const us_ = isUS(r);

  v.append(h("div", { class: "page-head" },
    h("div", { class: "stock-title" },
      h("h1", {}, r.n, h("small", {}, `${r.c} · ${us_ ? "미국" : r.m} · ${r.s}`)),
      h("div", { class: "price" }, h("b", {}, priceFmt(r)), h("span", { class: sgn(r.r1d) }, ` ${pct(r.r1d)}`))),
    search));
  v.append(h("div", { class: "card facts-row" },
    fact("RS 점수", rsBadge(r.rs), isNum(r.rs_chg) ? `1주 ${r.rs_chg > 0 ? "+" : ""}${fmt(r.rs_chg)}` : ""),
    fact("52주 고점 대비", pct(r.hi52, 1), "", sgn(r.hi52)),
    fact("200일선 이격", pct(r.ma200, 1), "", sgn(r.ma200)),
    fact("시가총액", capFmt(r)),
    fact("PER · PBR", `${isNum(r.per) ? fmt(r.per, 1) : "–"} · ${isNum(r.pbr) ? fmt(r.pbr, 2) : "–"}`),
    fact("20일 평균 거래대금", capFmt(r, "val20"))));

  // 차트: 최근 1년 + 과거(최대 5년)를 함께 불러 이어 붙인다
  const ver = encodeURIComponent(META ? META.generated : "");
  const [recent, arch] = await Promise.all([
    fetch(`data/charts/${code}.json?v=${ver}`).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    fetch(`data/charts_arch/${code}.json?v=${ver}`).then((x) => (x.ok ? x.json() : null)).catch(() => null)]);
  const box = h("div", { class: "card chart-card" });
  v.append(box);
  if (!recent || !window.LightweightCharts) return box.append(h("div", { class: "empty" }, "차트 데이터가 없습니다."));
  const data = joinBars(arch, recent);
  const span = UI.get("stk.span", "1년");
  const tools = [["none", "커서"], ["trend", "추세선"], ["hline", "수평선"]];
  const drawBar = h("div", { class: "draw-tools" });
  const legend = h("div", { class: "legend mono" });
  const el = h("div", { class: "stock-chart" });
  box.append(
    h("div", { class: "toolbar" }, seg(["3개월", "6개월", "1년", "3년", "5년"], span, (p) => { UI.set("stk.span", p); stockChart && stockChart.showDays(SPAN_DAYS[p]); box.querySelectorAll(".toolbar .seg button").forEach((b) => b.classList.toggle("on", b.textContent === p)); }),
      h("span", { class: "grow" }), drawBar),
    h("div", { class: "toolbar sub" }, maChips(), h("span", { class: "grow" }), h("span", { class: "src" }, `${data.d[0]} ~ · 수정주가 · 거래대금 ${us_ ? "백만달러" : "억원"}`)),
    legend, el);
  requestAnimationFrame(() => {
    stockChart = window.StockChart.mount(el, legend, data, { code, draw: true, unit: us_ ? "M$" : "억", digits: us_ ? 2 : 0, days: SPAN_DAYS[span] });
    const redraw = () => {
      drawBar.replaceChildren(
        h("div", { class: "seg" }, tools.map(([m, l]) => h("button", { class: stockChart.mode === m ? "on" : null, onclick: () => { stockChart.setMode(m); redraw(); } }, l))),
        h("button", { class: "ghost", title: "되돌리기", onclick: () => stockChart.undo(), disabled: stockChart.count ? null : true }, "↶"),
        h("button", { class: "ghost", title: "모두 지우기", onclick: () => stockChart.clear(), disabled: stockChart.count ? null : true }, "지우기"),
        ...(stockChart.pending ? [h("span", { class: "draw-status" }, "두 번째 지점을 누르세요")] : []));
    };
    stockChart.onChange(redraw);
    redraw();
  });
  await positionSizer(v, r, data);
  companyInfo(v, r, recent.fin);
}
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
  return out;
}

/* ───────── 기업 정보 ───────── */
function companyInfo(v, r, fin) {
  const us_ = isUS(r);
  v.append(secHead("기업 정보", h("span", { class: "src" }, us_ ? "Yahoo Finance" : "KRX · OpenDART")));
  if (!fin) return v.append(h("div", { class: "card" }, h("div", { class: "empty" }, us_ ? "아직 실적을 받지 못한 종목입니다. 미국 실적은 하루 120종목씩 채워집니다." : "실적 데이터가 없습니다.")));
  const val = fin.val || {};
  const unit = us_ ? "백만달러" : "억원";
  const money = (x) => (isNum(x) ? (us_ ? `$${fmt(x)}M` : eok(x)) : "–");
  const ttm = (a) => { const x = (a || []).slice(-4); return x.length === 4 && x.every(isNum) ? x.reduce((p, c) => p + c, 0) : null; };
  const niTTM = ttm(fin.ni);
  const roe = val.roe ?? (isNum(niTTM) && fin.equity > 0 ? niTTM / fin.equity * 100 : null);
  const debt = fin.liab && fin.equity > 0 ? fin.liab / fin.equity * 100 : null;
  v.append(h("div", { class: "card facts-row" },
    fact("PER", isNum(val.per) ? `${fmt(val.per, 1)}배` : val.loss ? "적자" : "–",
      us_ ? "최근 4분기 EPS" : val.basis === "ttm" ? `최근 4분기 순이익 기준${isNum(val.per_krx) ? ` · KRX 공시 ${fmt(val.per_krx, 1)}배(직전 연도)` : ""}` : "KRX 공시(직전 연도)"),
    fact("PBR", isNum(val.pbr) ? `${fmt(val.pbr, 2)}배` : "–", !us_ && isNum(val.pbr_krx) && val.pbr !== val.pbr_krx ? `최근 분기 자본 기준 · KRX ${fmt(val.pbr_krx, 2)}배` : ""),
    fact("EPS", isNum(val.eps) ? (us_ ? `$${fmt(val.eps, 2)}` : fmt(val.eps)) : "–", us_ ? "" : "직전 사업연도"),
    fact("배당수익률", isNum(val.div) ? `${fmt(val.div, 2)}%` : "–"),
    fact("ROE", isNum(roe) ? `${fmt(roe, 1)}%` : "–", isNum(roe) && !val.roe ? "최근 4분기" : ""),
    fact("부채비율", isNum(debt) ? `${fmt(debt, 0)}%` : "–", fin.asof ? `${fin.asof} 기준` : "")));
  if (!fin.q || !fin.rev) return;
  // 값이 있는 분기만
  const idx = fin.q.map((_, i) => i).filter((i) => isNum(fin.rev[i]) || isNum(fin.op?.[i]));
  if (!idx.length) return;
  const q = idx.map((i) => fin.q[i]);
  const pickA = (a) => idx.map((i) => (a ? a[i] : null));
  const g = h("div", { class: "grid g2" });
  const c1 = card("분기 매출액", unit), c2 = card("분기 영업이익", unit);
  const e1 = h("div", { class: "chart", style: { height: "200px" } }), e2 = h("div", { class: "chart", style: { height: "200px" } });
  c1.body.append(e1); c2.body.append(e2); g.append(c1.el, c2.el); v.append(g);
  requestAnimationFrame(() => { colChart(e1, q, pickA(fin.rev), false); colChart(e2, q, pickA(fin.op), true); });
  const yoy = (a, i) => (i >= 4 && isNum(a?.[i]) && isNum(a?.[i - 4]) && a[i - 4] > 0 ? (a[i] / a[i - 4] - 1) * 100 : null);
  const rowsT = idx.map((i) => ({ q: fin.q[i], rev: fin.rev[i], op: fin.op?.[i], ni: fin.ni?.[i],
    opm: isNum(fin.op?.[i]) && fin.rev[i] > 0 ? fin.op[i] / fin.rev[i] * 100 : null, ry: yoy(fin.rev, i), oy: yoy(fin.op, i) })).reverse();
  const hasYoY = rowsT.some((x) => isNum(x.ry));
  v.append(h("div", { class: "card" }, table(rowsT, [{ k: "q", t: "분기", l: true }, { k: "rev", t: `매출액 (${unit})`, f: (x) => fmt(x.rev) },
    { k: "op", t: "영업이익", f: (x) => fmt(x.op), cls: (x) => sgn(x.op) }, { k: "opm", t: "영업이익률", f: (x) => (isNum(x.opm) ? `${fmt(x.opm, 1)}%` : "–") },
    { k: "ni", t: "순이익", f: (x) => fmt(x.ni), cls: (x) => sgn(x.ni) }, ...(hasYoY ? [pctCol("ry", "매출 YoY", 50), pctCol("oy", "영업이익 YoY", 100)] : [])], { sortKey: null }),
  h("div", { class: "hint" }, `자산 ${money(fin.assets)} · 부채 ${money(fin.liab)} · 자본 ${money(fin.equity)} · ${us_ ? "최근 4~5분기" : "연결 우선, 4분기는 연간에서 1~3분기를 빼서 계산"}`)));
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
    series: [{ type: "bar", barMaxWidth: 36, data: values.map((x) => ({ value: x, itemStyle: { color: signColor ? (x >= 0 ? up : down) : base, borderRadius: x >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } })) }],
  });
}

/* ───────── 매크로: 목록 + 큰 차트 하나 ───────── */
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
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
async function positionSizer(v, r, data) {
  const us_ = isUS(r);
  const rg = await get(us_ ? "us_regime.json" : "regime.json");
  const cfg = LS.get(`dk.ps.${us_ ? "us" : "kr"}`, { acct: us_ ? 10000 : 10000000, risk: 1, cap: 25 });
  const lows = (data.l || data.c).slice(-10).filter(isNum);
  const low10 = lows.length ? Math.min(...lows) : null;
  const ma50 = data.c.length >= 50 ? data.c.slice(-50).reduce((a, b) => a + b, 0) / 50 : null;
  const st = { entry: r.p, stop: Math.round(r.p * 0.93 * (us_ ? 100 : 1)) / (us_ ? 100 : 1) };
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
      h("div", { class: "bar" }, h("button", { class: "ghost", onclick: (e) => {
        addTrade({ c: r.c, n: r.n, m: r.m, entry, stop, qty, date: today(), target: entry + 2 * per, note: "" });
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
    out);
  v.append(k.el);
  calc();
}

/* ───────── 매매 일지 (이 브라우저에만 저장) ───────── */
const JKEY = "dk.journal";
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
  const rOf = (t, p) => (isNum(p) ? (p - t.entry) / (t.entry - t.stop) : null);
  const open = j.filter((t) => t.status === "open"), closed = j.filter((t) => t.status === "closed");
  const mk = (t) => ({ ...t, m: px[t.c]?.m || t.m });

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
    { k: "id", t: "", f: (x) => h("span", { class: "row-act" },
      h("button", { class: "ghost", title: "손절가를 매수가로 올리기", onclick: (e) => { e.stopPropagation(); const t = j.find((y) => y.id === x.id); t.stop = t.entry; save(); } }, "본전 손절"),
      h("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); const t = j.find((y) => y.id === x.id); Object.assign(t, { status: "closed", exit: isNum(x.p) ? x.p : t.entry, exitDate: today() }); save(); } }, "현재가 매도"),
      h("button", { class: "ghost", title: "삭제", onclick: (e) => { e.stopPropagation(); j = j.filter((y) => y.id !== x.id); save(); } }, "×")) }], { sortKey: null }));
  v.append(k1.el);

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
  if (closed.length) {
    const k2 = card("마감한 매매");
    k2.body.append(table(closed.map((t) => ({ ...mk(t), ret: (t.exit / t.entry - 1) * 100, r: rOf(t, t.exit) })).reverse(), [
      nameCol, { k: "date", t: "매수일", l: true }, { k: "exitDate", t: "매도일", l: true },
      { k: "entry", t: "매수가", f: (x) => priceFmt(x, x.entry) }, { k: "exit", t: "매도가", f: (x) => priceFmt(x, x.exit) },
      pctCol("ret", "수익률", 20), { k: "r", t: "R", f: (x) => `${x.r > 0 ? "+" : ""}${fmt(x.r, 2)}R`, cls: (x) => sgn(x.r) },
      { k: "note", t: "메모", l: true, f: (x) => h("input", { class: "note-in", value: x.note || "", placeholder: "무엇을 잘했고 무엇을 놓쳤나", onclick: (e) => e.stopPropagation(),
        onchange: (e) => { const t = j.find((y) => y.id === x.id); t.note = e.target.value; LS.set(JKEY, j); } }) },
      { k: "id", t: "", f: (x) => h("button", { class: "ghost", onclick: (e) => { e.stopPropagation(); j = j.filter((y) => y.id !== x.id); save(); } }, "×") }], { sortKey: null }));
    v.append(k2.el);
  }
  v.append(h("p", { class: "hint" }, "기록은 이 기기의 이 브라우저에만 남습니다. 다른 기기에서 보려면 '내보내기'로 파일을 받아 '가져오기' 하세요."));
}

/* ───────── 라우터 ───────── */
const PAGES = { kr: renderKR, us: renderUS, screen: renderScreen, stock: renderStock, macro: renderMacro, journal: renderJournal };
const ALIAS = { market: "kr", sector: "kr?t=섹터", rs: "screen?k=RS 순위", vcp: "screen?k=VCP" };   // 예전 주소 호환
async function route() {
  let [id, qs] = decodeURIComponent(location.hash.slice(1) || "kr").split("?");
  if (ALIAS[id]) { [id, qs] = ALIAS[id].split("?"); }
  const page = PAGES[id] ? id : "kr";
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
