/* ==========================================================================
   Advanced Trader Toolkit — dashboard card controller.

   Reads /api/pro/toolkit (server-side Kite Connect historical candles +
   trader_toolkit.py analysis) and renders:
     * candlesticks with EMA20/EMA50
     * BOS / CHoCH / liquidity-sweep markers
     * order-block and FVG rectangles (SVG overlay, real coordinates)
     * Fibonacci levels
     * trend / structure / SMC tiles and a multi-timeframe matrix
     * confluence score with explicit limitations

   No values are invented in the browser.  If the provider is unavailable the
   card says so and keeps the previous snapshot only as clearly-marked stale
   data (the chart title keeps the original as-of timestamp).
   ========================================================================== */
(function () {
  "use strict";

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var IST = 5 * 3600 + 30 * 60;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var STATE = {
    ticker: "NIFTY",
    interval: "5minute",
    days: 5,
    data: null,
    loading: false,
    pending: false,
    chart: null,
    series: null,
    priceLines: [],
    overlays: { ema: true, ob: true, fvg: true, fib: false, markers: true },
    chartKey: "",
    lastRequest: 0
  };

  /* ------------------------------------------------------------------ */
  /* Formatting                                                          */
  /* ------------------------------------------------------------------ */

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value === null || value === undefined ? "—" : String(value);
  }

  function setHTML(id, html) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  function num(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    var n = typeof v === "number" ? v : Number(v);
    return isFinite(n) ? n : null;
  }

  function price(v) {
    var n = num(v);
    if (n === null) return "N/A";
    return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function istDate(ts) {
    if (typeof ts !== "number" || !isFinite(ts)) return null;
    return new Date((ts + IST) * 1000);
  }

  function timeLabel(ts, withDate) {
    var d = istDate(ts);
    if (!d) return "—";
    var hm = pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
    if (!withDate) return hm;
    return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + hm + " IST";
  }

  function tickLabel(time, type) {
    var d = istDate(time);
    if (!d) return "";
    if (type === 0) return String(d.getUTCFullYear());
    if (type === 1) return MONTHS[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2);
    if (type === 2) return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
    return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
  }

  function toneClass(value) {
    var s = String(value || "").toLowerCase();
    if (s.indexOf("bull") !== -1 || s.indexOf("up") !== -1 || s.indexOf("confirm") !== -1) return "bullish";
    if (s.indexOf("bear") !== -1 || s.indexOf("down") !== -1 || s.indexOf("conflict") !== -1) return "bearish";
    return "neutral";
  }

  /* ------------------------------------------------------------------ */
  /* Chart                                                               */
  /* ------------------------------------------------------------------ */

  function isLight() {
    var t = document.documentElement.getAttribute("data-theme") || "";
    return t.indexOf("light") !== -1 || t === "cloudflare" || t === "hostycare";
  }

  function chartOptions() {
    var light = isLight();
    return {
      layout: {
        background: { type: "solid", color: "transparent" },
        textColor: light ? "#42526A" : "#8EA2BE",
        fontSize: 9,
        fontFamily: "JetBrains Mono, monospace"
      },
      grid: {
        vertLines: { color: light ? "rgba(15,23,42,.05)" : "rgba(148,163,184,.06)" },
        horzLines: { color: light ? "rgba(15,23,42,.05)" : "rgba(148,163,184,.06)" }
      },
      rightPriceScale: {
        borderColor: light ? "rgba(15,23,42,.12)" : "rgba(148,163,184,.14)",
        scaleMargins: { top: 0.12, bottom: 0.1 }
      },
      timeScale: {
        borderColor: light ? "rgba(15,23,42,.12)" : "rgba(148,163,184,.14)",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
        tickMarkFormatter: tickLabel
      },
      localization: {
        locale: "en-IN",
        timeFormatter: function (time) { return timeLabel(time, true); }
      },
      crosshair: {
        mode: 0,
        vertLine: { color: "rgba(148,163,184,.35)", width: 1, style: 2 },
        horzLine: { color: "rgba(148,163,184,.35)", width: 1, style: 2 }
      },
      handleScroll: true,
      handleScale: true
    };
  }

  function ensureChart() {
    var host = $("#ttkChart");
    if (!host || !window.LightweightCharts) return false;
    if (STATE.chart) return true;
    try {
      var width = host.clientWidth || 700;
      var height = host.clientHeight || 285;
      var chart = LightweightCharts.createChart(host, Object.assign(chartOptions(), { width: width, height: height }));
      var candles = chart.addCandlestickSeries({
        upColor: "#10B981", downColor: "#EF4444", borderVisible: false,
        wickUpColor: "#10B981", wickDownColor: "#EF4444",
        priceFormat: { type: "price", precision: 2, minMove: 0.05 }
      });
      var ema20 = chart.addLineSeries({ color: "#38BDF8", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      var ema50 = chart.addLineSeries({ color: "#F59E0B", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      STATE.chart = chart;
      STATE.series = { candles: candles, ema20: ema20, ema50: ema50 };
      chart.timeScale().subscribeVisibleTimeRangeChange(function () { window.requestAnimationFrame(drawZones); });
      var ro = function () {
        var w = host.clientWidth || 0;
        var h = host.clientHeight || 0;
        if (w > 0 && h > 0) chart.applyOptions({ width: w, height: h });
        window.requestAnimationFrame(drawZones);
      };
      if (typeof ResizeObserver !== "undefined") new ResizeObserver(ro).observe(host);
      else window.addEventListener("resize", ro);
      return true;
    } catch (err) {
      setHTML("ttkChart", '<div class="ttk-chart-empty">Chart initialisation failed: ' + esc(err) + '</div>');
      return false;
    }
  }

  function lineData(candles, values) {
    if (!values) return [];
    var out = [];
    for (var i = 0; i < candles.length; i++) {
      var v = num(values[i]);
      if (v !== null) out.push({ time: candles[i].time, value: v });
    }
    return out;
  }

  function renderChart(data) {
    if (!ensureChart()) return;
    var candles = (data.candles || []).filter(function (c) {
      return num(c.open) !== null && num(c.high) !== null && num(c.low) !== null && num(c.close) !== null;
    });
    var s = STATE.series;
    s.candles.setData(candles.map(function (c) {
      return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close };
    }));
    var overlays = (data.trend || {}).overlays || {};
    s.ema20.setData(lineData(candles, overlays.ema20));
    s.ema50.setData(lineData(candles, overlays.ema50));
    s.ema20.applyOptions({ visible: STATE.overlays.ema });
    s.ema50.applyOptions({ visible: STATE.overlays.ema });

    if (STATE.overlays.markers) {
      var known = {};
      candles.forEach(function (c) { known[c.time] = true; });
      s.candles.setMarkers((data.markers || []).filter(function (m) { return known[m.time]; }));
    } else {
      s.candles.setMarkers([]);
    }

    STATE.priceLines.forEach(function (pl) {
      try { s.candles.removePriceLine(pl); } catch (e) {}
    });
    STATE.priceLines = [];
    var levels = data.levels || {};
    var lines = [
      { row: levels.nearest_support, color: "rgba(16,185,129,.55)", title: "S" },
      { row: levels.nearest_resistance, color: "rgba(239,68,68,.55)", title: "R" }
    ];
    lines.forEach(function (item) {
      if (!item.row || num(item.row.price) === null) return;
      try {
        STATE.priceLines.push(s.candles.createPriceLine({
          price: item.row.price,
          color: item.color,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: item.title
        }));
      } catch (e) {}
    });

    var key = data.ticker + "|" + data.interval + "|" + (candles.length ? candles[candles.length - 1].time : 0);
    var isNew = key !== STATE.chartKey;
    STATE.chartKey = key;
    if (isNew) STATE.chart.timeScale().fitContent();
    window.requestAnimationFrame(drawZones);
    if (isNew) setTimeout(drawZones, 120);
  }

  function zoneRows(data) {
    var rows = [];
    var obs = (data.order_blocks || {});
    var fvgs = (data.fvg || {});
    if (STATE.overlays.ob) {
      (obs.active_bullish || []).forEach(function (z) { rows.push(z); });
      (obs.active_bearish || []).forEach(function (z) { rows.push(z); });
    }
    if (STATE.overlays.fvg) {
      (fvgs.active_bullish || []).forEach(function (z) { rows.push(z); });
      (fvgs.active_bearish || []).forEach(function (z) { rows.push(z); });
    }
    return rows.slice(0, 10);
  }

  function drawZones() {
    var host = $("#ttkZones");
    if (!host || !STATE.chart || !STATE.series || !STATE.data) return;
    var w = host.clientWidth || 0;
    var h = host.clientHeight || 0;
    if (!w || !h) return;
    var chart = STATE.chart;
    var candles = STATE.series.candles;
    var rows = zoneRows(STATE.data);
    var parts = [];

    // EMA20/EMA50 trend cloud (drawn first, behind every zone).
    if (STATE.overlays.ema) {
      var overlays = (STATE.data.trend || {}).overlays || {};
      var e20 = overlays.ema20 || [];
      var e50 = overlays.ema50 || [];
      var upper = [];
      var lower = [];
      for (var i = 0; i < e20.length; i++) {
        var a20 = num(e20[i]);
        var a50 = num(e50[i]);
        if (a20 === null || a50 === null) continue;
        var ct = (STATE.data.candles || [])[i];
        if (!ct) continue;
        var cx = chart.timeScale().timeToCoordinate(ct.time);
        var cy20 = candles.priceToCoordinate(a20);
        var cy50 = candles.priceToCoordinate(a50);
        if (cx === null || cy20 === null || cy50 === null) continue;
        if (cx < -20 || cx > w + 20) continue;
        upper.push(cx.toFixed(1) + "," + cy20.toFixed(1));
        lower.push(cx.toFixed(1) + "," + cy50.toFixed(1));
      }
      if (upper.length > 1) {
        var trendDir = (STATE.data.trend || {}).direction;
        var cloudFill = trendDir === "bullish" ? "rgba(56,189,248,.10)"
          : trendDir === "bearish" ? "rgba(239,68,68,.07)"
          : "rgba(148,163,184,.055)";
        parts.push('<polygon points="' + upper.join(" ") + " " + lower.reverse().join(" ") +
          '" fill="' + cloudFill + '" stroke="none"></polygon>');
      }
    }

    rows.forEach(function (z) {
      var x1 = chart.timeScale().timeToCoordinate(z.start_time);
      var x2 = chart.timeScale().timeToCoordinate(z.end_time);
      var y1 = candles.priceToCoordinate(z.top);
      var y2 = candles.priceToCoordinate(z.bottom);
      if (x1 === null || x2 === null || y1 === null || y2 === null) return;
      if (x2 < x1) { var tmp = x1; x1 = x2; x2 = tmp; }
      if (x2 <= 0 || x1 >= w) return;
      var top = Math.min(y1, y2);
      var height = Math.abs(y2 - y1);
      if (height < 1) return;
      var x = Math.max(0, Math.min(w - 2, x1));
      var width = Math.max(2, Math.min(w - x, x2 - x1));
      if (top > h || top + height < 0) return;
      var isFvg = z.kind === "fvg";
      var bull = z.direction === "bullish";
      var stroke = bull ? "rgba(16,185,129,.55)" : "rgba(239,68,68,.55)";
      var fill = bull
        ? (isFvg ? "rgba(16,185,129,.07)" : "rgba(16,185,129,.13)")
        : (isFvg ? "rgba(239,68,68,.06)" : "rgba(239,68,68,.12)");
      parts.push('<rect x="' + x.toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + width.toFixed(1) +
        '" height="' + height.toFixed(1) + '" fill="' + fill + '" stroke="' + stroke +
        '" stroke-width="0.7" ' + (isFvg ? 'stroke-dasharray="3 2"' : "") + ' rx="1"></rect>');
      if (width > 44 && height > 12) {
        var label = (isFvg ? "FVG" : "OB") + " " + z.id.split("-").slice(-1)[0] + " · " + z.status;
        parts.push('<text x="' + (x + 3).toFixed(1) + '" y="' + (top + 9).toFixed(1) +
          '" fill="' + (bull ? "#34D399" : "#F87171") + '" font-size="6.4" font-family="JetBrains Mono, monospace" opacity=".9">' +
          esc(label) + '</text>');
      }
    });

    if (STATE.overlays.fib) {
      var fib = STATE.data.fibonacci || {};
      (fib.levels || []).forEach(function (lv) {
        var y = candles.priceToCoordinate(lv.price);
        if (y === null || y < 0 || y > h) return;
        parts.push('<line x1="0" y1="' + y.toFixed(1) + '" x2="' + w + '" y2="' + y.toFixed(1) +
          '" stroke="rgba(245,158,11,.28)" stroke-width="0.7" stroke-dasharray="2 3"></line>');
        parts.push('<text x="4" y="' + (y - 2).toFixed(1) +
          '" fill="rgba(245,158,11,.75)" font-size="6" font-family="JetBrains Mono, monospace">' +
          esc(lv.label + " " + (lv.kind === "extension" ? "ext" : "ret")) + '</text>');
      });
    }

    host.innerHTML = parts.length
      ? '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' + parts.join("") + '</svg>'
      : "";
  }

  function restyle() {
    if (STATE.chart) STATE.chart.applyOptions(chartOptions());
    window.requestAnimationFrame(drawZones);
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function setStatus(data) {
    var el = $("#ttkDataStatus");
    if (!el) return;
    if (!data) {
      el.className = "ttk-pill";
      el.innerHTML = '<span class="dot dot-grey"></span> No data';
      return;
    }
    if (!data.ok) {
      el.className = "ttk-pill error";
      el.innerHTML = '<span class="dot dot-red"></span> ' + esc(data.error || "Unavailable");
      return;
    }
    var historical = !!data.is_previous_session || data.data_mode === "historical";
    var label = data.data_mode === "live" ? "Live session" : historical ? "Historical session" : "Delayed";
    el.className = "ttk-pill " + (data.data_mode === "live" ? "live" : historical ? "historical" : "");
    el.innerHTML = '<span class="dot ' + (data.data_mode === "live" ? "dot-green" : "dot-orange") + '"></span> ' + esc(label);
    el.title = data.session || "";
  }

  function renderVerdict(data) {
    var c = data.confluence || {};
    var verdict = c.verdict || "Neutral";
    var v = $("#ttkVerdict");
    if (v) {
      v.textContent = verdict;
      v.className = toneClass(verdict);
    }
    var supporting = (c.supporting || []).length;
    var conflicting = (c.conflicting || []).length;
    setText("ttkVerdictSub", "Net " + (num(c.net_score) >= 0 ? "+" : "") + (num(c.net_score) || 0) +
      " · " + supporting + " supporting · " + conflicting + " conflicting");
    setText("ttkBullScore", (num(c.bull_score) || 0).toFixed(1));
    setText("ttkBearScore", (num(c.bear_score) || 0).toFixed(1));
    var bullBar = $("#ttkBullBar");
    var bearBar = $("#ttkBearBar");
    if (bullBar) bullBar.style.width = Math.max(0, Math.min(100, num(c.bull_score) || 0)) + "%";
    if (bearBar) bearBar.style.width = Math.max(0, Math.min(100, num(c.bear_score) || 0)) + "%";
    setText("ttkConfidence", num(c.confidence) === null ? "—" : c.confidence + "%");
    setText("ttkFreshness", c.freshness || "Freshness —");
    setText("ttkFreshnessInline", c.freshness || "—");
    var status = $("#ttkDataStatus");
    if (status) status.title = (data.source || "") + (data.as_of ? " · " + data.as_of : "");
  }

  function renderTiles(data) {
    var t = data.trend || {};
    var s = data.structure || {};
    var obs = data.order_blocks || {};
    var fvg = data.fvg || {};
    var liq = data.liquidity || {};
    var fib = data.fibonacci || {};

    var trendEl = $("#ttkTrendTile");
    if (trendEl) { trendEl.textContent = t.label || "Neutral"; trendEl.className = toneClass(t.direction); }
    setText("ttkTrendSub", (t.momentum || "—") + " · ADX " + (num(t.adx) === null ? "—" : t.adx + " " + (t.adx_label || "")));

    var structEl = $("#ttkStructureTile");
    if (structEl) { structEl.textContent = s.summary || "Neutral"; structEl.className = toneClass(s.trend); }
    var lastEvent = (s.events || [])[s.events ? s.events.length - 1 : 0];
    setText("ttkStructureSub", lastEvent ? (lastEvent.label + " · " + timeLabel(lastEvent.time, true)) : "No confirmed break yet");

    var obEl = $("#ttkObTile");
    var obActive = (obs.active_bullish || [])[0] || (obs.active_bearish || [])[0];
    if (obEl) {
      obEl.textContent = obs.active_bullish && obs.active_bullish.length ? "Bullish OB" :
        (obs.active_bearish && obs.active_bearish.length ? "Bearish OB" : "None nearby");
      obEl.className = obs.active_bullish && obs.active_bullish.length ? "bullish" :
        (obs.active_bearish && obs.active_bearish.length ? "bearish" : "neutral");
    }
    setText("ttkObSub", (obs.fresh || 0) + " fresh · " + (obs.mitigated || 0) + " tested" +
      (obActive ? " · " + price(obActive.bottom) + "–" + price(obActive.top) : ""));

    setText("ttkFvgTile", (fvg.unmitigated || 0) + " unmitigated");
    var fvgActive = (fvg.active_bullish || [])[0] || (fvg.active_bearish || [])[0];
    setText("ttkFvgSub", fvgActive ? fvgActive.direction + " · " + price(fvgActive.bottom) + "–" + price(fvgActive.top) : "No active gap");

    var sweep = (liq.sweeps || [])[0];
    setText("ttkLiqTile", sweep ? "Swept " + (sweep.side === "buy-side" ? "buy-side" : "sell-side") : (liq.intact || 0) + " intact");
    setText("ttkLiqSub", sweep ? timeLabel(sweep.time, true) + " · " + price(sweep.level) : (liq.swept || 0) + " swept pools");

    setText("ttkFibTile", fib.nearest ? fib.nearest.label : "—");
    setText("ttkFibSub", fib.ok ? (fib.direction + " leg · " + fib.position_pct + "% range") : "Unavailable");

    var levels = data.levels || {};
    setText("ttkSupport", levels.nearest_support ? price(levels.nearest_support.price) : "—");
    setText("ttkResistance", levels.nearest_resistance ? price(levels.nearest_resistance.price) : "—");
  }

  function renderMtf(data) {
    var mtf = data.mtf || {};
    var rows = mtf.rows || [];
    var body = $("#ttkMtfBody");
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="6" class="muted-cell">No multi-timeframe data.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(function (r) {
      var trend = r.trend || "—";
      var tclass = trend === "Bullish" ? "mtf-bull" : trend === "Bearish" ? "mtf-bear" : "mtf-neutral";
      var sclass = "mtf-status-" + String(r.status || "unavailable").toLowerCase();
      return "<tr>" +
        "<td>" + esc(r.timeframe) + "</td>" +
        '<td class="' + tclass + '">' + esc(trend) + "</td>" +
        "<td>" + esc(r.structure || "—") + "</td>" +
        "<td>" + esc(r.smc || "—") + "</td>" +
        "<td>" + esc(r.momentum || "—") + "</td>" +
        '<td class="' + sclass + '">' + esc(r.status || "—") + "</td>" +
        "</tr>";
    }).join("");
    var mtfStatus = $("#ttkMtfStatus");
    if (mtfStatus) {
      mtfStatus.textContent = (mtf.dominant || "—") + " · " + (mtf.bull_count || 0) + "↑ / " +
        (mtf.bear_count || 0) + "↓ · alignment " + (num(mtf.alignment_score) || 0);
    }
  }

  function listItems(rows, emptyText) {
    if (!rows || !rows.length) return '<li class="neutral">' + esc(emptyText) + '</li>';
    return rows.join("");
  }

  function renderEvidence(data) {
    var s = data.structure || {};
    var obs = data.order_blocks || {};
    var fvg = data.fvg || {};
    var liq = data.liquidity || {};
    var fib = data.fibonacci || {};

    var events = (s.events || []).slice(-8).reverse().map(function (e) {
      return '<li class="' + toneClass(e.direction) + '">' + esc(e.label) + " · " + esc(timeLabel(e.time, true)) +
        " · level " + price(e.level) + (e.developing ? " · developing" : "") + "</li>";
    });
    setHTML("ttkEvents", listItems(events, "No confirmed BOS / CHoCH in this window."));

    var obsRows = (obs.zones || []).slice(0, 8).map(function (z) {
      return '<li class="' + toneClass(z.direction) + '">' + esc(z.id) + " · " + price(z.bottom) + "–" + price(z.top) +
        " · " + esc(z.status) + " · " + (num(z.confidence) || 0) + "%</li>";
    });
    setHTML("ttkObs", listItems(obsRows, "No order blocks passed the displacement filter."));

    var fvgRows = (fvg.zones || []).slice(0, 8).map(function (z) {
      return '<li class="' + toneClass(z.direction) + '">' + esc(z.id) + " · " + price(z.bottom) + "–" + price(z.top) +
        " · " + esc(z.status) + " · fill " + (num(z.fill_pct) || 0) + "%</li>";
    });
    setHTML("ttkFvgs", listItems(fvgRows, "No three-candle imbalance in this window."));

    var liqRows = [];
    (liq.sweeps || []).slice(0, 4).forEach(function (sw) {
      liqRows.push('<li class="' + toneClass(sw.direction) + '">' + esc(sw.label) + " · " + esc(timeLabel(sw.time, true)) +
        " · " + price(sw.level) + "</li>");
    });
    (liq.pools || []).slice(0, 4).forEach(function (p) {
      liqRows.push('<li class="neutral">' + esc(p.side) + " · " + price(p.level) + " · " + esc(p.status) +
        " · " + (p.touch_count || 0) + " touches</li>");
    });
    if (fib.nearest) {
      liqRows.push('<li class="neutral">Fib ' + esc(fib.nearest.label) + " · " + price(fib.nearest.price) +
        " · " + esc(fib.nearest.kind) + " · " + (num(fib.nearest.distance_atr) === null ? "—" : fib.nearest.distance_atr + " ATR") + "</li>");
    }
    setHTML("ttkLiqs", listItems(liqRows, "No equal highs/lows or sweep detected."));

    var count = (s.event_count || 0) + (obs.zones || []).length + (fvg.zones || []).length + (liq.pools || []).length;
    setText("ttkEventCount", count + " detections");

    var noteParts = [];
    (data.notes || []).forEach(function (n) { noteParts.push(n); });
    ((data.trend || {}).warnings || []).forEach(function (w) { noteParts.push("⚠ " + w); });
    var c = data.confluence || {};
    (c.conflicting || []).slice(0, 3).forEach(function (x) { noteParts.push("Conflicting: " + x); });
    (c.missing || []).slice(0, 3).forEach(function (x) { noteParts.push("Missing: " + x); });
    if (!noteParts.length) noteParts.push("All required inputs are present; review the evidence list before acting.");
    setText("ttkNotes", noteParts.join(" · "));
  }

  function clearAnalysis() {
    setText("ttkBullScore", "0.0");
    setText("ttkBearScore", "0.0");
    setText("ttkConfidence", "—");
    setText("ttkFreshness", "Freshness —");
    setText("ttkFreshnessInline", "—");
    var bullBar = $("#ttkBullBar");
    var bearBar = $("#ttkBearBar");
    if (bullBar) bullBar.style.width = "0%";
    if (bearBar) bearBar.style.width = "0%";
    ["ttkTrendTile", "ttkStructureTile", "ttkObTile", "ttkFvgTile", "ttkLiqTile", "ttkFibTile"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.textContent = "—"; el.className = "neutral"; }
    });
    ["ttkTrendSub", "ttkStructureSub", "ttkObSub", "ttkFvgSub", "ttkLiqSub", "ttkFibSub",
     "ttkSupport", "ttkResistance", "ttkMtfStatus", "ttkEventCount"].forEach(function (id) {
      setText(id, "—");
    });
    setHTML("ttkMtfBody", '<tr><td colspan="6" class="muted-cell">Provider unavailable — no analysis values.</td></tr>');
    setHTML("ttkEvents", '<li class="neutral">No events.</li>');
    setHTML("ttkObs", '<li class="neutral">No order blocks.</li>');
    setHTML("ttkFvgs", '<li class="neutral">No fair value gaps.</li>');
    setHTML("ttkLiqs", '<li class="neutral">No liquidity levels.</li>');
    setText("ttkNotes", "No fresh analysis: the provider did not return usable candles. Nothing is fabricated.");
    STATE.priceLines.forEach(function (pl) {
      if (STATE.series) { try { STATE.series.candles.removePriceLine(pl); } catch (e) {} }
    });
    STATE.priceLines = [];
    if (STATE.series) {
      STATE.series.candles.setData([]);
      STATE.series.ema20.setData([]);
      STATE.series.ema50.setData([]);
      STATE.series.candles.setMarkers([]);
    }
    setHTML("ttkZones", "");
    STATE.chartKey = "";
  }

  var _lastSignal = null;
  var _lastAckSigKey = "";
  var _lastSoundSigKey = "";
  var _lastTgSigKey = "";
  var _autoPopupEnabled = true;
  var _voiceEnabled = true;
  var _audioUnlocked = false;

  function unlockAudio() {
    if (_audioUnlocked) return;
    _audioUnlocked = true;
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        var ctx = new AudioCtx();
        if (ctx.state === "suspended") ctx.resume();
      }
    } catch (e) {}
  }

  function playSignalChime(kind) {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      var ctx = new AudioCtx();
      if (ctx.state === "suspended") ctx.resume();
      var freqs = kind === "CALL" ? [587.33, 783.99, 987.77] : (kind === "PUT" ? [659.25, 493.88, 392.00] : [523.25, 523.25]);
      freqs.forEach(function (freq, idx) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = "triangle";
        var t0 = ctx.currentTime + idx * 0.14;
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.11, t0);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.19);
      });
    } catch (e) {}
  }

  function speakSignal(sig) {
    if (!_voiceEnabled || !sig) return;
    playSignalChime(sig.kind);
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      var tfMap = { "5minute": "5 minute", "15minute": "15 minute", "60minute": "1 hour", "day": "daily" };
      var tfText = tfMap[STATE.interval] || STATE.interval;
      var ticker = (STATE.ticker || "NIFTY").toUpperCase();
      var strikeSpoken = sig.strike ? (" " + sig.strike + " " + (sig.kind === "CALL" ? "Call" : sig.kind === "PUT" ? "Put" : "")) : "";
      var spoken = sig.kind === "NEUTRAL"
        ? (ticker + " " + tfText + " signal is Neutral. Wait for breakout.")
        : (ticker + " " + tfText + " signal: Buy" + strikeSpoken + ". Stop loss " + String(sig.sl || "").split("(")[0].trim() + ". Target " + String(sig.target || "") + ".");
      var u = new SpeechSynthesisUtterance(spoken);
      u.rate = 1.02;
      u.pitch = 1.0;
      u.volume = 1.0;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  }

  function sendSignalToTelegram(sig, manual) {
    if (!sig) return;
    var key = (STATE.ticker || "") + "|" + (STATE.interval || "") + "|" + sig.kind + "|" + (sig.strike || "");
    if (!manual && _lastTgSigKey === key) return;
    _lastTgSigKey = key;
    fetch("/api/pro/toolkit/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ticker: STATE.ticker || "NIFTY",
        interval: STATE.interval || "5minute",
        kind: sig.kind,
        strike: sig.strike || "",
        action: sig.action,
        where: sig.where,
        sl: sig.sl,
        target: sig.target,
        why: sig.why || []
      })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (manual) {
        var st = $("#ttkSigPopupSub");
        if (st && res) {
          st.textContent = (res.ok && res.sent) ? "✓ Sent to Telegram!" : ("Telegram: " + (res.reason || res.error || "Skipped"));
        }
      }
    }).catch(function () {});
  }

  function fmtLvl(v) {
    var n = num(v);
    return n === null ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function approxStrike(spot, ticker) {
    var n = num(spot);
    if (!n) return "";
    var step = (ticker === "BANKNIFTY" || ticker === "SENSEX") ? 100 : (n > 2000 ? 50 : 20);
    return Math.round(n / step) * step;
  }

  function deriveOptionSignal(data) {
    var c = data.confluence || {};
    var t = data.trend || {};
    var s = data.structure || {};
    var obs = data.order_blocks || {};
    var liq = data.liquidity || {};
    var lv = data.levels || {};
    var mtf = data.mtf || {};
    var spot = num((data.last_candle || {}).close);
    var sup = num(lv.support);
    var res = num(lv.resistance);
    var net = num(c.net_score) || 0;
    var bull = num(c.bull_score) || 0;
    var bear = num(c.bear_score) || 0;
    var ticker = (data.ticker || STATE.ticker || "NIFTY").toUpperCase();
    var atm = approxStrike(spot, ticker);

    var bullOb = (obs.active_bullish || [])[0];
    var bearOb = (obs.active_bearish || [])[0];
    var sweep = (liq.sweeps || [])[0];
    var mtfAlignedBull = (mtf.dominant === "Bullish") || ((num(mtf.alignment_score) || 0) >= 50);
    var mtfAlignedBear = (mtf.dominant === "Bearish") || ((num(mtf.alignment_score) || 0) <= -50);

    var isCall = (c.verdict === "Bullish") || (net >= 3.5 && t.direction === "bullish" && s.trend === "bullish" && bear <= bull * 0.45);
    var isPut = (c.verdict === "Bearish") || (net <= -3.5 && t.direction === "bearish" && s.trend === "bearish" && bull <= bear * 0.45);

    var why = [];
    if (t.label && t.label !== "Neutral") why.push("Trend: " + t.label + (t.momentum ? " (" + t.momentum + ")" : ""));
    if (s.summary) why.push("Structure: " + s.summary);
    if (bullOb) why.push("Bullish Order Block zone: " + fmtLvl(bullOb.bottom) + "–" + fmtLvl(bullOb.top));
    if (bearOb) why.push("Bearish Order Block zone: " + fmtLvl(bearOb.bottom) + "–" + fmtLvl(bearOb.top));
    if (sweep) why.push("Liquidity: " + (sweep.direction === "bullish" ? "Swept sell-side stops (bullish reclaim)" : "Swept buy-side stops (bearish rejection)"));
    if (mtf.dominant) why.push("Multi-Timeframe: " + mtf.dominant + " (alignment " + (mtf.alignment_score || 0) + ")");

    if (isCall) {
      var callEntry = bullOb ? ("Pullback to " + fmtLvl(bullOb.top) + " or above " + fmtLvl(spot)) : (sup ? ("Near Support " + fmtLvl(sup) + " / above " + fmtLvl(spot)) : ("Above " + fmtLvl(spot)));
      var callSl = bullOb ? fmtLvl(bullOb.bottom) : (sup ? fmtLvl(sup * 0.998) : "Below recent swing low");
      var callTgt = res ? fmtLvl(res) : (spot ? fmtLvl(spot * 1.005) : "Next resistance");
      if (mtfAlignedBull && why.indexOf("All higher timeframes aligned Bullish") === -1) why.push("Higher timeframes confirm upside bias");
      return {
        kind: "CALL",
        strike: atm ? String(atm) : "",
        cls: "call",
        icon: "🟢",
        badge: "🟢 BUY CALL (CE)",
        action: "BUY " + (atm ? atm.toLocaleString("en-IN") + " CE" : "ATM CALL (CE)") + " — Bullish setup",
        where: callEntry,
        sl: callSl + " (exit if 5m candle closes below)",
        target: callTgt,
        why: why.length ? why : ["Bullish trend, market structure, and SMC confluence aligned."]
      };
    }

    if (isPut) {
      var putEntry = bearOb ? ("Bounce to " + fmtLvl(bearOb.bottom) + " or below " + fmtLvl(spot)) : (res ? ("Near Resistance " + fmtLvl(res) + " / below " + fmtLvl(spot)) : ("Below " + fmtLvl(spot)));
      var putSl = bearOb ? fmtLvl(bearOb.top) : (res ? fmtLvl(res * 1.002) : "Above recent swing high");
      var putTgt = sup ? fmtLvl(sup) : (spot ? fmtLvl(spot * 0.995) : "Next support");
      if (mtfAlignedBear) why.push("Higher timeframes confirm downside bias");
      return {
        kind: "PUT",
        strike: atm ? String(atm) : "",
        cls: "put",
        icon: "🔴",
        badge: "🔴 BUY PUT (PE)",
        action: "BUY " + (atm ? atm.toLocaleString("en-IN") + " PE" : "ATM PUT (PE)") + " — Bearish setup",
        where: putEntry,
        sl: putSl + " (exit if 5m candle closes above)",
        target: putTgt,
        why: why.length ? why : ["Bearish trend, market structure, and SMC confluence aligned."]
      };
    }

    why.unshift("Confluence Net is " + (net >= 0 ? "+" : "") + net + " (below breakout threshold) — price is between S & R.");
    return {
      kind: "NEUTRAL",
      strike: atm ? String(atm) : "",
      cls: "neutral",
      icon: "🟡",
      badge: "🟡 NEUTRAL — WAIT / RANGE",
      action: "WAIT for Breakout (or sell Iron Condor / Strangle between S & R)",
      where: "Buy CALL only above " + fmtLvl(res) + " · Buy PUT only below " + fmtLvl(sup),
      sl: "Keep strict SL inside range (" + fmtLvl(sup) + " – " + fmtLvl(res) + ")",
      target: "Range play: " + fmtLvl(sup) + " ↔ " + fmtLvl(res),
      why: why
    };
  }

  function isIstAlertWindowOpen() {
    try {
      var now = new Date();
      var ist = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
      var day = ist.getDay();
      if (day === 0 || day === 6) return false;
      var mins = ist.getHours() * 60 + ist.getMinutes();
      return mins >= (9 * 60) && mins <= (15 * 60 + 45);
    } catch (e) { return true; }
  }

  function showSignalPopup(sig, forceOpen) {
    if (!sig) return;
    if (!forceOpen && !isIstAlertWindowOpen()) return;
    var key = (STATE.ticker || "") + "|" + (STATE.interval || "") + "|" + sig.kind + "|" + (sig.strike || "");
    if (!forceOpen && _lastSoundSigKey !== key) {
      _lastSoundSigKey = key;
      speakSignal(sig);
    }
    if (!forceOpen && (!_autoPopupEnabled || _lastAckSigKey === key)) return;
    var modal = $("#ttkSignalPopup");
    var box = $("#ttkSigPopupBox");
    if (!modal || !box) return;
    modal.dataset.sigKey = key;
    box.className = "tp-modal-box ttk-sig-popup " + sig.cls;
    setText("ttkSigPopupIcon", sig.icon);
    setText("ttkSigPopupTitle", sig.badge);
    setText("ttkSigPopupSub", (STATE.ticker || "NIFTY") + " · " + ({ "5minute": "5m", "15minute": "15m", "60minute": "1h", "day": "1D" }[STATE.interval] || STATE.interval));
    setText("ttkSigPopupAction", sig.action);
    setText("ttkSigPopupWhere", sig.where);
    setText("ttkSigPopupSl", sig.sl);
    setText("ttkSigPopupTarget", sig.target);
    var whyEl = $("#ttkSigPopupWhy");
    if (whyEl) whyEl.innerHTML = sig.why.map(function (w) { return "<div>• " + esc(w) + "</div>"; }).join("");
    modal.classList.remove("hidden");
    if (forceOpen) speakSignal(sig);
  }

  function renderActionGuide(data) {
    var sig = deriveOptionSignal(data);
    _lastSignal = sig;
    var card = $("#ttkActionGuide");
    if (card) card.className = "ttk-action-guide " + sig.cls;
    setText("ttkGuideBadge", sig.badge);
    setText("ttkGuideAction", sig.action);
    setText("ttkGuideWhere", sig.where);
    setText("ttkGuideSl", sig.sl);
    setText("ttkGuideTarget", sig.target);
    setText("ttkGuideWhy", sig.why.slice(0, 2).join(" · "));
    showSignalPopup(sig, false);
    sendSignalToTelegram(sig, false);
  }

  function render(data) {
    STATE.data = data;
    setStatus(data);
    var asOf = data && data.as_of ? data.as_of : "—";
    setText("ttkAsOf", asOf);
    setText("ttkSource", (data && data.source) || "Kite Connect historical");
    setText("ttkTicker", (data && data.ticker) || STATE.ticker);
    var intervalLabel = { "5minute": "5m", "15minute": "15m", "60minute": "1h", "day": "1D" }[STATE.interval] || STATE.interval;
    var sessionNote = data && data.is_previous_session ? " · " + (data.session || "previous session") : "";
    setText("ttkSubtitle", "SMC · OB · FVG · liquidity · " + intervalLabel + sessionNote + " · Kite historical");

    if (!data || !data.ok) {
      setText("ttkVerdict", "Unavailable");
      var v = $("#ttkVerdict");
      if (v) v.className = "neutral";
      setText("ttkVerdictSub", (data && data.error) || "Provider unavailable");
      clearAnalysis();
      var empty = $("#ttkChartEmpty");
      if (empty) {
        empty.classList.remove("hidden");
        empty.textContent = (data && data.error) || "No candles returned. Nothing is fabricated.";
      }
      return;
    }
    var empty = $("#ttkChartEmpty");
    if (empty) empty.classList.add("hidden");
    renderVerdict(data);
    renderActionGuide(data);
    renderTiles(data);
    renderMtf(data);
    renderEvidence(data);
    renderChart(data);
  }

  /* ------------------------------------------------------------------ */
  /* Loading                                                             */
  /* ------------------------------------------------------------------ */

  function currentTicker() {
    var el = $("#chartTicker");
    var t = el ? String(el.textContent || "").trim() : "";
    if (!t) {
      var boot = window.__TRADEAL_PRO__ || {};
      t = (boot.settings && boot.settings.default_ticker) || "NIFTY";
    }
    return t.toUpperCase();
  }

  function load(force) {
    if (STATE.loading) { STATE.pending = true; return; }
    var now = Date.now();
    if (!force && now - STATE.lastRequest < 4000) return;
    STATE.loading = true;
    STATE.lastRequest = now;
    var url = "/api/pro/toolkit?ticker=" + encodeURIComponent(STATE.ticker) +
      "&interval=" + encodeURIComponent(STATE.interval) +
      "&days=" + encodeURIComponent(STATE.days) +
      (force ? "&force=1" : "");
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 45000) : null;
    fetch(url, { signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) { return r.json(); })
      .then(function (data) { render(data); })
      .catch(function (err) {
        if (STATE.data) {
          setStatus({ ok: false, error: "Refresh failed — showing last snapshot" });
        } else {
          render({ ok: false, error: "Toolkit request failed: " + err, ticker: STATE.ticker });
        }
      })
      .finally(function () {
        if (timer) clearTimeout(timer);
        STATE.loading = false;
        if (STATE.pending) { STATE.pending = false; load(true); }
      });
  }

  /* ------------------------------------------------------------------ */
  /* UI events                                                           */
  /* ------------------------------------------------------------------ */

  function bind() {
    $$("#ttkTimeframes .tp-tf").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#ttkTimeframes .tp-tf").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        STATE.interval = b.getAttribute("data-ttk-interval") || "5minute";
        STATE.days = parseInt(b.getAttribute("data-ttk-days"), 10) || 5;
        STATE.chartKey = "";
        load(true);
      });
    });
    var refresh = $("#ttkRefresh");
    if (refresh) refresh.addEventListener("click", function () { load(true); });
    document.addEventListener("click", unlockAudio, { once: true });
    var popToggle = $("#ttkPopupToggleBtn");
    if (popToggle) {
      popToggle.addEventListener("click", function () {
        _autoPopupEnabled = !_autoPopupEnabled;
        popToggle.textContent = _autoPopupEnabled ? "🔔 Popup: ON" : "🔕 Popup: OFF";
      });
    }
    var voiceToggle = $("#ttkVoiceToggleBtn");
    if (voiceToggle) {
      voiceToggle.addEventListener("click", function () {
        _voiceEnabled = !_voiceEnabled;
        voiceToggle.textContent = _voiceEnabled ? "🔊 Voice: ON" : "🔇 Voice: OFF";
        if (_voiceEnabled && _lastSignal) speakSignal(_lastSignal);
      });
    }
    var sigTgBtn = $("#ttkSigTgBtn");
    if (sigTgBtn) sigTgBtn.addEventListener("click", function () { if (_lastSignal) sendSignalToTelegram(_lastSignal, true); });
    var showSig = $("#ttkShowSignalBtn");
    if (showSig) showSig.addEventListener("click", function () { if (_lastSignal) showSignalPopup(_lastSignal, true); });
    function closeSigPopup() {
      var m = $("#ttkSignalPopup");
      if (!m) return;
      _lastAckSigKey = m.dataset.sigKey || _lastAckSigKey;
      m.classList.add("hidden");
    }
    var sigDis = $("#ttkSigDismissBtn"), sigAck = $("#ttkSigAckBtn");
    if (sigDis) sigDis.addEventListener("click", closeSigPopup);
    if (sigAck) sigAck.addEventListener("click", closeSigPopup);
    $$("#ttkLegend .ttk-toggle").forEach(function (b) {
      b.addEventListener("click", function () {
        var key = b.getAttribute("data-ttk-overlay");
        STATE.overlays[key] = b.classList.toggle("active");
        if (key === "ema" && STATE.series) {
          STATE.series.ema20.applyOptions({ visible: STATE.overlays.ema });
          STATE.series.ema50.applyOptions({ visible: STATE.overlays.ema });
        }
        if (key === "markers" && STATE.series && STATE.data) {
          STATE.series.candles.setMarkers(STATE.overlays.markers ? (STATE.data.markers || []) : []);
        }
        window.requestAnimationFrame(drawZones);
      });
    });

    if (typeof MutationObserver !== "undefined") {
      new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) { restyle(); load(false); }
    });

    // The main dashboard owns the ticker selector.  Mirror it without
    // reaching into the existing controller's private state.
    setInterval(function () {
      if (document.hidden) return;
      var t = currentTicker();
      if (t && t !== STATE.ticker) {
        STATE.ticker = t;
        STATE.chartKey = "";
        load(true);
      }
    }, 2000);

    setInterval(function () {
      if (document.hidden) return;
      load(false);
    }, 60000);
  }

  function boot() {
    if (!$("#trader-toolkit")) return;
    STATE.ticker = currentTicker();
    setText("ttkTicker", STATE.ticker);
    bind();
    load(true);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
