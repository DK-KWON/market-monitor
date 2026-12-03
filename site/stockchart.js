/* 봉 차트: TradingView Lightweight Charts(Apache 2.0) 위에 캔들·이동평균·거래대금과
 * 간단한 그리기 도구(추세선·수평선)를 얹는다. 그린 선은 이 브라우저(localStorage)에 종목별로 저장된다.
 *
 *   StockChart.mount(el, legendEl, data, { code, draw: true, ma: [20, 60, 120], unit: "억" })
 *   data = { d: [날짜], o, h, l, c: [가격], a: [거래대금] }
 */
(function () {
  "use strict";
  const MA_ALL = [5, 10, 20, 60, 120, 200];
  const MA_COLOR = { 5: "#ee7fac", 10: "#f2a600", 20: "#f47230", 60: "#00b894", 120: "#9887ef", 200: "#8d99a6" };
  const DRAW_KEY = (code) => `dk.draw.${code}`;
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } };

  function sma(vals, n) {
    const out = []; let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      out.push(i >= n - 1 ? sum / n : null);
    }
    return out;
  }

  function mount(el, legendEl, data, opts = {}) {
    const LC = window.LightweightCharts;
    const code = opts.code || "";
    const digits = opts.digits ?? 0;
    const up = css("--up"), down = css("--down"), line = css("--line"), text = css("--text-3"), accent = css("--accent");
    const nf = (x) => (x == null ? "–" : Number(x).toLocaleString("ko-KR", { minimumFractionDigits: digits, maximumFractionDigits: digits }));
    const chart = LC.createChart(el, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: text, fontFamily: "IBM Plex Mono, monospace", fontSize: 11 },
      grid: { vertLines: { color: line }, horzLines: { color: line } },
      rightPriceScale: { borderColor: line, scaleMargins: { top: 0.06, bottom: data.a ? 0.24 : 0.06 } },
      timeScale: { borderColor: line, rightOffset: 4 },
      crosshair: { mode: 0 },
      localization: { locale: "ko-KR", priceFormatter: (x) => (x < 0 ? "" : nf(x)) },
    });

    let n = data.d.length;
    const hasOHLC = !!(data.o && data.h && data.l);
    const bars = data.d.map((t, i) => {
      const c = data.c[i];
      const o = hasOHLC && data.o[i] != null ? data.o[i] : (i ? data.c[i - 1] : c);
      const h = hasOHLC && data.h[i] != null ? Math.max(data.h[i], o, c) : Math.max(o, c);
      const l = hasOHLC && data.l[i] != null ? Math.min(data.l[i], o, c) : Math.min(o, c);
      return { time: t, open: o, high: h, low: l, close: c };
    });
    const main = chart.addCandlestickSeries({ upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, priceLineVisible: false });
    main.setData(bars);
    let volSeries = null;

    // 이동평균: 선택한 기간만 표시 (선택은 브라우저에 저장, 모든 차트 공통)
    const maSeries = {};
    function setMA(list) {
      for (const p of Object.keys(maSeries)) if (!list.includes(+p)) { chart.removeSeries(maSeries[p]); delete maSeries[p]; }
      for (const p of list) {
        if (maSeries[p] || p > n) continue;
        const s = chart.addLineSeries({ color: MA_COLOR[p] || accent, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        const v = sma(data.c, p);
        s.setData(data.d.map((t, i) => (v[i] == null ? { time: t } : { time: t, value: v[i] })));
        maSeries[p] = s;
      }
      legend(null);
    }

    if (data.a) {
      const vol = volSeries = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      volSeries = vol;
      vol.setData(data.d.map((t, i) => ({ time: t, value: data.a[i] || 0, color: (bars[i].close >= bars[i].open ? up : down) + "66" })));
    }
    function showDays(days) {
      chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - days), to: n + 3 });
    }
    showDays(opts.days || 130);

    // 범례
    const indexOf = {}; data.d.forEach((t, i) => (indexOf[t] = i));
    function legend(i) {
      if (!legendEl) return;
      if (i == null || i < 0 || i >= n) i = n - 1;
      const b = bars[i];
      const chg = i > 0 ? (b.close / bars[i - 1].close - 1) * 100 : null;
      legendEl.innerHTML = `<span>${b.time}</span><span>시 ${nf(b.open)}</span><span>고 ${nf(b.high)}</span><span>저 ${nf(b.low)}</span>` +
        `<span>종 <b>${nf(b.close)}</b></span>` + (chg == null ? "" : `<span class="${chg > 0 ? "up" : chg < 0 ? "down" : ""}">${chg > 0 ? "+" : ""}${chg.toFixed(2)}%</span>`) +
        (data.a ? `<span>${opts.volLabel || "거래대금"} ${data.a[i] == null ? "–" : Math.round(data.a[i]).toLocaleString("ko-KR") + (opts.unit || "억")}</span>` : "") +
        Object.keys(maSeries).sort((a, b) => a - b).map((p) => `<span style="color:${MA_COLOR[p]}">MA${p}</span>`).join("");
    }
    chart.subscribeCrosshairMove((p) => legend(p && p.time ? indexOf[p.time] : null));
    setMA(opts.ma || load("dk.ma", [20, 60, 120]));

    // 실시간: 오늘 봉을 추가하거나 고침 (q: {value, open, high, low, tval(원)}, day: "YYYY-MM-DD")
    function liveBar(q, day) {
      if (!q || !(q.value > 0)) return;
      const last = bars[bars.length - 1];
      if (last && last.time > day) return;
      const o = q.open > 0 ? q.open : q.value, hi = Math.max(q.high || 0, o, q.value), lo = Math.min(q.low > 0 ? q.low : q.value, o, q.value);
      const bar = { time: day, open: o, high: hi, low: lo, close: q.value };
      if (last && last.time === day) { bars[bars.length - 1] = bar; data.c[data.c.length - 1] = q.value; }
      else { bars.push(bar); data.d.push(day); data.c.push(q.value); if (data.a) data.a.push(null); indexOf[day] = bars.length - 1; }
      n = bars.length;
      main.update({ ...bar });
      if (data.a && q.tval > 0) { data.a[n - 1] = q.tval / 1e8; volSeries?.update({ time: day, value: data.a[n - 1], color: (bar.close >= bar.open ? up : down) + "66" }); }
      for (const [p, s] of Object.entries(maSeries)) { const k = +p; if (n >= k) s.update({ time: day, value: data.c.slice(n - k).reduce((a, b) => a + b, 0) / k }); }
      legend(null);
    }

    const api = {
      setMA, showDays, live: liveBar, destroy() { chart.remove(); },
      setMode() {}, mode: "none", pending: false, count: 0, onChange() {}, undo() {}, clear() {},
    };
    if (!opts.draw) return api;

    // ── 그리기 ──
    let mode = "none", pending = null, onChange = null;
    let drawings = load(DRAW_KEY(code), []);
    const live = [];
    function draw(d) {
      if (d.type === "hline") {
        return { kind: "pl", obj: main.createPriceLine({ price: d.p, color: accent, lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: "" }) };
      }
      const s = chart.addLineSeries({ color: accent, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
      s.setData([{ time: d.t1, value: d.p1 }, { time: d.t2, value: d.p2 }].sort((a, b) => (a.time < b.time ? -1 : 1)));
      return { kind: "series", obj: s };
    }
    const undraw = (x) => (x.kind === "pl" ? main.removePriceLine(x.obj) : chart.removeSeries(x.obj));
    drawings.forEach((d) => live.push(draw(d)));
    const commit = (d) => { drawings.push(d); live.push(draw(d)); save(DRAW_KEY(code), drawings); onChange && onChange(); };

    chart.subscribeClick((p) => {
      if (mode === "none" || !p || !p.point || !p.time) return;
      const price = main.coordinateToPrice(p.point.y);
      if (price == null) return;
      if (mode === "hline") { commit({ type: "hline", p: price }); return; }
      if (!pending) { pending = { t: p.time, p: price }; main.setMarkers([{ time: p.time, position: "inBar", color: accent, shape: "circle", text: "" }]); onChange && onChange(); return; }
      if (pending.t !== p.time) commit({ type: "trend", t1: pending.t, p1: pending.p, t2: p.time, p2: price });
      pending = null; main.setMarkers([]); onChange && onChange();
    });

    return {
      setMA, showDays, live: liveBar, destroy() { chart.remove(); },
      setMode(m) { mode = m; pending = null; main.setMarkers([]); el.style.cursor = m === "none" ? "" : "crosshair"; },
      get mode() { return mode; },
      get pending() { return !!pending; },
      get count() { return drawings.length; },
      onChange(fn) { onChange = fn; },
      undo() { if (!drawings.length) return; drawings.pop(); undraw(live.pop()); save(DRAW_KEY(code), drawings); onChange && onChange(); },
      clear() { while (live.length) undraw(live.pop()); drawings = []; save(DRAW_KEY(code), drawings); onChange && onChange(); },
    };
  }

  window.StockChart = { mount, MA_ALL, MA_COLOR, loadMA: () => load("dk.ma", [20, 60, 120]), saveMA: (l) => save("dk.ma", l) };
})();
