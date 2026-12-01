/* 종목 차트: TradingView Lightweight Charts(Apache 2.0) 위에 캔들·이동평균·거래대금과
 * 간단한 그리기 도구(추세선·수평선)를 얹는다. 그린 선은 이 브라우저(localStorage)에 종목별로 저장된다. */
(function () {
  "use strict";
  const KEY = (code) => `dk.draw.${code}`;
  const MA = [[20, "#f47230"], [60, "#00b894"], [120, "#9887ef"]];
  const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const load = (code) => { try { return JSON.parse(localStorage.getItem(KEY(code))) || []; } catch { return []; } };
  const save = (code, a) => { try { localStorage.setItem(KEY(code), JSON.stringify(a)); } catch { /* 저장 불가 */ } };

  function sma(vals, n) {
    const out = []; let sum = 0;
    for (let i = 0; i < vals.length; i++) {
      sum += vals[i];
      if (i >= n) sum -= vals[i - n];
      out.push(i >= n - 1 ? sum / n : null);
    }
    return out;
  }

  function mount(el, legendEl, data, code) {
    const LC = window.LightweightCharts;
    const up = css("--up"), down = css("--down"), line = css("--line"), text = css("--text-3"), accent = css("--accent");
    const chart = LC.createChart(el, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: text, fontFamily: "IBM Plex Mono, monospace", fontSize: 11 },
      grid: { vertLines: { color: line }, horzLines: { color: line } },
      rightPriceScale: { borderColor: line, scaleMargins: { top: 0.06, bottom: 0.26 } },
      timeScale: { borderColor: line, rightOffset: 4 },
      crosshair: { mode: 0 },
      localization: { locale: "ko-KR", priceFormatter: (p) => Math.round(p).toLocaleString("ko-KR") },
    });

    const n = data.d.length;
    const hasOHLC = !!(data.o && data.h && data.l);
    const bars = data.d.map((t, i) => {
      const c = data.c[i];
      const o = hasOHLC && data.o[i] != null ? data.o[i] : c;
      const h = hasOHLC && data.h[i] != null ? Math.max(data.h[i], o, c) : Math.max(o, c);
      const l = hasOHLC && data.l[i] != null ? Math.min(data.l[i], o, c) : Math.min(o, c);
      return { time: t, open: o, high: h, low: l, close: c };
    });
    const main = chart.addCandlestickSeries({ upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, priceLineVisible: false });
    main.setData(bars);

    const maSeries = MA.map(([p, color]) => {
      const s = chart.addLineSeries({ color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      const v = sma(data.c, p);
      s.setData(data.d.map((t, i) => (v[i] == null ? { time: t } : { time: t, value: v[i] })));
      return s;
    });

    if (data.a) {
      const vol = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
      chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      vol.setData(data.d.map((t, i) => ({ time: t, value: data.a[i] || 0, color: (bars[i].close >= bars[i].open ? up : down) + "66" })));
    }
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 130), to: n + 3 });

    // 범례: 커서 위치의 시가·고가·저가·종가·거래대금
    const fmt = (x) => (x == null ? "–" : Math.round(x).toLocaleString("ko-KR"));
    function legend(i) {
      if (i == null || i < 0 || i >= n) i = n - 1;
      const b = bars[i];
      const chg = i > 0 ? (b.close / bars[i - 1].close - 1) * 100 : null;
      legendEl.innerHTML = `<span>${b.time}</span><span>시 ${fmt(b.open)}</span><span>고 ${fmt(b.high)}</span><span>저 ${fmt(b.low)}</span>` +
        `<span>종 <b>${fmt(b.close)}</b></span>` + (chg == null ? "" : `<span class="${chg > 0 ? "up" : chg < 0 ? "down" : ""}">${chg > 0 ? "+" : ""}${chg.toFixed(2)}%</span>`) +
        (data.a ? `<span>거래대금 ${fmt(data.a[i])}억</span>` : "") +
        MA.map(([p, c]) => `<span style="color:${c}">MA${p}</span>`).join("");
    }
    const indexOf = {}; data.d.forEach((t, i) => (indexOf[t] = i));
    chart.subscribeCrosshairMove((p) => legend(p && p.time ? indexOf[p.time] : null));
    legend(null);

    // ── 그리기 ──
    let mode = "none", pending = null, onChange = null;
    let drawings = load(code);
    const live = [];   // 화면에 그려진 객체 (drawings 와 같은 순서)

    function draw(d) {
      if (d.type === "hline") {
        return { kind: "pl", obj: main.createPriceLine({ price: d.p, color: accent, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: "" }) };
      }
      const s = chart.addLineSeries({ color: accent, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
      const pts = [{ time: d.t1, value: d.p1 }, { time: d.t2, value: d.p2 }].sort((a, b) => (a.time < b.time ? -1 : 1));
      s.setData(pts);
      return { kind: "series", obj: s };
    }
    function undraw(x) { if (x.kind === "pl") main.removePriceLine(x.obj); else chart.removeSeries(x.obj); }
    drawings.forEach((d) => live.push(draw(d)));

    function commit(d) { drawings.push(d); live.push(draw(d)); save(code, drawings); onChange && onChange(); }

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
      setMode(m) { mode = m; pending = null; main.setMarkers([]); el.style.cursor = m === "none" ? "" : "crosshair"; },
      get mode() { return mode; },
      get pending() { return !!pending; },
      get count() { return drawings.length; },
      onChange(fn) { onChange = fn; },
      undo() { if (!drawings.length) return; drawings.pop(); undraw(live.pop()); save(code, drawings); onChange && onChange(); },
      clear() { while (live.length) undraw(live.pop()); drawings = []; save(code, drawings); onChange && onChange(); },
      destroy() { chart.remove(); },
      _ma: maSeries,
    };
  }

  window.StockChart = { mount };
})();
