/* ==========================================================================
   Tradeal Pro — dashboard controller
   Read-only analytics terminal.  Every value that is not supplied by the
   server is rendered as N/A; nothing is fabricated client-side.
   ========================================================================== */
(function () {
  "use strict";

  var BOOT = window.__TRADEAL_PRO__ || {};
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var S = {
    loggedIn: !!BOOT.loggedIn,
    userName: BOOT.userName || "Trader",
    settings: Object.assign({
      refresh_seconds: 3,
      default_ticker: "NIFTY",
      default_strikes_n: 10,
      density: "compact",
      theme: "tradeal-dark",
      thresholds: {}
    }, BOOT.settings || {}),
    ticker: (BOOT.settings && BOOT.settings.default_ticker) || "NIFTY",
    interval: "5minute",
    days: 1,
    chainSide: "both",
    strikes: (BOOT.settings && BOOT.settings.default_strikes_n) || 10,
    expiry: "",
    chain: null,
    market: null,
    breadth: null,
    accounts: null,
    alerts: [],
    alertFilter: "all",
    strategies: null,
    payoff: null,
    health: null,
    charts: {},
    chartReady: false,
    chainKey: "",
    columns: ["oi", "change_oi", "volume", "iv", "ltp", "bid", "ask"],
    timers: {},
    inflight: {},
    lastChainAt: null,
    expandStrike: null,
    autoCenter: true,
    accountFilter: "all",
    focusStrike: null,
    focusOption: null,
    builder: {
      view: "all",
      strategy: "short_strangle",
      ticker: "",
      legs: [],
      multiplier: 1,
      target: null,
      dayOffset: 0,
      ivShift: 0
    }
  };

  var COLUMNS = {
    oi: { key: "oi", label: "OI", fmt: "oi", title: "Open interest" },
    change_oi: { key: "change_oi", label: "Chg OI", fmt: "signedOi", title: "Change in OI vs previous server snapshot" },
    volume: { key: "volume", label: "Volume", fmt: "oi", title: "Traded volume" },
    iv: { key: "iv", label: "IV %", fmt: "num2", title: "Implied volatility, percent" },
    ltp: { key: "ltp", label: "LTP", fmt: "price", title: "Last traded price" },
    bid: { key: "bid", label: "Bid", fmt: "price", title: "Best bid" },
    ask: { key: "ask", label: "Ask", fmt: "price", title: "Best ask" },
    delta: { key: "delta", label: "Δ", fmt: "greek", title: "Delta" },
    gamma: { key: "gamma", label: "Γ", fmt: "greek5", title: "Gamma" },
    theta: { key: "theta", label: "Θ", fmt: "greek", title: "Theta per day" },
    vega: { key: "vega", label: "V", fmt: "greek", title: "Vega per 1% IV" },
    rho: { key: "rho", label: "ρ", fmt: "greek", title: "Rho per 1% rate" }
  };

  var CALL_ORDER = ["oi", "change_oi", "volume", "iv", "ltp", "bid", "ask", "delta", "gamma", "theta", "vega", "rho"];
  var PUT_ORDER = ["rho", "vega", "theta", "gamma", "delta", "bid", "ask", "ltp", "iv", "volume", "change_oi", "oi"];

  /* ------------------------------------------------------------------ */
  /* Formatting helpers                                                  */
  /* ------------------------------------------------------------------ */
  function num(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    var n = typeof v === "number" ? v : Number(v);
    return isFinite(n) ? n : null;
  }

  function fmtPrice(v) {
    var n = num(v);
    if (n === null) return "N/A";
    return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtNum(v, d) {
    var n = num(v);
    if (n === null) return "N/A";
    return n.toLocaleString("en-IN", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
  }

  function fmtSigned(v, d) {
    var n = num(v);
    if (n === null) return "N/A";
    var s = n.toLocaleString("en-IN", { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 });
    return (n > 0 ? "+" : "") + s;
  }

  function fmtPct(v, d) {
    var n = num(v);
    if (n === null) return "N/A";
    return (n > 0 ? "+" : "") + n.toFixed(d === undefined ? 2 : d) + "%";
  }

  function compact(v) {
    var n = num(v);
    if (n === null) return "N/A";
    var a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(2) + " Cr";
    if (a >= 1e5) return (n / 1e5).toFixed(2) + " L";
    if (a >= 1e3) return (n / 1e3).toFixed(1) + " K";
    return String(Math.round(n));
  }

  function compactSigned(v) {
    var n = num(v);
    if (n === null) return "N/A";
    return (n > 0 ? "+" : n < 0 ? "−" : "") + compact(Math.abs(n));
  }

  function fmtGreek(v, d) {
    var n = num(v);
    if (n === null) return "N/A";
    return n.toFixed(d === undefined ? 3 : d);
  }

  function fmtCell(v, fmt) {
    switch (fmt) {
      case "price": return fmtPrice(v);
      case "oi": return compact(v);
      case "signedOi": return compactSigned(v);
      case "num2": return fmtNum(v, 2);
      case "greek": return fmtGreek(v, 3);
      case "greek5": return fmtGreek(v, 5);
      default: return fmtPrice(v);
    }
  }

  function cls(v) {
    var n = num(v);
    if (n === null) return "tp-num-neutral";
    return n > 0 ? "tp-num-pos" : n < 0 ? "tp-num-neg" : "tp-num-neutral";
  }

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function timeOnly(iso) {
    if (!iso) return "—";
    var m = String(iso).match(/(\d{2}:\d{2}:\d{2})/);
    return m ? m[1] : String(iso);
  }

  function ageLabel(seconds) {
    var n = num(seconds);
    if (n === null) return "—";
    if (n < 1) return "now";
    if (n < 60) return Math.round(n) + "s ago";
    if (n < 3600) return Math.round(n / 60) + "m ago";
    return Math.round(n / 3600) + "h ago";
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value === null || value === undefined ? "N/A" : value;
  }

  function setHTML(id, html) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  function toast(message, kind) {
    var wrap = $("#tpToasts");
    if (!wrap) return;
    var el = document.createElement("div");
    el.className = "tp-toast" + (kind ? " " + kind : "");
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(function () {
      el.style.opacity = "0";
      setTimeout(function () { el.remove(); }, 220);
    }, 4200);
  }

  /* ------------------------------------------------------------------ */
  /* API                                                                 */
  /* ------------------------------------------------------------------ */
  function api(path, opts) {
    opts = opts || {};
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeout || 20000) : null;
    return fetch(path, {
      method: opts.method || "GET",
      headers: opts.body ? { "Content-Type": "application/json" } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl ? ctrl.signal : undefined,
      cache: "no-store"
    }).then(function (res) {
      if (timer) clearTimeout(timer);
      return res.json().catch(function () { return { ok: false, error: "Invalid JSON from " + path }; });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      return { ok: false, error: err && err.name === "AbortError" ? "Request timed out" : String(err) };
    });
  }

  function guard(key, promise) {
    if (S.inflight[key]) return Promise.resolve(null);
    S.inflight[key] = true;
    return promise.finally(function () { S.inflight[key] = false; });
  }

  /* ------------------------------------------------------------------ */
  /* Settings / appearance                                               */
  /* ------------------------------------------------------------------ */
  function applyAppearance() {
    var theme = S.settings.theme || "tradeal-dark";
    var density = S.settings.density || "compact";
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.setAttribute("data-density", density);
    try {
      localStorage.setItem("tradeal_pro_density", density);
      localStorage.setItem("tradeal_pro_theme", theme);
    } catch (e) { /* storage may be disabled */ }
    var themeIcon = $("#tpThemeIcon");
    if (themeIcon) themeIcon.textContent = theme === "hostycare" ? "🟣" : (theme === "cloudflare" ? "🟠" : (theme === "tradeal-light" ? "☀️" : "🌙"));
    var label = $("#tpThemeToggle .tp-mode-label");
    if (label) label.textContent = theme === "hostycare" ? "Purple" : (theme === "cloudflare" ? "Cloudflare" : (theme === "tradeal-light" ? "Light" : "Dark"));
    $$("#densityControl button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-density") === density);
    });
    var themeSel = $("#themeControl");
    if (themeSel) themeSel.value = theme;
    if (S.chartReady) restyleCharts();
  }

  function loadLocalAppearance() {
    try {
      var d = localStorage.getItem("tradeal_pro_density");
      var t = localStorage.getItem("tradeal_pro_theme");
      if (d) S.settings.density = d;
      if (t) S.settings.theme = t;
    } catch (e) { /* ignore */ }
    applyAppearance();
  }

  function applySettingsToControls() {
    setValue("#refreshControl", S.settings.refresh_seconds);
    setValue("#defaultTickerControl", S.settings.default_ticker);
    var th = S.settings.thresholds || {};
    setValue("#thIndex", th.index_move_pct);
    setValue("#thPcrHigh", th.pcr_high);
    setValue("#thPcrLow", th.pcr_low);
    setValue("#thBreadthHigh", th.breadth_high);
    setValue("#thBreadthLow", th.breadth_low);
    setValue("#thStale", th.stale_seconds);
    setValue("#modalThIndex", th.index_move_pct);
    setValue("#modalThPcrHigh", th.pcr_high);
    setValue("#modalThPcrLow", th.pcr_low);
    setValue("#modalThBreadthHigh", th.breadth_high);
    setValue("#modalThBreadthLow", th.breadth_low);
  }

  function setValue(sel, value) {
    var el = $(sel);
    if (el && value !== undefined && value !== null) el.value = value;
  }

  function saveSettings(patch, done) {
    api("/api/pro/settings", { method: "POST", body: patch }).then(function (res) {
      if (res && res.ok) {
        S.settings = Object.assign({}, S.settings, res.settings || {});
        applyAppearance();
        applySettingsToControls();
        restartPolling();
        if (done) done(null, res);
        toast("Settings saved.", "success");
      } else {
        toast((res && res.error) || "Could not save settings.", "error");
        if (done) done(res && res.error);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Clock / connection                                                  */
  /* ------------------------------------------------------------------ */
  function tickClock() {
    var now = new Date();
    var ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
    var hh = String(ist.getHours()).padStart(2, "0");
    var mm = String(ist.getMinutes()).padStart(2, "0");
    var ss = String(ist.getSeconds()).padStart(2, "0");
    setText("tpClock", hh + ":" + mm + ":" + ss + " IST");
  }

  function setConnection(status, label) {
    var el = $("#tpConnection");
    if (!el) return;
    el.className = "tp-conn " + (status || "");
    var text = el.querySelector("span:last-child");
    if (text) text.textContent = label || status || "Connecting";
  }

  function setMarketStatus(open) {
    var el = $("#tpMarketStatus");
    if (!el) return;
    el.classList.toggle("closed", !open);
    var text = el.querySelector("span:last-child");
    if (text) text.textContent = open ? "NSE Live" : "Market Closed";
  }

  function loadHealth() {
    return guard("health", api("/api/pro/health")).then(function (res) {
      if (!res || !res.ok) {
        setConnection("offline", "Offline");
        return;
      }
      S.health = res;
      S.loggedIn = !!res.logged_in;
      var status = res.connection || "offline";
      var labels = { live: "Live feed", connected: "Connected", delayed: "Delayed", offline: "Kite offline" };
      setConnection(status, labels[status] || status);
      setMarketStatus(!!res.market_open && status !== "offline");
      setText("diagConnection", status);
      setText("diagTime", res.ist_time || "—");
      setText("diagAge", ageLabel(res.last_chain_age_seconds));
      if (!S.loggedIn && status === "offline") {
        setBanner("Kite session not connected. Open the Live Desk to sign in with Kite. Analytics show N/A until an authorised session exists.");
      }
    });
  }

  function setBanner(text, isError) {
    var el = $("#tpDataBannerText");
    var banner = $("#tpDataBanner");
    if (!el) return;
    el.textContent = text;
    if (banner) banner.classList.toggle("tp-banner-error", !!isError);
  }

  function stampSync() {
    var now = new Date();
    var ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
    var label = "Last sync: " + ist.toLocaleTimeString("en-IN", { hour12: false }) + " IST";
    setText("tpLastSync", label);
    setText("tpUpdatedAt", "Updated " + ist.toLocaleTimeString("en-IN", { hour12: false }));
  }

  /* ------------------------------------------------------------------ */
  /* Market indices                                                      */
  /* ------------------------------------------------------------------ */
  function sparkline(values, up) {
    if (!values || values.length < 2) return "";
    var w = 100, h = 22, min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var span = max - min || 1;
    var pts = values.map(function (v, i) {
      var x = (i / (values.length - 1)) * w;
      var y = h - ((v - min) / span) * (h - 3) - 1.5;
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    var color = up ? "#34D399" : "#F87171";
    var fill = up ? "rgba(16,185,129,.16)" : "rgba(239,68,68,.14)";
    return '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
      '<polygon points="0,' + h + " " + pts + " " + w + "," + h + '" fill="' + fill + '"/>' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>';
  }

  function renderMarket(data) {
    if (!data || !data.ok) {
      if (data && data.error) setBanner("Market data unavailable: " + data.error + ". Values shown as N/A.", true);
      return;
    }
    S.market = data;
    (data.indices || []).forEach(function (idx) {
      var card = document.querySelector('.tp-index-card[data-index="' + idx.symbol + '"]');
      if (!card) return;
      card.classList.remove("skeleton-card");
      var up = num(idx.change) !== null && num(idx.change) >= 0;
      var value = card.querySelector(".tp-index-value");
      var change = card.querySelector(".tp-index-change");
      var time = card.querySelector(".tp-index-time");
      var meta = card.querySelector(".tp-index-meta");
      var spark = card.querySelector(".tp-spark");
      if (value) value.textContent = fmtPrice(idx.ltp);
      if (change) {
        change.className = "tp-index-change " + (num(idx.change) === null ? "" : up ? "up" : "down");
        change.textContent = num(idx.change) === null
          ? "N/A"
          : (up ? "▲ " : "▼ ") + fmtSigned(idx.change, 2) + " (" + fmtPct(idx.change_pct, 2) + ")";
      }
      if (time) time.textContent = idx.timestamp || "—";
      if (meta) meta.textContent = "H: " + fmtPrice(idx.high) + " · L: " + fmtPrice(idx.low) +
        " · O: " + fmtPrice(idx.open) + " · PC: " + fmtPrice(idx.prev_close);
      if (spark) spark.innerHTML = sparkline(idx.sparkline, up);
    });
    setMarketStatus(!!data.market_open);
    setText("tpUpdatedAt", "Updated " + timeOnly(data.as_of));
  }

  /* ------------------------------------------------------------------ */
  /* Accounts                                                            */
  /* ------------------------------------------------------------------ */
  function renderAccounts(data) {
    if (!data || !data.ok) return;
    S.accounts = data;
    var accounts = data.accounts || [];

    [1, 2].forEach(function (n) {
      var acc = accounts[n - 1];
      var card = document.getElementById("tpAccountCard" + n);
      if (!card) return;
      if (!acc) {
        setText("tpAcc" + n + "Mode", "Not configured");
        setText("tpAcc" + n + "Funds", "N/A");
        card.classList.remove("skeleton-card");
        return;
      }
      card.classList.remove("skeleton-card");
      setText("tpAcc" + n + "Title", acc.label || acc.id);
      setText("tpAcc" + n + "Mode", acc.data_mode === "paper" ? "Kite · Paper" : "Kite · Live");
      setText("tpAcc" + n + "Funds", acc.available_funds === null || acc.available_funds === undefined ? "N/A" : "₹" + fmtNum(acc.available_funds, 0));
      var pnl = acc.day_pnl;
      var pnlEl = document.getElementById("tpAcc" + n + "Pnl");
      if (pnlEl) {
        pnlEl.textContent = num(pnl) === null ? "Day P&L N/A" : "Day P&L " + (pnl >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(pnl), 0);
        pnlEl.style.color = num(pnl) === null ? "" : pnl >= 0 ? "var(--tp-green-2)" : "var(--tp-red-2)";
      }
      setText("tpAcc" + n + "Badge", acc.connected ? (acc.data_mode === "paper" ? "PAPER" : "LIVE") : "OFFLINE");
      var lbtn = document.getElementById("tpAcc" + n + "LoginBtn");
      if (lbtn) {
        lbtn.textContent = acc.connected ? "✓ Connected" : "Login Kite";
        lbtn.classList.toggle("connected", !!acc.connected);
      }
    });

    // Multi-account grid
    var grid = $("#accountGrid");
    if (grid) {
      grid.innerHTML = accounts.length ? accounts.map(function (acc, idx) {
        return '<div class="tp-account-tile">' +
          '<div class="tp-account-tile-head"><span class="dot ' + (acc.connected ? "dot-green" : "dot-red") + '"></span>' +
          "<strong>" + esc(acc.label || acc.id) + "</strong><span>" + esc((acc.data_mode || "").toUpperCase()) + "</span>" +
          '<button type="button" class="tp-mini-login-btn ' + (acc.connected ? "connected" : "") + '" style="margin-left:auto;" onclick="tpLoginAccountById(\'' + esc(acc.id) + '\')">' + (acc.connected ? "Re-login" : "Login Kite") + "</button></div>" +
          '<div class="tp-account-tile-grid">' +
          "<div>Funds<strong>" + (acc.available_funds === null ? "N/A" : "₹" + fmtNum(acc.available_funds, 0)) + "</strong></div>" +
          "<div>Day P&amp;L<strong class=\"" + cls(acc.day_pnl) + "\">" + (acc.day_pnl === null ? "N/A" : fmtSigned(acc.day_pnl, 0)) + "</strong></div>" +
          "<div>MTM<strong class=\"" + cls(acc.current_mtm) + "\">" + (acc.current_mtm === null ? "N/A" : fmtSigned(acc.current_mtm, 0)) + "</strong></div>" +
          "<div>Open positions<strong>" + fmtNum(acc.open_positions, 0) + "</strong></div>" +
          "</div></div>";
      }).join("") : '<div class="tp-empty-inline">No Kite accounts configured.</div>';
    }

    var tbody = $("#accountTableBody");
    if (tbody) {
      tbody.innerHTML = accounts.length ? accounts.map(function (acc) {
        return "<tr><td>" + esc(acc.label || acc.id) + "</td>" +
          "<td>" + (acc.available_funds === null ? "N/A" : fmtNum(acc.available_funds, 0)) + "</td>" +
          "<td class=\"" + cls(acc.day_pnl) + "\">" + (acc.day_pnl === null ? "N/A" : fmtSigned(acc.day_pnl, 0)) + "</td>" +
          "<td>" + (acc.day_return_pct === null ? "N/A" : fmtPct(acc.day_return_pct, 2)) + "</td>" +
          "<td>" + fmtNum(acc.open_positions, 0) + "</td>" +
          "<td>" + esc((acc.data_mode || "").toUpperCase()) + "</td>" +
          "<td>" + (acc.connected ? "Connected" : "Offline") + "</td></tr>";
      }).join("") : '<tr><td colspan="7" class="muted-cell">No Kite accounts configured.</td></tr>';
    }
    setText("accountsStatus", accounts.length + " accounts");

    // Portfolio snapshot
    var sel = $("#portfolioAccount");
    if (sel) {
      var current = sel.value || S.accountFilter || "all";
      sel.innerHTML = '<option value="all">All Accounts</option>' + accounts.map(function (acc) {
        return '<option value="' + esc(acc.id) + '">' + esc(acc.label || acc.id) + "</option>";
      }).join("");
      sel.value = current;
      if (!sel.value) sel.value = "all";
      S.accountFilter = sel.value;
    }
    renderPortfolio(data, S.accountFilter);
  }

  function renderPortfolio(data, accountId) {
    var view = data.selected;
    var accounts = data.accounts || [];
    if (accountId && accountId !== "all") {
      var found = accounts.filter(function (a) { return a.id === accountId; })[0];
      if (found) view = found;
    }
    if (!view) return;
    var funds = num(view.available_funds);
    var pnl = num(view.day_pnl);
    var total = num(view.current_mtm);
    setText("portfolioSub", view.label || "Combined accounts");
    setText("portfolioTotal", funds === null ? "N/A" : "₹" + compact(funds));
    var pnlEl = $("#portfolioPnl");
    if (pnlEl) {
      pnlEl.textContent = pnl === null ? "Day P&L N/A" : (pnl >= 0 ? "+" : "−") + "₹" + compact(Math.abs(pnl));
      pnlEl.style.color = pnl === null ? "" : pnl >= 0 ? "var(--tp-green-2)" : "var(--tp-red-2)";
    }
    var allocation = (accountId === "all" || !accountId) ? (data.allocation || []) : buildAllocation(view);
    var allocEl = $("#portfolioAlloc");
    if (allocEl) {
      allocEl.innerHTML = allocation.length ? allocation.slice(0, 5).map(function (a, i) {
        var dots = ["dot-orange", "dot-purple", "dot-blue", "dot-green", "dot-grey"];
        return '<div><span class="dot ' + dots[i % dots.length] + '"></span>' + esc(a.label) +
          "<strong>" + (a.pct === null ? "N/A" : a.pct.toFixed(1) + "%") + "</strong><em>₹" + compact(a.value) + "</em></div>";
      }).join("") : '<div class="tp-empty-inline">No position exposure available.</div>';
    }
    var cashPct = num(view.available_funds) !== null && num(view.current_mtm)
      ? Math.max(0, Math.min(100, (view.available_funds / Math.max(1, view.available_funds + Math.abs(view.current_mtm))) * 100))
      : 0;
    var donut = $("#portfolioDonut");
    if (donut) donut.style.setProperty("--p", cashPct ? cashPct.toFixed(1) : 0);
    setText("portfolioSource", "Kite margins + guardian");
    setText("portfolioAsOf", timeOnly(data.as_of));
  }

  function buildAllocation(view) {
    var rows = (view.positions || []).map(function (p) {
      return { label: p.symbol, value: Math.abs(num(p.value) || 0) };
    }).filter(function (r) { return r.value > 0; });
    rows.sort(function (a, b) { return b.value - a.value; });
    var cash = Math.abs(num(view.available_funds) || 0);
    var total = rows.reduce(function (s, r) { return s + r.value; }, 0) + cash;
    rows.forEach(function (r) { r.pct = total ? (r.value / total) * 100 : 0; });
    if (cash) rows.push({ label: "Cash", value: cash, pct: total ? (cash / total) * 100 : 0 });
    return rows;
  }

  /* ------------------------------------------------------------------ */
  /* Metric deck                                                         */
  /* ------------------------------------------------------------------ */
  function setRing(id, pct) {
    var el = document.getElementById(id);
    if (!el) return;
    var p = Math.max(0, Math.min(100, num(pct) === null ? 0 : pct));
    el.style.setProperty("--p", p.toFixed(1));
  }

  function renderMetrics(chain) {
    if (!chain || !chain.ok) return;
    var pro = chain.pro || {};
    var pcr = num(chain.pcr);
    setText("pcrValue", pcr === null ? "—" : pcr.toFixed(2));
    setText("pcrDisplay", pcr === null ? "N/A" : pcr.toFixed(2));
    setText("pcrSub", "Put " + compact(chain.total_put_oi) + " / Call " + compact(chain.total_call_oi));
    var bias = $("#pcrBias");
    if (bias) {
      if (pcr === null) { bias.textContent = "N/A"; bias.className = "tp-pill tp-pill-muted"; }
      else if (pcr >= 1.2) { bias.textContent = "Put heavy"; bias.className = "tp-pill"; }
      else if (pcr <= 0.8) { bias.textContent = "Call heavy"; bias.className = "tp-pill tp-pill-red"; }
      else { bias.textContent = "Balanced"; bias.className = "tp-pill tp-pill-muted"; }
    }
    setRing("ringPcr", pcr === null ? 0 : Math.min(100, (pcr / 2) * 100));

    // Max pain gauge
    var maxPain = num(chain.max_pain);
    var spot = num(chain.spot_price);
    setText("maxPainValue", maxPain === null ? "—" : fmtNum(maxPain, 0));
    setText("maxPainDisplay", maxPain === null ? "N/A" : fmtNum(maxPain, 0));
    setText("maxPainSub", "Lowest writer payout");
    var mpDelta = $("#maxPainDelta");
    if (mpDelta) {
      if (maxPain === null || spot === null) { mpDelta.textContent = "spot N/A"; mpDelta.className = "tp-pill tp-pill-muted"; }
      else {
        var diff = spot - maxPain;
        mpDelta.textContent = "spot " + (diff >= 0 ? "+" : "−") + fmtNum(Math.abs(diff), 0);
        mpDelta.className = "tp-pill " + (Math.abs(diff) < (num(chain.strike_interval) || 1) ? "tp-pill-muted" : diff > 0 ? "tp-pill" : "tp-pill-red");
      }
    }
    var gaugePct = 50;
    if (maxPain !== null && spot !== null && num(chain.strike_interval)) {
      gaugePct = 50 + Math.max(-45, Math.min(45, ((maxPain - spot) / (num(chain.strike_interval) * 10)) * 100));
    }
    var needle = $("#gaugeMaxPainNeedle");
    if (needle) needle.style.transform = "rotate(" + ((gaugePct / 100) * 240 - 120) + "deg)";
    var fill = $("#gaugeMaxPainFill");
    if (fill) fill.setAttribute("stroke-dasharray", (gaugePct * 1.32).toFixed(1) + " 132");

    // Straddle / expected move
    var straddle = num(pro.straddle);
    setText("straddleValue", straddle === null ? "—" : fmtNum(straddle, 0));
    setText("straddleDisplay", straddle === null ? "N/A" : fmtNum(straddle, 2));
    setText("straddleSub", "CE + PE premium");
    var em = pro.expected_move;
    var movePill = $("#straddleMove");
    if (movePill) {
      if (!em) { movePill.textContent = "Expected move N/A"; movePill.className = "tp-pill tp-pill-muted"; }
      else {
        movePill.textContent = "Expected ±" + fmtNum(em.points, 0) + " (" + fmtNum(em.pct, 2) + "%)";
        movePill.className = "tp-pill tp-pill-muted";
      }
    }
    setRing("ringStraddle", em && num(em.pct) !== null ? Math.min(100, (em.pct / 4) * 100) : 0);

    // IV
    var iv = num(chain.atm_iv);
    setText("ivValue", iv === null ? "—" : iv.toFixed(1) + "%");
    setText("ivDisplay", iv === null ? "N/A" : iv.toFixed(2) + "%");
    var ivRank = num(chain.iv_rank);
    var ivPctile = num(chain.iv_percentile);
    var ivSamples = num((pro.iv || {}).samples);
    setText("ivSub", "IV rank " + (ivRank === null ? "N/A" : ivRank.toFixed(1) + "%") +
      (ivSamples === null ? "" : " · " + ivSamples + " samples"));
    var ivPill = $("#ivPercentilePill");
    if (ivPill) {
      ivPill.textContent = "Percentile " + (ivPctile === null ? "N/A" : ivPctile.toFixed(1) + "%");
      ivPill.className = "tp-pill " + (ivPctile === null ? "tp-pill-muted" : ivPctile >= 80 ? "tp-pill-red" : ivPctile <= 20 ? "tp-pill" : "tp-pill-muted");
    }
    setRing("ringIv", ivPctile !== null ? ivPctile : (iv === null ? 0 : Math.min(100, (iv / 40) * 100)));

    // Greeks
    var g = pro.greeks || {};
    var rows = chain.rows || [];
    var focusRow = null;
    if (S.focusOption && S.focusStrike !== null) {
      focusRow = rows.filter(function (r) { return num(r.strike) === num(S.focusStrike); })[0] || null;
    }
    var focusSide = (S.focusOption && S.focusOption.instrument_type === "PE") ? "pe" : "ce";
    var kpiG = (focusRow && focusRow[focusSide]) ? focusRow[focusSide] : g;
    setText("greekDelta", fmtGreek(g.delta, 3));
    setText("greekGamma", fmtGreek(g.gamma, 5));
    setText("greekTheta", fmtGreek(g.theta, 2));
    setText("greekVega", fmtGreek(g.vega, 2));
    setText("greekRho", fmtGreek(g.rho, 3));
    setText("greekDeltaBig", fmtGreek(kpiG.delta, 3));
    setText("greekGammaBig", fmtGreek(kpiG.gamma, 5));
    setText("greekThetaBig", fmtGreek(kpiG.theta, 2));
    setText("greekVegaBig", fmtGreek(kpiG.vega, 2));
    setText("greekRhoBig", fmtGreek(kpiG.rho, 3));
    if (S.focusOption && S.focusStrike !== null) {
      setText("greeksStatus", S.focusOption.tradingsymbol || (S.ticker + " " + fmtNum(S.focusStrike, 0) + " " + (S.focusOption.instrument_type || "")));
      setText("greeksSub", "Selected strike ±5 · " + (chain.nearest_expiry || "nearest expiry"));
    } else {
      setText("greeksStatus", g.atm_strike === null || g.atm_strike === undefined ? "N/A" : S.ticker + " · ATM " + fmtNum(g.atm_strike, 0));
      setText("greeksSub", "ATM ±5 strikes · " + (chain.nearest_expiry || "nearest expiry"));
    }

    // IV analytics panel
    setText("ivBig", iv === null ? "N/A" : iv.toFixed(2) + "%");
    setText("ivBigSub", "ATM " + (chain.atm_strike ? fmtNum(chain.atm_strike, 0) : "—") + " · " + (chain.nearest_expiry || "expiry N/A"));
    setText("ivRank", ivRank === null ? "N/A" : ivRank.toFixed(1) + "%");
    setText("ivPercentile", ivPctile === null ? "N/A" : ivPctile.toFixed(1) + "%");
    var skew = pro.skew;
    setText("ivSkew", skew ? fmtSigned(skew.skew_points, 2) : "N/A");
    setText("ivAsOf", timeOnly(pro.as_of));
    setText("hv20", "N/A");
    renderIvSmile(pro.iv_smile || []);

    // OI panels
    var oi = pro.oi || {};
    setText("chainPcr", pcr === null ? "N/A" : pcr.toFixed(2));
    setText("chainMaxPain", maxPain === null ? "N/A" : fmtNum(maxPain, 0));
    setText("chainIv", iv === null ? "N/A" : iv.toFixed(2) + "%");
    setText("chainCeOi", compact(chain.total_call_oi));
    setText("chainPeOi", compact(chain.total_put_oi));
    setText("chainAsOf", "Source: " + (pro.source || "Kite Connect") + " · as of " + (pro.as_of || "—"));

    setText("oiPeShare", chain.total_call_oi || chain.total_put_oi
      ? Math.round((num(chain.total_put_oi) || 0) / Math.max(1, (num(chain.total_put_oi) || 0) + (num(chain.total_call_oi) || 0)) * 100) + "%"
      : "—");
    setText("totalCallOi", compact(chain.total_call_oi));
    setText("totalPutOi", compact(chain.total_put_oi));
    setText("oiPcr", pcr === null ? "N/A" : pcr.toFixed(2));
    setText("wallCe", oi.highest_call_oi ? fmtNum(oi.highest_call_oi.strike, 0) : "N/A");
    setText("wallPe", oi.highest_put_oi ? fmtNum(oi.highest_put_oi.strike, 0) : "N/A");
    setText("oiTotalCe", compact(oi.total_call_oi));
    setText("oiTotalPe", compact(oi.total_put_oi));
    setText("oiTotalCeChg", oi.change_call_oi === null ? "Δ N/A" : "Δ " + compactSigned(oi.change_call_oi));
    setText("oiTotalPeChg", oi.change_put_oi === null ? "Δ N/A" : "Δ " + compactSigned(oi.change_put_oi));
    setText("oiWallCe", oi.highest_call_oi ? fmtNum(oi.highest_call_oi.strike, 0) : "N/A");
    setText("oiWallPe", oi.highest_put_oi ? fmtNum(oi.highest_put_oi.strike, 0) : "N/A");
    setText("oiAsOf", timeOnly(pro.as_of));
    setText("oiDeepStatus", oi.change_oi_basis === "unavailable" ? "ΔOI pending" : "ΔOI ready");
    var donut = $("#oiDonut");
    if (donut && (num(chain.total_put_oi) || 0) > 0) {
      donut.style.setProperty("--p", Math.min(100, ((num(chain.total_put_oi) || 0) / Math.max(1, (num(chain.total_put_oi) || 0) + (num(chain.total_call_oi) || 0))) * 100).toFixed(1));
    }
    renderOiBars(chain.rows || []);
    renderBuildup(pro.oi_buildup || []);

    // Greeks table
    renderGreeksTable(chain.rows || [], chain);
    if (typeof renderTrapIndicator === "function") renderTrapIndicator(pro.trap, chain.ticker);

    // Chain footer
    setText("chainSubtitle", chain.ticker + " · expiry " + (chain.nearest_expiry || "N/A") + " · " + (chain.rows || []).length + " strikes");
    setText("chainAsOf", "Source: " + (pro.source || "Kite Connect") + " · as of " + (pro.as_of || "—"));
    var feed = $("#chainFeedDot");
    if (feed) {
      var fresh = pro.as_of_ts && (Date.now() / 1000 - pro.as_of_ts) < 60;
      feed.className = "tp-feed-dot " + (fresh ? "live" : "stale");
      feed.title = fresh ? "Feed live" : "Feed older than 60s";
    }
  }

  function renderOiBars(rows) {
    var wrap = $("#oiStrikeBars");
    if (!wrap) return;
    if (!rows.length) { wrap.innerHTML = '<div class="tp-empty-inline">No strikes loaded.</div>'; return; }
    var max = 1;
    rows.forEach(function (r) {
      max = Math.max(max, num(r.ce && r.ce.oi) || 0, num(r.pe && r.pe.oi) || 0);
    });
    var sliced = rows.slice(0, 51);
    wrap.innerHTML = sliced.map(function (r) {
      var ce = num(r.ce && r.ce.oi) || 0;
      var pe = num(r.pe && r.pe.oi) || 0;
      return '<div class="tp-oi-bar-group" title="' + fmtNum(r.strike, 0) + ' · CE ' + compact(ce) + " · PE " + compact(pe) + '">' +
        '<i class="ce" style="height:' + Math.max(1, (ce / max) * 100) + '%"></i>' +
        '<i class="pe" style="height:' + Math.max(1, (pe / max) * 100) + '%"></i></div>';
    }).join("") + '<div class="tp-oi-bars-axis"><span>' + fmtNum(sliced[0].strike, 0) + "</span><span>" +
      fmtNum(sliced[sliced.length - 1].strike, 0) + "</span></div>";
  }

  function renderBuildup(list) {
    var wrap = $("#oiBuildup");
    if (!wrap) return;
    var known = list.filter(function (b) { return b.call || b.put; });
    if (!known.length) {
      wrap.innerHTML = '<div class="tp-empty-inline">Build-up classification appears after two chain snapshots.</div>';
      return;
    }
    var klass = {
      "Long Buildup": "buildup-long",
      "Short Buildup": "buildup-short",
      "Short Covering": "buildup-cover",
      "Long Unwinding": "buildup-unwind"
    };
    var atm = num(S.chain && S.chain.atm_strike);
    if (atm !== null) {
      known = known.slice().sort(function (a, b) {
        return Math.abs(num(a.strike) - atm) - Math.abs(num(b.strike) - atm);
      });
    }
    known = known.slice(0, 10).sort(function (a, b) { return num(a.strike) - num(b.strike); });
    wrap.innerHTML = known.map(function (b) {
      return '<div class="tp-buildup-row"><strong>' + fmtNum(b.strike, 0) + "</strong>" +
        '<span class="tp-buildup-tag ' + (klass[b.call] || "buildup-unwind") + '">CE ' + (b.call || "—") + "</span>" +
        '<span class="tp-buildup-tag ' + (klass[b.put] || "buildup-unwind") + '">PE ' + (b.put || "—") + "</span></div>";
    }).join("");
  }

  function renderTrapIndicator(trap, ticker) {
    setText("tpTrapTicker", ticker || S.ticker || "NIFTY");
    if (!trap || !trap.ok) return;
    var banner = $("#tpTrapBanner");
    if (banner) banner.className = "tp-trap-banner " + (trap.bias || "neutral");
    setText("tpTrapSignal", trap.signal || "NO TRAP");
    setText("tpTrapAction", trap.action || "—");
    setText("tpTrapCeScore", (trap.ce_trap_score || 0) + "%");
    setText("tpTrapPeScore", (trap.pe_trap_score || 0) + "%");
    setText("tpTrapIntensity", (trap.intensity || 0) + "%");
    setText("tpTrapSummary", trap.summary || "—");
    setText("tpTrapBadge", (trap.bias || "neutral").toUpperCase() + " · " + (trap.intensity || 0) + "%");

    var tbody = $("#tpTrapBody");
    if (!tbody) return;
    var list = trap.trapped_strikes || [];
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted-cell">No writer strikes breached or unwinding right now.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(function (t) {
      var isBull = t.bias === "Bullish";
      return "<tr>" +
        "<td><strong>" + fmtNum(t.strike, 0) + "</strong></td>" +
        "<td>" + esc(t.writer_side) + "</td>" +
        "<td>" + compact(t.oi) + "</td>" +
        "<td>" + (t.change_oi === null || t.change_oi === undefined ? "—" : compactSigned(t.change_oi)) + "</td>" +
        "<td>₹" + fmtPrice(t.ltp) + "</td>" +
        '<td><span class="tp-greeks-badge ' + (t.status === "TRAPPED" ? "focus" : "") + '">' + esc(t.status) + "</span></td>" +
        '<td style="color:' + (isBull ? "#10b981" : "#ef4444") + ';font-weight:700;">' + esc(t.bias) + "</td>" +
        "</tr>";
    }).join("");
  }

  window.tpRefreshTrap = function () {
    api("/api/pro/trap?ticker=" + encodeURIComponent(S.ticker) + "&force=1").then(function (res) {
      if (res && res.ok) renderTrapIndicator(res, res.ticker);
    });
  };

  window.tpRunTrapBacktest = function () {
    var days = (document.getElementById("tpTrapBtDays") && document.getElementById("tpTrapBtDays").value) || "15";
    var tf = (document.getElementById("tpTrapBtTf") && document.getElementById("tpTrapBtTf").value) || "15minute";
    var strict = !!(document.getElementById("tpTrapBtStrict") && document.getElementById("tpTrapBtStrict").checked);
    setText("tpTrapBtStats", "Running backtest…");
    api("/api/pro/trap/backtest?ticker=" + encodeURIComponent(S.ticker) + "&days=" + encodeURIComponent(days) + "&interval=" + encodeURIComponent(tf) + "&strict=" + (strict ? "1" : "0"))
      .then(function (res) {
        var tbody = document.getElementById("tpTrapBtBody");
        if (!res || !res.ok) {
          setText("tpTrapBtStats", (res && res.error) || "Backtest unavailable");
          if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="muted-cell">' + esc((res && res.error) || "No historical candles.") + "</td></tr>";
          return;
        }
        setText("tpTrapBtStats", (res.strict ? "[A+ Filter] " : "[Raw] ") + (res.total_traps || 0) + " traps · Win Rate " + (res.win_rate || 0) + "% (" + (res.wins || 0) + "W/" + (res.losses || 0) + "L) · Net " + (res.net_points >= 0 ? "+" : "") + res.net_points + " pts");
        if (!tbody) return;
        var evs = res.events || [];
        if (!evs.length) {
          tbody.innerHTML = '<tr><td colspan="8" class="muted-cell">No writer traps triggered in this window.</td></tr>';
          return;
        }
        tbody.innerHTML = evs.map(function (e) {
          var isBull = e.bias === "Bullish";
          var ptsCol = e.points >= 0 ? "#10b981" : "#ef4444";
          return "<tr>" +
            "<td>" + esc(e.time || "—") + "</td>" +
            '<td style="color:' + (isBull ? "#10b981" : "#ef4444") + ';font-weight:700;">' + esc(e.signal) + "</td>" +
            "<td><strong>" + fmtNum(e.strike, 0) + "</strong></td>" +
            "<td>" + fmtNum(e.entry, 2) + "</td>" +
            "<td>" + fmtNum(e.exit, 2) + "</td>" +
            '<td style="color:' + ptsCol + ';font-weight:800;">' + (e.points >= 0 ? "+" : "") + fmtNum(e.points, 2) + "</td>" +
            '<td><span class="tp-greeks-badge ' + (e.win ? "" : "focus") + '">' + (e.win ? "WIN" : "LOSS") + "</span></td>" +
            "<td>" + esc(e.reason || "") + "</td>" +
            "</tr>";
        }).join("");
      });
  };

  function renderGreeksTable(rows, chain) {
    var tbody = $("#greeksTableBody");
    if (!tbody) return;
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="17" class="muted-cell">Load an option chain to populate Greeks.</td></tr>';
      return;
    }
    var atm = num(chain && chain.atm_strike);
    var targetStrike = S.focusStrike !== null ? num(S.focusStrike) : atm;
    var centerIdx = -1;
    if (targetStrike !== null) {
      var bestDiff = Infinity;
      rows.forEach(function (r, idx) {
        var d = Math.abs((num(r.strike) || 0) - targetStrike);
        if (d < bestDiff) { bestDiff = d; centerIdx = idx; }
      });
    }
    if (centerIdx === -1) centerIdx = Math.floor(rows.length / 2);
    var start = Math.max(0, centerIdx - 5);
    var end = Math.min(rows.length, centerIdx + 6);
    var sliced = rows.slice(start, end);
    var focusType = S.focusOption && S.focusOption.instrument_type;

    tbody.innerHTML = sliced.map(function (r) {
      var ce = r.ce || {}, pe = r.pe || {};
      var sVal = num(r.strike);
      var isAtm = atm !== null && sVal === atm;
      var isFocus = S.focusStrike !== null && sVal === num(S.focusStrike);
      var rowCls = isFocus ? "tp-focus-row" : (isAtm ? "tp-atm-row" : "");
      var ceCls = (isFocus && focusType === "CE") ? "tp-focus-cell" : "";
      var peCls = (isFocus && focusType === "PE") ? "tp-focus-cell" : "";
      var badge = isFocus
        ? '<span class="tp-greeks-badge focus">' + esc(focusType || "SEL") + "</span>"
        : (isAtm ? '<span class="tp-greeks-badge">ATM</span>' : "");
      var ceIv = num(ce.iv) === null ? "N/A" : num(ce.iv).toFixed(2) + "%";
      var peIv = num(pe.iv) === null ? "N/A" : num(pe.iv).toFixed(2) + "%";
      return '<tr class="' + rowCls + '">' +
        "<td>" + compact(ce.oi) + "</td>" +
        "<td>" + ceIv + "</td>" +
        '<td class="' + ceCls + '">' + fmtPrice(ce.ltp) + "</td>" +
        '<td class="' + ceCls + '">' + fmtGreek(ce.delta, 3) + "</td>" +
        '<td class="' + ceCls + '">' + fmtGreek(ce.gamma, 5) + "</td>" +
        '<td class="' + ceCls + '">' + fmtGreek(ce.theta, 2) + "</td>" +
        '<td class="' + ceCls + '">' + fmtGreek(ce.vega, 2) + "</td>" +
        '<td class="' + ceCls + '">' + fmtGreek(ce.rho, 3) + "</td>" +
        '<td class="tp-td-strike">' + fmtNum(r.strike, 0) + badge + "</td>" +
        '<td class="' + peCls + '">' + fmtGreek(pe.delta, 3) + "</td>" +
        '<td class="' + peCls + '">' + fmtGreek(pe.gamma, 5) + "</td>" +
        '<td class="' + peCls + '">' + fmtGreek(pe.theta, 2) + "</td>" +
        '<td class="' + peCls + '">' + fmtGreek(pe.vega, 2) + "</td>" +
        '<td class="' + peCls + '">' + fmtGreek(pe.rho, 3) + "</td>" +
        '<td class="' + peCls + '">' + fmtPrice(pe.ltp) + "</td>" +
        "<td>" + peIv + "</td>" +
        "<td>" + compact(pe.oi) + "</td>" +
        "</tr>";
    }).join("");
  }

  /* ------------------------------------------------------------------ */
  /* Option chain                                                        */
  /* ------------------------------------------------------------------ */
  function sideCols(side) {
    var order = side === "calls" ? CALL_ORDER : PUT_ORDER;
    return order.filter(function (k) { return S.columns.indexOf(k) !== -1; }).map(function (k) { return COLUMNS[k]; });
  }

  function buildChainHead() {
    var thead = $("#chainThead");
    if (!thead) return;
    var calls = sideCols("calls");
    var puts = sideCols("puts");
    var html = "";
    if (S.chainSide === "both") {
      html = "<tr>" +
        '<th class="tp-th-calls" colspan="' + calls.length + '">CALLS</th>' +
        '<th class="tp-th-strike" rowspan="2">STRIKE</th>' +
        '<th class="tp-th-puts" colspan="' + puts.length + '">PUTS</th></tr><tr>' +
        calls.map(function (c) { return '<th class="tp-th-calls" title="' + esc(c.title) + '">' + esc(c.label) + "</th>"; }).join("") +
        puts.map(function (c) { return '<th class="tp-th-puts" title="' + esc(c.title) + '">' + esc(c.label) + "</th>"; }).join("") +
        "</tr>";
    } else if (S.chainSide === "calls") {
      html = '<tr><th class="tp-th-strike">STRIKE</th>' +
        calls.map(function (c) { return '<th class="tp-th-calls" title="' + esc(c.title) + '">' + esc(c.label) + "</th>"; }).join("") + "</tr>";
    } else {
      html = '<tr><th class="tp-th-strike">STRIKE</th>' +
        puts.map(function (c) { return '<th class="tp-th-puts" title="' + esc(c.title) + '">' + esc(c.label) + "</th>"; }).join("") + "</tr>";
    }
    thead.innerHTML = html;
  }

  function chainCellHtml(value, fmt, extraCls) {
    if (fmt === "signedOi") {
      return '<td class="' + extraCls + ' ' + cls(value) + '">' + fmtCell(value, fmt) + "</td>";
    }
    return '<td class="' + extraCls + '">' + fmtCell(value, fmt) + "</td>";
  }

  function ltpOrderCellHtml(ltpVal, sideCls, ticker, optType, strike, tradingsymbol, expiry, lotSize) {
    var pxTxt = fmtCell(ltpVal, "price");
    var args = [ticker, optType, strike, tradingsymbol || "", expiry || "", ltpVal || 0, lotSize || 1]
      .map(function (v) { return "'" + String(v).replace(/'/g, "\\'") + "'"; }).join(",");
    return '<td class="tp-oc-ltp-cell ' + sideCls + '">' + pxTxt +
      '<span class="tp-oc-bs-wrap">' +
      '<button type="button" class="tp-oc-b" title="Buy ' + esc(optType) + '" onclick="event.stopPropagation();tpOpenChainOrderModal(\'BUY\',' + args + ')">B</button>' +
      '<button type="button" class="tp-oc-s" title="Sell ' + esc(optType) + '" onclick="event.stopPropagation();tpOpenChainOrderModal(\'SELL\',' + args + ')">S</button>' +
      "</span></td>";
  }

  function oiCellHtml(value, maxOi, extraCls) {
    var n = num(value);
    var width = n !== null && maxOi > 0 ? Math.max(2, Math.min(100, (Math.abs(n) / maxOi) * 100)) : 0;
    return '<td class="tp-oi-cell ' + extraCls + '"><span class="tp-oi-bar" style="width:' + width.toFixed(1) + '%"></span><span>' +
      compact(n) + "</span></td>";
  }

  function rowKey(row) { return String(num(row.strike)); }

  function renderChain(chain, opts) {
    opts = opts || {};
    if (!chain || !chain.ok) {
      if (chain && chain.error) {
        setBanner("Option chain unavailable: " + chain.error + ". No values are invented.", true);
      }
      return;
    }
    S.chain = chain;
    S.lastChainAt = Date.now();

    // Expiry dropdown
    var expSel = $("#chainExpiry");
    if (expSel && chain.available_expiries && chain.available_expiries.length) {
      var current = S.expiry || chain.nearest_expiry;
      expSel.innerHTML = chain.available_expiries.map(function (e) {
        return '<option value="' + esc(e) + '">' + esc(e) + "</option>";
      }).join("");
      expSel.value = current;
      if (!expSel.value) expSel.value = chain.available_expiries[0];
      S.expiry = expSel.value;
    }
    var tickerSel = $("#chainTicker");
    if (tickerSel && chain.ticker) {
      var found = $$("option", tickerSel).some(function (o) { return o.value === chain.ticker; });
      if (!found) {
        var opt = document.createElement("option");
        opt.value = chain.ticker;
        opt.textContent = chain.ticker;
        tickerSel.appendChild(opt);
      }
      tickerSel.value = chain.ticker;
    }
    setText("chartTicker", chain.ticker || S.ticker);

    var rows = chain.rows || [];
    var maxOi = 1;
    rows.forEach(function (r) {
      maxOi = Math.max(maxOi, num(r.ce && r.ce.oi) || 0, num(r.pe && r.pe.oi) || 0);
    });

    buildChainHead();
    var tbody = $("#chainTbody");
    if (!tbody) return;

    if (!rows.length) {
      tbody.innerHTML = '<tr><td class="tp-empty-cell" colspan="20"><div class="tp-empty"><strong>No strikes available</strong><span>Kite returned an empty chain for this expiry.</span></div></td></tr>';
      renderMetrics(chain);
      return;
    }

    var spot = num(chain.spot_price);
    var calls = sideCols("calls");
    var puts = sideCols("puts");
    var colspan = calls.length + puts.length + 1;

    // Reuse rows when the strike set is unchanged (no full re-render per poll).
    var existing = {};
    $$("#chainTbody tr[data-strike]").forEach(function (tr) { existing[tr.getAttribute("data-strike")] = tr; });
    var wanted = {};
    rows.forEach(function (r) { wanted[rowKey(r)] = true; });

    Object.keys(existing).forEach(function (key) {
      if (!wanted[key]) {
        var next = existing[key].nextElementSibling;
        if (next && next.classList.contains("tp-expand-row")) next.remove();
        existing[key].remove();
      }
    });

    rows.forEach(function (r, index) {
      var key = rowKey(r);
      var tr = existing[key];
      if (!tr) {
        tr = document.createElement("tr");
        tr.setAttribute("data-strike", key);
        tbody.appendChild(tr);
      }
      var isAtm = !!r.is_atm;
      var itmCall = spot !== null && num(r.strike) !== null && num(r.strike) < spot;
      var itmPut = spot !== null && num(r.strike) !== null && num(r.strike) > spot;
      tr.className = (isAtm ? "tp-atm " : "") + (itmCall ? "tp-itm-call " : "") + (itmPut ? "tp-itm-put " : "");

      var html = "";
      var ce = r.ce || {};
      var pe = r.pe || {};
      if (S.chainSide === "both" || S.chainSide === "calls") {
        calls.forEach(function (c) {
          if (c.key === "oi") html += oiCellHtml(ce.oi, maxOi, "tp-call-side");
          else if (c.key === "bid") html += chainCellHtml(ce.bid, "price", "tp-call-side tp-bid");
          else if (c.key === "ask") html += chainCellHtml(ce.ask, "price", "tp-call-side tp-ask");
          else if (c.key === "ltp") html += ltpOrderCellHtml(ce.ltp, "tp-call-side", chain.ticker || S.ticker, "CE", r.strike, ce.tradingsymbol || "", chain.nearest_expiry || S.expiry || "", chain.lot_size || 1);
          else html += chainCellHtml(ce[c.key], c.fmt, "tp-call-side");
        });
      }
      html += '<td class="tp-td-strike">' + fmtNum(r.strike, 0) + (isAtm ? '<span class="tp-atm-tag">ATM</span>' : "") +
        (r.is_resistance ? '<span class="tp-wall-tag">R</span>' : "") + (r.is_support ? '<span class="tp-wall-tag">S</span>' : "") + "</td>";
      if (S.chainSide === "both" || S.chainSide === "puts") {
        puts.forEach(function (c) {
          if (c.key === "oi") html += oiCellHtml(pe.oi, maxOi, "tp-put-side");
          else if (c.key === "bid") html += chainCellHtml(pe.bid, "price", "tp-put-side tp-bid");
          else if (c.key === "ask") html += chainCellHtml(pe.ask, "price", "tp-put-side tp-ask");
          else if (c.key === "ltp") html += ltpOrderCellHtml(pe.ltp, "tp-put-side", chain.ticker || S.ticker, "PE", r.strike, pe.tradingsymbol || "", chain.nearest_expiry || S.expiry || "", chain.lot_size || 1);
          else html += chainCellHtml(pe[c.key], c.fmt, "tp-put-side");
        });
      }
      tr.innerHTML = html;
      tr.setAttribute("data-index", String(index));
      tr.onclick = function () { toggleExpand(tr, r, colspan); };
    });

    // Order rows by strike ascending. Expansion rows are rebuilt afterwards so
    // they always sit directly under the correct strike.
    $$("#chainTbody tr.tp-expand-row").forEach(function (tr) { tr.remove(); });
    var ordered = rows.map(function (r) { return tbody.querySelector('tr[data-strike="' + rowKey(r) + '"]'); }).filter(Boolean);
    ordered.forEach(function (tr) { tbody.appendChild(tr); });

    renderMetrics(chain);

    if (S.expandStrike !== null && wanted[S.expandStrike]) {
      var expRow = tbody.querySelector('tr[data-strike="' + S.expandStrike + '"]');
      var row = rows.filter(function (r) { return rowKey(r) === S.expandStrike; })[0];
      if (expRow && row) toggleExpand(expRow, row, colspan, true);
    }

    // Sync Quantsapp-style Strategy Architect with live option chain.
    if (typeof syncBuilderWithChain === "function") {
      syncBuilderWithChain(chain);
    }

    // Trigger Market Risk Alarm popup on High Volatility or Range-Bound / Choppy regime.
    if (chain.market_regime && (chain.market_regime.is_high_volatility || chain.market_regime.is_range_bound)) {
      tpTriggerRegimeAlarm(chain.market_regime, chain.ticker || S.ticker);
    }

    // Fetch an educational payoff once live premiums are available (updates miniPayoff too).
    var payoffSel = $("#payoffStrategy");
    if (payoffSel && payoffSel.value && (!S.payoff || S.payoff.ticker !== chain.ticker)) {
      loadPayoff(payoffSel.value, false);
    }

    if (opts.center) centerAtm();
  }

  function toggleExpand(tr, row, colspan, forceOpen) {
    var key = rowKey(row);
    var next = tr.nextElementSibling;
    var isOpen = next && next.classList.contains("tp-expand-row");
    if (isOpen) {
      next.remove();
      if (S.expandStrike === key) S.expandStrike = null;
      if (!forceOpen) return;
    }
    if (forceOpen && isOpen) return;
    var ce = row.ce || {}, pe = row.pe || {};
    var box = document.createElement("tr");
    box.className = "tp-expand-row";
    box.innerHTML = '<td colspan="' + colspan + '"><div class="tp-expand-box">' +
      "<div>CE contract<strong>" + esc(ce.tradingsymbol || "N/A") + "</strong></div>" +
      "<div>PE contract<strong>" + esc(pe.tradingsymbol || "N/A") + "</strong></div>" +
      "<div>CE ΔOI / ΔOI %<strong>" + compactSigned(ce.change_oi) + " / " + (num(ce.change_oi_pct) === null ? "N/A" : fmtPct(ce.change_oi_pct, 2)) + "</strong></div>" +
      "<div>PE ΔOI / ΔOI %<strong>" + compactSigned(pe.change_oi) + " / " + (num(pe.change_oi_pct) === null ? "N/A" : fmtPct(pe.change_oi_pct, 2)) + "</strong></div>" +
      "<div>CE bid / ask<strong>" + fmtPrice(ce.bid) + " / " + fmtPrice(ce.ask) + "</strong></div>" +
      "<div>PE bid / ask<strong>" + fmtPrice(pe.bid) + " / " + fmtPrice(pe.ask) + "</strong></div>" +
      "<div>CE IV / Δ / Θ<strong>" + fmtGreek(ce.iv, 2) + " / " + fmtGreek(ce.delta, 3) + " / " + fmtGreek(ce.theta, 2) + "</strong></div>" +
      "<div>PE IV / Δ / Θ<strong>" + fmtGreek(pe.iv, 2) + " / " + fmtGreek(pe.delta, 3) + " / " + fmtGreek(pe.theta, 2) + "</strong></div>" +
      "<div>Snapshot basis<strong>" + esc(row.change_oi_basis || "previous server snapshot") + "</strong></div>" +
      "<div>Previous snapshot<strong>" + (row.previous_snapshot_ts ? new Date(row.previous_snapshot_ts * 1000).toLocaleTimeString("en-IN", { hour12: false }) : "N/A") + "</strong></div>" +
      "</div></td>";
    tr.parentNode.insertBefore(box, tr.nextSibling);
    S.expandStrike = key;
  }

  function centerAtm() {
    var scroll = $("#chainScroll");
    var atm = scroll && scroll.querySelector("tr.tp-atm");
    if (scroll && atm) {
      var top = atm.offsetTop - scroll.clientHeight / 2 + atm.clientHeight / 2;
      scroll.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }
  }

  function loadChain(force, opts) {
    opts = opts || {};
    var strikesN = S.focusStrike !== null ? Math.max(S.strikes, 25) : S.strikes;
    var url = "/api/pro/chain?ticker=" + encodeURIComponent(S.ticker) +
      "&strikes_n=" + encodeURIComponent(strikesN) +
      (S.expiry ? "&expiry=" + encodeURIComponent(S.expiry) : "") +
      (force ? "&force=1" : "");
    return guard("chain", api(url, { timeout: 30000 })).then(function (res) {
      if (!res) return;
      if (res.ok) {
        renderChain(res, { center: opts.center || S.autoCenter });
        S.autoCenter = false;
        stampSync();
        setBanner("Analytics are educational. Data source: " + (res.pro && res.pro.source || "Kite Connect") + ". Values labelled N/A are unavailable — never fabricated.");
        if (opts.scrollToGreeks) {
          var gEl = document.getElementById("greeks-analytics");
          if (gEl) gEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } else {
        renderChain(res);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Market breadth                                                      */
  /* ------------------------------------------------------------------ */
  function renderBreadth(data) {
    if (!data || !data.ok) return;
    S.breadth = data;
    var ratio = num(data.advance_ratio);
    setText("breadthPct", ratio === null ? "N/A" : ratio.toFixed(0) + "%");
    setText("breadthAdvances", fmtNum(data.advances, 0));
    setText("breadthDeclines", fmtNum(data.declines, 0));
    setText("breadthUnchanged", fmtNum(data.unchanged, 0));
    setText("breadthSource", data.source || "Nifty 50 constituents");
    setText("breadthAsOf", timeOnly(data.as_of));
    setText("breadthStatus", data.market_open === true ? "Live" : data.market_open === false ? "Closed" : "—");
    setRing("breadthRing", ratio === null ? 0 : ratio);
    var ring = $("#breadthRing");
    if (ring) ring.style.setProperty("--ring", ratio !== null && ratio < 50 ? "#EF4444" : "#10B981");

    var hist = $("#breadthHistogram");
    if (hist) {
      var buckets = data.histogram || [];
      var max = buckets.reduce(function (m, b) { return Math.max(m, num(b.count) || 0); }, 1);
      hist.innerHTML = buckets.map(function (b) {
        var h = Math.max(3, ((num(b.count) || 0) / max) * 100);
        return '<div class="tp-breadth-bar ' + (b.tone === "down" ? "down" : "") + '" title="' + esc(b.label) + ": " + fmtNum(b.count, 0) + '">' +
          '<i style="height:' + h + '%"></i><span>' + esc(b.label) + "</span></div>";
      }).join("");
    }
  }

  /* ------------------------------------------------------------------ */
  /* FII / DII                                                           */
  /* ------------------------------------------------------------------ */
  function renderFiiDii(data) {
    if (!data) return;
    function one(kind, id) {
      var net = num((data[kind] || {}).net);
      var el = document.getElementById(id);
      if (!el) return;
      if (net === null) { el.textContent = "N/A"; el.style.color = ""; return; }
      el.textContent = (net >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(net), 0) + " Cr";
      el.style.color = net >= 0 ? "var(--tp-green-2)" : "var(--tp-red-2)";
    }
    one("fii", "fiiNet");
    one("dii", "diiNet");
    var note = $("#fiiDiiSource");
    if (note) {
      if (data.status === "unavailable") note.textContent = "No authorised feed — N/A";
      else if (data.status === "current") note.textContent = (data.source || "Authorised import") + " · " + (data.as_of || "");
      else note.textContent = (data.reason || "Feed stale") + " · N/A";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Strategies / payoff                                                 */
  /* ------------------------------------------------------------------ */
  function polyline(values, w, h, pad) {
    if (!values || values.length < 2) return "";
    var min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var span = max - min || 1;
    return values.map(function (v, i) {
      var x = pad + (i / (values.length - 1)) * (w - pad * 2);
      var y = h - pad - ((v - min) / span) * (h - pad * 2);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
  }

  function renderIvSmile(smile) {
    var el = $("#ivSmileChart");
    if (!el) return;
    var pts = smile.filter(function (s) { return num(s.iv) !== null; });
    if (pts.length < 2) {
      el.innerHTML = '<div class="tp-empty-inline">IV smile requires valid premiums and IV across strikes.</div>';
      return;
    }
    var w = 200, h = 88, pad = 6;
    var values = pts.map(function (p) { return p.iv; });
    var min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var span = max - min || 1;
    var coords = pts.map(function (p, i) {
      var x = pad + (i / (pts.length - 1)) * (w - pad * 2);
      var y = h - pad - ((p.iv - min) / span) * (h - pad * 2);
      return { x: x, y: y, atm: p.is_atm, iv: p.iv, strike: p.strike };
    });
    var line = coords.map(function (c) { return c.x.toFixed(1) + "," + c.y.toFixed(1); }).join(" ");
    var area = "0," + (h - pad) + " " + line + " " + (w - pad) + "," + (h - pad);
    el.innerHTML = '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
      '<polygon points="' + area + '" fill="rgba(59,130,246,.10)"/>' +
      '<polyline points="' + line + '" fill="none" stroke="#38BDF8" stroke-width="1.8" stroke-linejoin="round"/>' +
      coords.map(function (c) {
        return '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="' + (c.atm ? 3.2 : 1.8) + '" fill="' +
          (c.atm ? "#F59E0B" : "#38BDF8") + '"><title>' + fmtNum(c.strike, 0) + " · IV " + fmtNum(c.iv, 2) + "%</title></circle>";
      }).join("") + "</svg>";
  }

  function renderPayoffSvg(el, curve, spot) {
    if (!el) return;
    if (!curve || curve.length < 2) {
      el.innerHTML = '<div class="tp-empty-inline">Payoff requires live ATM premiums.</div>';
      return;
    }
    var w = 320, h = 92, pad = 8;
    var pnls = curve.map(function (p) { return p.pnl; });
    var prices = curve.map(function (p) { return p.price; });
    var minP = Math.min.apply(null, pnls), maxP = Math.max.apply(null, pnls);
    var spanP = maxP - minP || 1;
    var y0 = h - pad - ((0 - minP) / spanP) * (h - pad * 2);
    var pts = curve.map(function (p, i) {
      var x = pad + (i / (curve.length - 1)) * (w - pad * 2);
      var y = h - pad - ((p.pnl - minP) / spanP) * (h - pad * 2);
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    var spotX = null;
    if (num(spot) !== null && prices.length > 1) {
      var lo = prices[0], hi = prices[prices.length - 1];
      if (hi !== lo) spotX = pad + ((spot - lo) / (hi - lo)) * (w - pad * 2);
    }
    el.innerHTML = '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
      '<line x1="0" y1="' + y0.toFixed(1) + '" x2="' + w + '" y2="' + y0.toFixed(1) + '" stroke="rgba(148,163,184,.35)" stroke-width="1" stroke-dasharray="3 3"/>' +
      (spotX !== null ? '<line x1="' + spotX.toFixed(1) + '" y1="0" x2="' + spotX.toFixed(1) + '" y2="' + h + '" stroke="rgba(245,158,11,.45)" stroke-width="1" stroke-dasharray="2 3"/>' : "") +
      '<polyline points="' + pts + '" fill="none" stroke="#8B5CF6" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/>' +
      "</svg>";
  }

  function lbl(value, label) {
    if (value !== null && value !== undefined) return fmtNum(value, 0);
    return label || "N/A";
  }

  /* ------------------------------------------------------------------ */
  /* Quantsapp-style Strategy Architect (Black-76, POP, 4 Mistakes)      */
  /* ------------------------------------------------------------------ */
  var STRAT_META = {
    bull_call_spread: { label: "Bull Call Spread", view: "bullish", icon: "↗", desc: "Buy ATM CE + Sell OTM CE. Defined-risk bullish debit spread; caps upside in exchange for lower cost and reduced Theta drag." },
    bull_put_spread: { label: "Bull Put Spread", view: "bullish", icon: "↗", desc: "Sell ATM/near-ATM PE + Buy lower OTM PE. Defined-risk bullish credit spread; profits from upward drift, Theta decay, and IV crush." },
    bear_put_spread: { label: "Bear Put Spread", view: "bearish", icon: "↘", desc: "Buy ATM PE + Sell lower OTM PE. Defined-risk bearish debit spread; lowers breakeven vs naked Put buying." },
    bear_call_spread: { label: "Bear Call Spread", view: "bearish", icon: "↘", desc: "Sell ATM/near-ATM CE + Buy higher OTM CE. Defined-risk bearish credit spread; benefits when spot stays below short strike." },
    short_strangle: { label: "Short Strangle", view: "neutral", icon: "⚖", desc: "Sell OTM CE + Sell OTM PE. High-POP range-bound credit setup; profits if spot stays between breakevens, but carries undefined tail risk." },
    short_straddle: { label: "Short Straddle", view: "neutral", icon: "◎", desc: "Sell ATM CE + Sell ATM PE. Maximum Theta decay at ATM; best when IV is elevated and spot stays pinned near ATM." },
    iron_condor: { label: "Iron Condor", view: "neutral", icon: "▣", desc: "Short Strangle hedged with outer OTM CE & PE wings. Defined-risk neutral credit strategy that prevents unlimited tail loss." },
    iron_butterfly: { label: "Iron Butterfly", view: "neutral", icon: "❖", desc: "Sell ATM Straddle + Buy OTM CE & PE wings. High reward-to-risk defined-risk setup for tight range / expiry pinning." },
    long_straddle: { label: "Long Straddle", view: "volatile", icon: "⚡", desc: "Buy ATM CE + Buy ATM PE. Profits from a sharp breakout in either direction; requires volatility expansion to beat Theta decay." },
    long_strangle: { label: "Long Strangle", view: "volatile", icon: "⚡", desc: "Buy OTM CE + Buy OTM PE. Lower-cost volatility breakout setup; needs a larger move past outer breakevens." }
  };

  function normPdf(x) {
    return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  }

  function normCdf(x) {
    var t = 1 / (1 + 0.2316419 * Math.abs(x));
    var d = 0.3989422804 * Math.exp(-x * x / 2);
    var p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }

  function b76(F, K, T, sigma, type) {
    if (T <= 1e-6 || sigma <= 1e-6 || F <= 0 || K <= 0) {
      var intr = type === "CE" ? Math.max(F - K, 0) : Math.max(K - F, 0);
      var d = type === "CE" ? (F > K ? 1 : 0) : (F < K ? -1 : 0);
      return { price: intr, delta: d, gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    var sqT = Math.sqrt(T);
    var d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / (sigma * sqT);
    var d2 = d1 - sigma * sqT;
    var nd1 = normCdf(d1), nd2 = normCdf(d2), pdf = normPdf(d1);
    var price = type === "CE" ? (F * nd1 - K * nd2) : (K * (1 - nd2) - F * (1 - nd1));
    var delta = type === "CE" ? nd1 : nd1 - 1;
    var gamma = pdf / (F * sigma * sqT);
    var theta = -(F * pdf * sigma) / (2 * sqT * 365);
    var vega = (F * pdf * sqT) / 100;
    var rho = type === "CE" ? (K * T * nd2) / 100 : -(K * T * (1 - nd2)) / 100;
    return { price: price, delta: delta, gamma: gamma, theta: theta, vega: vega, rho: rho };
  }

  function findChainRow(strike) {
    var rows = (S.chain && S.chain.rows) || [];
    var target = num(strike);
    var best = null, bestDiff = Infinity;
    rows.forEach(function (r) {
      var d = Math.abs((num(r.strike) || 0) - (target || 0));
      if (d < bestDiff) { bestDiff = d; best = r; }
    });
    return best;
  }

  function makeLeg(side, strike, type, lots) {
    var row = findChainRow(strike);
    var legData = row ? (type === "CE" ? row.ce : row.pe) : {};
    var cmp = num(legData && legData.ltp) || 0;
    return {
      side: side,
      strike: row ? num(row.strike) : num(strike),
      type: type,
      lots: lots || 1,
      entry: cmp,
      cmp: cmp,
      iv: num(legData && legData.iv),
      oi: num(legData && legData.oi) || 0,
      bid: num(legData && legData.bid),
      ask: num(legData && legData.ask),
      delta: num(legData && legData.delta) || 0,
      gamma: num(legData && legData.gamma) || 0,
      theta: num(legData && legData.theta) || 0,
      vega: num(legData && legData.vega) || 0,
      rho: num(legData && legData.rho) || 0
    };
  }

  function buildTemplateLegs(key) {
    var chain = S.chain;
    if (!chain || !chain.ok) return [];
    var atm = num(chain.atm_strike) || num(chain.spot_price) || 0;
    var step = num(chain.strike_interval) || 50;
    switch (key) {
      case "bull_call_spread":
        return [makeLeg("BUY", atm, "CE", 1), makeLeg("SELL", atm + 2 * step, "CE", 1)];
      case "bull_put_spread":
        return [makeLeg("SELL", atm, "PE", 1), makeLeg("BUY", atm - 2 * step, "PE", 1)];
      case "bear_put_spread":
        return [makeLeg("BUY", atm, "PE", 1), makeLeg("SELL", atm - 2 * step, "PE", 1)];
      case "bear_call_spread":
        return [makeLeg("SELL", atm, "CE", 1), makeLeg("BUY", atm + 2 * step, "CE", 1)];
      case "short_straddle":
        return [makeLeg("SELL", atm, "CE", 1), makeLeg("SELL", atm, "PE", 1)];
      case "iron_condor":
        return [
          makeLeg("BUY", atm - 4 * step, "PE", 1),
          makeLeg("SELL", atm - 2 * step, "PE", 1),
          makeLeg("SELL", atm + 2 * step, "CE", 1),
          makeLeg("BUY", atm + 4 * step, "CE", 1)
        ];
      case "iron_butterfly":
        return [
          makeLeg("BUY", atm - 2 * step, "PE", 1),
          makeLeg("SELL", atm, "PE", 1),
          makeLeg("SELL", atm, "CE", 1),
          makeLeg("BUY", atm + 2 * step, "CE", 1)
        ];
      case "long_straddle":
        return [makeLeg("BUY", atm, "CE", 1), makeLeg("BUY", atm, "PE", 1)];
      case "long_strangle":
        return [makeLeg("BUY", atm + 2 * step, "CE", 1), makeLeg("BUY", atm - 2 * step, "PE", 1)];
      case "short_strangle":
      default:
        return [makeLeg("SELL", atm + 2 * step, "CE", 1), makeLeg("SELL", atm - 2 * step, "PE", 1)];
    }
  }

  function syncBuilderWithChain(chain) {
    if (!chain || !chain.ok) return;
    var b = S.builder;
    var tickerChanged = b.ticker !== chain.ticker;
    b.ticker = chain.ticker;
    var dte = Math.max(1, num(chain.dte_days) !== null ? num(chain.dte_days) : 5);
    var slider = $("#stDaySlider");
    if (slider) {
      slider.max = String(dte);
      if (b.dayOffset > dte) b.dayOffset = 0;
      slider.value = String(b.dayOffset);
    }
    if (tickerChanged || !b.legs.length) {
      b.legs = buildTemplateLegs(b.strategy);
      b.target = num(chain.spot_price);
      var tInp = $("#stTargetInput");
      if (tInp && b.target !== null) tInp.value = Math.round(b.target);
    } else {
      b.legs.forEach(function (leg) {
        var fresh = makeLeg(leg.side, leg.strike, leg.type, leg.lots);
        leg.cmp = fresh.cmp;
        leg.iv = fresh.iv;
        leg.oi = fresh.oi;
        leg.bid = fresh.bid;
        leg.ask = fresh.ask;
        leg.delta = fresh.delta;
        leg.gamma = fresh.gamma;
        leg.theta = fresh.theta;
        leg.vega = fresh.vega;
        leg.rho = fresh.rho;
      });
    }
    recalcBuilder();
  }

  function findBreakevens(pts) {
    var bes = [];
    for (var i = 1; i < pts.length; i++) {
      var y1 = pts[i - 1].pnl, y2 = pts[i].pnl;
      if ((y1 <= 0 && y2 > 0) || (y1 >= 0 && y2 < 0) || y1 === 0) {
        var frac = y2 === y1 ? 0 : (0 - y1) / (y2 - y1);
        var x = pts[i - 1].price + frac * (pts[i].price - pts[i - 1].price);
        if (!bes.length || Math.abs(bes[bes.length - 1] - x) > 1) bes.push(x);
      }
    }
    return bes;
  }

  function calcPopPct(pts, spot, atmIvPct, T) {
    if (!pts.length || !spot || spot <= 0 || T <= 1e-6 || !atmIvPct || atmIvPct <= 0) {
      var pos = pts.filter(function (p) { return p.pnl > 0; }).length;
      return pts.length ? (pos / pts.length) * 100 : null;
    }
    var sigma = atmIvPct / 100;
    var sqT = Math.sqrt(T);
    var prob = 0;
    for (var i = 1; i < pts.length; i++) {
      var midPnl = (pts[i - 1].pnl + pts[i].pnl) / 2;
      if (midPnl <= 0) continue;
      var p1 = Math.max(1e-6, pts[i - 1].price), p2 = Math.max(1e-6, pts[i].price);
      var z1 = (Math.log(p1 / spot) + 0.5 * sigma * sigma * T) / (sigma * sqT);
      var z2 = (Math.log(p2 / spot) + 0.5 * sigma * sigma * T) / (sigma * sqT);
      prob += Math.max(0, normCdf(z2) - normCdf(z1));
    }
    return Math.max(0, Math.min(99.9, prob * 100));
  }

  function recalcBuilder() {
    var chain = S.chain;
    var b = S.builder;
    if (!chain || !chain.ok) return;
    var spot = num(chain.spot_price) || num(chain.atm_strike) || 0;
    var atm = num(chain.atm_strike) || spot;
    var step = num(chain.strike_interval) || 50;
    var lot = num(chain.lot_size) || 1;
    var mult = Math.max(1, b.multiplier || 1);
    var dte = Math.max(1, num(chain.dte_days) !== null ? num(chain.dte_days) : 5);
    var remDays = Math.max(0.05, dte - (b.dayOffset || 0));
    var T_sim = remDays / 365;
    var T_exp = dte / 365;
    var atmIv = num(chain.atm_iv) || 14;

    setText("stDayLabel", "Day " + (b.dayOffset || 0) + " / " + dte);
    setText("stIvShiftVal", (b.ivShift > 0 ? "+" : "") + (b.ivShift || 0) + "%");
    setText("stMultVal", mult + "x");

    var legs = b.legs || [];
    var netUnit = 0, netEntryTotal = 0;
    var netD = 0, netG = 0, netT = 0, netV = 0, netR = 0;
    legs.forEach(function (l) {
      var sign = l.side === "BUY" ? 1 : -1;
      var qty = l.lots * lot * mult;
      netUnit += -sign * l.entry * l.lots;
      netEntryTotal += -sign * l.entry * qty;
      netD += sign * (l.delta || 0) * l.lots * mult;
      netG += sign * (l.gamma || 0) * l.lots * mult;
      netT += sign * (l.theta || 0) * qty;
      netV += sign * (l.vega || 0) * qty;
      netR += sign * (l.rho || 0) * qty;
    });

    var xs = [];
    var half = 12;
    for (var i = -half; i <= half; i++) xs.push(Math.round((atm + i * step) * 100) / 100);

    function evalAt(x, T_eval, isExpiry) {
      var pnl = 0;
      legs.forEach(function (l) {
        var sign = l.side === "BUY" ? 1 : -1;
        var qty = l.lots * lot * mult;
        var sigma = Math.max(0.02, ((l.iv || atmIv) + (b.ivShift || 0)) / 100);
        var val = isExpiry
          ? (l.type === "CE" ? Math.max(x - l.strike, 0) : Math.max(l.strike - x, 0))
          : b76(x, l.strike, T_eval, sigma, l.type).price;
        pnl += sign * (val - l.entry) * qty;
      });
      return Math.round(pnl);
    }

    var expCurve = xs.map(function (x) { return { price: x, pnl: evalAt(x, 0, true) }; });
    var todCurve = xs.map(function (x) { return { price: x, pnl: evalAt(x, T_sim, false) }; });

    var maxP = Math.max.apply(null, expCurve.map(function (p) { return p.pnl; }));
    var minP = Math.min.apply(null, expCurve.map(function (p) { return p.pnl; }));
    var netCeLots = legs.reduce(function (s, l) { return l.type === "CE" ? s + (l.side === "BUY" ? l.lots : -l.lots) : s; }, 0);
    var netPeLots = legs.reduce(function (s, l) { return l.type === "PE" ? s + (l.side === "BUY" ? l.lots : -l.lots) : s; }, 0);
    var unlimProfit = netCeLots > 0;
    var unlimLoss = netCeLots < 0 || netPeLots < 0;

    var expBe = findBreakevens(expCurve);
    var todBe = findBreakevens(todCurve);
    var expPop = calcPopPct(expCurve, spot, atmIv, T_exp);
    var todPop = calcPopPct(todCurve, spot, Math.max(2, atmIv + (b.ivShift || 0)), T_sim);

    var meta = STRAT_META[b.strategy] || { label: "Custom Strategy", desc: "Custom multi-leg combination built on live option chain premiums and Black-76 Greeks." };
    setText("stKpiName", meta.label);
    setText("stKpiFair", fmtNum(spot, 1));
    var creditStr = (netEntryTotal >= 0 ? "Cr +" : "Dr −") + "₹" + fmtNum(Math.abs(netEntryTotal), 0);
    var netEl = $("#stKpiNetPrice");
    if (netEl) {
      netEl.textContent = creditStr;
      netEl.className = netEntryTotal >= 0 ? "text-green" : "text-red";
    }
    setText("stKpiMaxP", unlimProfit ? "Unlimited" : "₹" + fmtNum(maxP, 0));
    setText("stKpiMaxL", unlimLoss ? "Unlimited" : "₹" + fmtNum(minP, 0));
    setText("stKpiExpBe", expBe.length ? expBe.map(function (x) { return fmtNum(x, 0); }).join(" / ") : "N/A");
    setText("stKpiTodBe", todBe.length ? todBe.map(function (x) { return fmtNum(x, 0); }).join(" / ") : "N/A");
    setText("stKpiExpPop", expPop !== null ? expPop.toFixed(1) + "%" : "N/A");
    setText("stKpiTodPop", todPop !== null ? todPop.toFixed(1) + "%" : "N/A");
    setText("stratUnderstandBox", meta.label + ": " + meta.desc + " (1 lot = " + lot + " qty · Net " + creditStr + ")");

    setText("stNetDelta", fmtSigned(netD, 2));
    setText("stNetGamma", fmtSigned(netG, 4));
    var thEl = $("#stNetTheta");
    if (thEl) {
      thEl.textContent = (netT >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(netT), 0) + "/d";
      thEl.className = netT >= 0 ? "text-green" : "text-red";
    }
    setText("stNetVega", (netV >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(netV), 0));
    setText("stNetRho", (netR >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(netR), 0));

    var tgt = num(b.target) !== null ? num(b.target) : spot;
    var tgtPnl = evalAt(tgt, T_sim, b.dayOffset >= dte);
    var tgtEl = $("#stTargetPnl");
    if (tgtEl) {
      tgtEl.textContent = (tgtPnl >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(tgtPnl), 0);
      tgtEl.className = tgtPnl >= 0 ? "text-green" : "text-red";
    }

    renderStratLegsTable();
    renderArchitectPayoffSvg($("#payoffChart"), {
      expCurve: expCurve,
      todCurve: todCurve,
      spot: spot,
      target: tgt,
      rows: chain.rows || []
    });
    renderFourMistakes(legs, {
      netCeLots: netCeLots,
      netPeLots: netPeLots,
      netTheta: netT,
      netVega: netV,
      atmIv: atmIv,
      dte: dte,
      unlimLoss: unlimLoss,
      maxP: maxP,
      minP: minP
    });
  }

  function renderStratLegsTable() {
    var tbody = $("#stratLegsBody");
    if (!tbody) return;
    var chain = S.chain || {};
    var lot = num(chain.lot_size) || 1;
    var exp = chain.nearest_expiry || "—";
    var mult = Math.max(1, S.builder.multiplier || 1);
    var legs = S.builder.legs || [];
    if (!legs.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="muted-cell">No legs — click + Add leg or choose a strategy.</td></tr>';
      return;
    }
    tbody.innerHTML = legs.map(function (l, idx) {
      var sign = l.side === "BUY" ? 1 : -1;
      var qty = l.lots * lot * mult;
      var mtm = sign * (l.cmp - l.entry) * qty;
      return '<tr data-leg="' + idx + '">' +
        '<td><button type="button" class="tp-bs-pill ' + (l.side === "BUY" ? "buy" : "sell") + '" data-act="bs">' + (l.side === "BUY" ? "B" : "S") + "</button></td>" +
        "<td>" + esc(exp) + "</td>" +
        '<td><div class="tp-stepper"><button type="button" class="tp-step-btn" data-act="k-minus">−</button><span>' + fmtNum(l.strike, 0) + '</span><button type="button" class="tp-step-btn" data-act="k-plus">+</button></div></td>' +
        '<td><button type="button" class="tp-type-pill" data-act="type">' + esc(l.type) + "</button></td>" +
        '<td><div class="tp-stepper"><button type="button" class="tp-step-btn" data-act="q-minus">−</button><span>' + fmtNum(qty, 0) + '</span><button type="button" class="tp-step-btn" data-act="q-plus">+</button></div></td>' +
        "<td>" + fmtPrice(l.entry) + "</td>" +
        "<td>" + fmtPrice(l.cmp) + "</td>" +
        '<td class="' + (mtm >= 0 ? "text-green" : "text-red") + '">' + (mtm >= 0 ? "+" : "−") + fmtNum(Math.abs(mtm), 0) + "</td>" +
        '<td><button type="button" class="tp-step-btn" data-act="del" title="Remove leg">×</button></td>' +
        "</tr>";
    }).join("");
  }

  function renderArchitectPayoffSvg(el, d) {
    if (!el) return;
    if (!d || !d.expCurve || d.expCurve.length < 2) {
      el.innerHTML = '<div class="tp-empty-inline">Awaiting option chain premiums for payoff.</div>';
      return;
    }
    var w = 460, h = 220, padL = 38, padR = 14, padT = 14, padB = 22;
    var exp = d.expCurve, tod = d.todCurve;
    var allPnls = exp.map(function (p) { return p.pnl; }).concat(tod.map(function (p) { return p.pnl; }), [0]);
    var minP = Math.min.apply(null, allPnls), maxP = Math.max.apply(null, allPnls);
    var spanP = (maxP - minP) || 1;
    var x0 = exp[0].price, xN = exp[exp.length - 1].price, spanX = (xN - x0) || 1;
    function px(price) { return padL + ((price - x0) / spanX) * (w - padL - padR); }
    function py(pnl) { return padT + (1 - (pnl - minP) / spanP) * (h - padT - padB); }
    var yZero = py(0);

    // Subtle OI bars in background
    var maxOi = 1;
    (d.rows || []).forEach(function (r) {
      maxOi = Math.max(maxOi, num(r.ce && r.ce.oi) || 0, num(r.pe && r.pe.oi) || 0);
    });
    var oiBars = (d.rows || []).filter(function (r) {
      var s = num(r.strike);
      return s !== null && s >= x0 && s <= xN;
    }).map(function (r) {
      var x = px(num(r.strike));
      var ceH = ((num(r.ce && r.ce.oi) || 0) / maxOi) * ((h - padT - padB) * 0.42);
      var peH = ((num(r.pe && r.pe.oi) || 0) / maxOi) * ((h - padT - padB) * 0.42);
      return '<rect x="' + (x - 3).toFixed(1) + '" y="' + (h - padB - ceH).toFixed(1) + '" width="2.5" height="' + ceH.toFixed(1) + '" fill="rgba(16,185,129,.20)"/>' +
        '<rect x="' + (x + 0.5).toFixed(1) + '" y="' + (h - padB - peH).toFixed(1) + '" width="2.5" height="' + peH.toFixed(1) + '" fill="rgba(239,68,68,.20)"/>';
    }).join("");

    var expPts = exp.map(function (p) { return px(p.price).toFixed(1) + "," + py(p.pnl).toFixed(1); }).join(" ");
    var todPts = tod.map(function (p) { return px(p.price).toFixed(1) + "," + py(p.pnl).toFixed(1); }).join(" ");
    var spotX = px(d.spot), tgtX = px(d.target);

    el.innerHTML = '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none">' +
      oiBars +
      '<line x1="' + padL + '" y1="' + yZero.toFixed(1) + '" x2="' + (w - padR) + '" y2="' + yZero.toFixed(1) + '" stroke="rgba(148,163,184,.45)" stroke-width="1" stroke-dasharray="3 3"/>' +
      '<line x1="' + spotX.toFixed(1) + '" y1="' + padT + '" x2="' + spotX.toFixed(1) + '" y2="' + (h - padB) + '" stroke="rgba(148,163,184,.65)" stroke-width="1" stroke-dasharray="2 3"/>' +
      '<line x1="' + tgtX.toFixed(1) + '" y1="' + padT + '" x2="' + tgtX.toFixed(1) + '" y2="' + (h - padB) + '" stroke="rgba(168,85,247,.75)" stroke-width="1.2" stroke-dasharray="3 2"/>' +
      '<polyline points="' + expPts + '" fill="none" stroke="#F59E0B" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<polyline points="' + todPts + '" fill="none" stroke="#38BDF8" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<text x="4" y="' + (padT + 8) + '" fill="#64748B" font-size="8">' + compactSigned(maxP) + "</text>" +
      '<text x="4" y="' + (yZero + 3).toFixed(1) + '" fill="#94A3B8" font-size="8">0</text>' +
      '<text x="4" y="' + (h - padB) + '" fill="#64748B" font-size="8">' + compactSigned(minP) + "</text>" +
      '<text x="' + padL + '" y="' + (h - 6) + '" fill="#64748B" font-size="8">' + fmtNum(x0, 0) + "</text>" +
      '<text x="' + spotX.toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" fill="#CBD5E1" font-size="8">Spot ' + fmtNum(d.spot, 0) + "</text>" +
      '<text x="' + (w - padR) + '" y="' + (h - 6) + '" text-anchor="end" fill="#64748B" font-size="8">' + fmtNum(xN, 0) + "</text>" +
      "</svg>";
  }

  function renderFourMistakes(legs, st) {
    var grid = $("#stratMistakesGrid");
    if (!grid) return;
    var checks = [];
    // 1. Undefined / Naked Risk
    if (st.unlimLoss) {
      checks.push({ status: "risk", tag: "Risk", title: "1. Undefined / Naked Risk", msg: "Short option leg lacks an outer wing hedge. Add a protective OTM buy leg (e.g. Iron Condor) to cap tail loss." });
    } else {
      checks.push({ status: "pass", tag: "Defined", title: "1. Undefined / Naked Risk", msg: "All short exposures are hedged with protective wings — max loss is strictly capped." });
    }
    // 2. IV & Vega Mismatch
    if (st.atmIv >= 16 && st.netVega > 0) {
      checks.push({ status: "warn", tag: "Caution", title: "2. IV & Vega Mismatch", msg: "Net Long Vega (+₹" + fmtNum(st.netVega, 0) + ") while ATM IV is elevated (" + st.atmIv.toFixed(1) + "%). Post-event IV crush can hurt." });
    } else if (st.atmIv <= 12 && st.netVega < 0) {
      checks.push({ status: "warn", tag: "Caution", title: "2. IV & Vega Mismatch", msg: "Net Short Vega while ATM IV is compressed (" + st.atmIv.toFixed(1) + "%). Any IV spike will expand MTM loss." });
    } else {
      checks.push({ status: "pass", tag: "Aligned", title: "2. IV & Vega Mismatch", msg: "Vega exposure aligns with current ATM IV (" + st.atmIv.toFixed(1) + "%)." });
    }
    // 3. Theta Decay vs DTE
    if (st.dte <= 3 && st.netTheta < 0) {
      checks.push({ status: "risk", tag: "Bleed", title: "3. Theta Decay vs DTE", msg: "Only " + st.dte + " DTE left with negative Theta (−₹" + fmtNum(Math.abs(st.netTheta), 0) + "/day). Time decay works rapidly against you." });
    } else if (!st.unlimLoss && st.maxP > 0 && Math.abs(st.minP) > st.maxP * 3) {
      checks.push({ status: "warn", tag: "Skewed", title: "3. Theta Decay vs DTE", msg: "Max loss exceeds 3× max profit. Tighten wing width or target higher credit." });
    } else {
      checks.push({ status: "pass", tag: "Healthy", title: "3. Theta Decay vs DTE", msg: "Theta (" + (st.netTheta >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(st.netTheta), 0) + "/d) and " + st.dte + " DTE profile are balanced." });
    }
    // 4. Liquidity, Spread & Balance
    var illiquid = legs.filter(function (l) { return l.cmp <= 0 || (l.oi || 0) < 100 || (l.bid && l.ask && l.cmp > 0 && ((l.ask - l.bid) / l.cmp) > 0.08); });
    if (illiquid.length) {
      checks.push({ status: "warn", tag: "Check", title: "4. Liquidity & Leg Balance", msg: illiquid.length + " leg(s) show low OI, zero LTP, or wide bid-ask spread (>8%). Use limit orders." });
    } else {
      checks.push({ status: "pass", tag: "Liquid", title: "4. Liquidity & Leg Balance", msg: "All " + legs.length + " leg(s) have active OI and tight live quotes." });
    }

    var warnCount = checks.filter(function (c) { return c.status !== "pass"; }).length;
    setText("stMistakesSummary", warnCount === 0 ? "All 4 guardrails passed" : warnCount + " guardrail warning(s) detected");
    grid.innerHTML = checks.map(function (c) {
      return '<div class="tp-mistake-card ' + c.status + '">' +
        '<div class="tp-mistake-top"><strong>' + esc(c.title) + '</strong><span class="tp-mistake-tag ' + c.status + '">' + esc(c.tag) + "</span></div>" +
        "<span>" + esc(c.msg) + "</span></div>";
    }).join("");
  }

  function renderStrategies(data) {
    if (!data || !data.ok) return;
    S.strategies = data;
    var cards = data.strategies || [];
    var wrap = $("#strategyCards");
    var view = S.builder.view || "all";
    var allTemplates = Object.keys(STRAT_META).map(function (k) {
      var serverCard = cards.filter(function (c) { return c.key === k; })[0];
      return Object.assign({ key: k, available: true }, STRAT_META[k], serverCard || {});
    });
    var visible = view === "all"
      ? allTemplates.slice(0, 4)
      : allTemplates.filter(function (t) { return t.view === view; });

    if (wrap) {
      wrap.innerHTML = visible.map(function (c) {
        var isActive = S.builder.strategy === c.key;
        var profit = c.max_profit !== undefined ? "Max P " + lbl(c.max_profit, c.max_profit_label) : c.view.toUpperCase();
        var loss = c.max_loss !== undefined ? "Max L " + lbl(c.max_loss, c.max_loss_label) : "Click to build";
        return '<div class="tp-strategy-card ' + (isActive ? "active" : "") + '" data-strategy="' + esc(c.key) + '">' +
          '<span class="tp-strat-icon">' + (c.icon || "◎") + "</span>" +
          "<div><strong>" + esc(c.label) + "</strong><span>" + esc(profit) + "</span></div>" +
          "<em" + (loss ? ' title="' + esc(loss) + '"' : "") + ">" + esc(loss) + "</em></div>";
      }).join("");
      $$("#strategyCards .tp-strategy-card").forEach(function (el) {
        el.style.cursor = "pointer";
        el.onclick = function () {
          var key = el.getAttribute("data-strategy");
          S.builder.strategy = key;
          var sel = $("#payoffStrategy");
          if (sel) sel.value = key;
          S.builder.legs = buildTemplateLegs(key);
          recalcBuilder();
          loadPayoff(key, true);
          renderStrategies(data);
        };
      });
    }
    setText("strategyCardsStamp", timeOnly(data.as_of));
    var recEl = document.getElementById("tpStratRecBox");
    if (recEl) {
      var pro = (S.chain && S.chain.pro) || {};
      var atmIv = Number(pro.atm_iv || 0);
      var pcr = Number(pro.pcr_oi || 1.0);
      var vixIdx = (S.market && S.market.indices || []).filter(function (i) { return /VIX/i.test(i.symbol || i.label || ""); })[0];
      var vixVal = vixIdx && vixIdx.ltp != null ? Number(vixIdx.ltp) : null;
      var volLevel = (atmIv >= 16 || (vixVal !== null && vixVal >= 15)) ? "HIGH VOLATILITY" : ((atmIv > 0 && atmIv <= 12.5) || (vixVal !== null && vixVal <= 12.5)) ? "LOW VOLATILITY / COMPRESSION" : "MODERATE VOLATILITY";
      var volStrat = volLevel === "HIGH VOLATILITY"
        ? (pcr >= 1.1 ? "Bull Put / Iron Condor (sell elevated IV)" : "Iron Condor / Short Strangle (defined risk)")
        : (volLevel.indexOf("LOW") === 0 ? "Long Straddle / Debit Spread (cheap gamma breakout)" : (pcr >= 1.05 ? "Bull Call Spread" : (pcr <= 0.85 ? "Bear Put Spread" : "Iron Condor")));
      var oneLegStrat = volLevel === "HIGH VOLATILITY"
        ? "One-Leg-Out Straddle/Strangle: Enter ATM Straddle or Strangle, exit the losing/expanding leg at SL (25%) and trail the winning decaying leg."
        : "One-Leg-Out Breakout: Buy ATM Straddle on compression; square off the losing leg once spot moves >0.5× straddle and trail the winning leg.";
      recEl.innerHTML = '<div><strong style="color:#60a5fa;">⚡ Market Structure (' + esc(volLevel) + (atmIv ? " · ATM IV " + atmIv.toFixed(1) + "%" : "") + (vixVal !== null ? " · VIX " + vixVal.toFixed(2) : "") + " · PCR " + pcr.toFixed(2) + "):</strong> " + esc(volStrat) + "</div>" +
        '<div style="margin-top:3px;color:var(--tp-muted);"><strong style="color:#f59e0b;">🔀 One-Leg-Out Setup:</strong> ' + esc(oneLegStrat) + "</div>";
    }
    if (S.chain && S.chain.ok) syncBuilderWithChain(S.chain);
  }

  function loadPayoff(strategy, highlight) {
    if (!S.chain || !S.chain.ok) return;
    var apiStrat = ["long_straddle", "short_strangle", "bull_call_spread", "bear_put_spread", "iron_condor"].indexOf(strategy) !== -1
      ? strategy
      : "long_straddle";
    return guard("payoff", api("/api/pro/strategy?ticker=" + encodeURIComponent(S.ticker) + "&strategy=" + encodeURIComponent(apiStrat))).then(function (res) {
      if (!res || !res.ok) {
        renderPayoffSvg($("#miniPayoff"), null);
        return;
      }
      S.payoff = res;
      renderPayoffSvg($("#miniPayoff"), res.curve, res.spot);
      setText("builderMaxProfit", lbl(res.max_profit, res.max_profit_label));
      setText("builderMaxLoss", lbl(res.max_loss, res.max_loss_label));
      setText("builderBreakeven", res.breakevens && res.breakevens.length ? res.breakevens.map(function (b) { return fmtNum(b, 0); }).join(" / ") : "N/A");
      if (highlight) toast("Payoff recalculated for " + strategy.replace(/_/g, " ") + ". Illustration only.", "info");
    });
  }

  /* ------------------------------------------------------------------ */
  /* Charting                                                            */
  /* ------------------------------------------------------------------ */
  // Lightweight Charts renders timestamps in UTC.  The dashboard is IST, so
  // formatters shift the display by +05:30 without changing the underlying
  // epoch data used by the API.
  var IST_OFFSET_SECONDS = 5 * 3600 + 30 * 60;
  var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function istDate(ts) {
    if (typeof ts !== "number" || !isFinite(ts)) return null;
    return new Date((ts + IST_OFFSET_SECONDS) * 1000);
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function chartTimeLabel(ts, withDate) {
    var d = istDate(ts);
    if (!d) return "";
    var hour = pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
    if (!withDate) return hour;
    return d.getUTCDate() + " " + MONTHS_SHORT[d.getUTCMonth()] + " " + hour + " IST";
  }

  function chartTickLabel(time, tickMarkType) {
    var d = istDate(time);
    if (!d) return "";
    // 0=Year, 1=Month, 2=DayOfMonth, 3=Time, 4=TimeWithSeconds
    if (tickMarkType === 0) return String(d.getUTCFullYear());
    if (tickMarkType === 1) return MONTHS_SHORT[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2);
    if (tickMarkType === 2) return d.getUTCDate() + " " + MONTHS_SHORT[d.getUTCMonth()];
    return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes());
  }

  function chartTheme() {
    var light = (S.settings.theme || "").indexOf("light") !== -1 || S.settings.theme === "cloudflare" || S.settings.theme === "hostycare";
    return {
      layout: { background: { type: "solid", color: "transparent" }, textColor: light ? "#42526A" : "#8EA2BE", fontSize: 9, fontFamily: "JetBrains Mono, monospace" },
      grid: { vertLines: { color: light ? "rgba(15,23,42,.05)" : "rgba(148,163,184,.06)" }, horzLines: { color: light ? "rgba(15,23,42,.05)" : "rgba(148,163,184,.06)" } },
      rightPriceScale: { borderColor: light ? "rgba(15,23,42,.12)" : "rgba(148,163,184,.14)", scaleMargins: { top: 0.12, bottom: 0.1 } },
      timeScale: {
        borderColor: light ? "rgba(15,23,42,.12)" : "rgba(148,163,184,.14)",
        timeVisible: true, secondsVisible: false,
        tickMarkFormatter: chartTickLabel,
      },
      localization: {
        locale: "en-IN",
        timeFormatter: function (time) { return chartTimeLabel(time, true); },
      },
      crosshair: { mode: 0, vertLine: { color: "rgba(148,163,184,.35)", width: 1, style: 2 }, horzLine: { color: "rgba(148,163,184,.35)", width: 1, style: 2 } },
      handleScroll: true,
      handleScale: true
    };
  }

  function ensureCharts() {
    if (!window.LightweightCharts) {
      $("#chartMain").innerHTML = '<div class="tp-empty-inline">Chart library failed to load. Price data remains available in the option chain and quotes.</div>';
      return false;
    }
    if (S.chartReady) return true;
    try {
      var opt = chartTheme();
      var main = LightweightCharts.createChart($("#chartMain"), Object.assign({}, opt));
      var candles = main.addCandlestickSeries({
        upColor: "#10B981", downColor: "#EF4444", borderVisible: false,
        wickUpColor: "#10B981", wickDownColor: "#EF4444",
        priceFormat: { type: "price", precision: 2, minMove: 0.05 }
      });
      var ema20 = main.addLineSeries({ color: "#38BDF8", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      var ema50 = main.addLineSeries({ color: "#F59E0B", lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      var vwap = main.addLineSeries({ color: "#A78BFA", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
      var bbUp = main.addLineSeries({ color: "rgba(139,92,246,.55)", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });
      var bbLow = main.addLineSeries({ color: "rgba(139,92,246,.55)", lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false });

      var vol = LightweightCharts.createChart($("#chartVolume"), Object.assign({}, opt, { rightPriceScale: { visible: true, borderColor: opt.rightPriceScale.borderColor, scaleMargins: { top: 0.25, bottom: 0 } } }));
      var volSeries = vol.addHistogramSeries({ priceFormat: { type: "volume" } });

      var rsi = LightweightCharts.createChart($("#chartRsi"), Object.assign({}, opt, { rightPriceScale: { visible: true, borderColor: opt.rightPriceScale.borderColor, scaleMargins: { top: 0.15, bottom: 0.15 } } }));
      var rsiSeries = rsi.addLineSeries({ color: "#F59E0B", lineWidth: 1.4, priceLineVisible: false, lastValueVisible: true });
      rsiSeries.createPriceLine({ price: 70, color: "rgba(239,68,68,.35)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
      rsiSeries.createPriceLine({ price: 30, color: "rgba(16,185,129,.35)", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });

      var macd = LightweightCharts.createChart($("#chartMacd"), Object.assign({}, opt, { rightPriceScale: { visible: true, borderColor: opt.rightPriceScale.borderColor, scaleMargins: { top: 0.2, bottom: 0.1 } } }));
      var hist = macd.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
      var macdLine = macd.addLineSeries({ color: "#38BDF8", lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false });
      var sigLine = macd.addLineSeries({ color: "#F59E0B", lineWidth: 1.2, priceLineVisible: false, lastValueVisible: false });

      S.charts = { main: main, candles: candles, ema20: ema20, ema50: ema50, vwap: vwap, bbUp: bbUp, bbLow: bbLow, vol: vol, volSeries: volSeries, rsi: rsi, rsiSeries: rsiSeries, macd: macd, hist: hist, macdLine: macdLine, sigLine: sigLine };

      var resize = function () {
        var width = $("#chartMain").clientWidth || 600;
        [["main", main], ["vol", vol], ["rsi", rsi], ["macd", macd]].forEach(function (pair) {
          var el = pair[1]; if (el && width > 0) el.applyOptions({ width: width });
        });
      };
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(resize).observe($("#chartMain"));
      } else {
        window.addEventListener("resize", resize);
      }
      S.chartReady = true;
      return true;
    } catch (err) {
      $("#chartMain").innerHTML = '<div class="tp-empty-inline">Chart initialisation failed: ' + esc(String(err)) + "</div>";
      return false;
    }
  }

  function restyleCharts() {
    if (!S.chartReady) return;
    var opt = chartTheme();
    ["main", "vol", "rsi", "macd"].forEach(function (k) {
      var c = S.charts[k];
      if (c) c.applyOptions(opt);
    });
  }

  function lineData(candles, arr) {
    if (!arr) return [];
    var out = [];
    for (var i = 0; i < candles.length; i++) {
      var v = num(arr[i]);
      if (v !== null) out.push({ time: candles[i].time, value: v });
    }
    return out;
  }

  function renderChart(data) {
    if (!data || !data.ok || !ensureCharts()) return;
    var candles = data.candles || [];
    if (!candles.length) return;
    var c = S.charts;
    c.candles.setData(candles.map(function (x) { return { time: x.time, open: x.open, high: x.high, low: x.low, close: x.close }; }).filter(function (x) {
      return x.open !== null && x.high !== null && x.low !== null && x.close !== null;
    }));
    var ind = data.indicators || {};
    c.ema20.setData(lineData(candles, ind.ema20));
    c.ema50.setData(lineData(candles, ind.ema50));
    c.vwap.setData(lineData(candles, ind.vwap));
    c.bbUp.setData(lineData(candles, (ind.bollinger || {}).upper));
    c.bbLow.setData(lineData(candles, (ind.bollinger || {}).lower));
    c.volSeries.setData(candles.map(function (x) {
      return { time: x.time, value: num(x.volume) || 0, color: x.close >= x.open ? "rgba(16,185,129,.5)" : "rgba(239,68,68,.45)" };
    }));
    c.rsiSeries.setData(lineData(candles, ind.rsi14));
    c.hist.setData(lineData(candles, (ind.macd || {}).histogram).map(function (p) {
      return { time: p.time, value: p.value, color: p.value >= 0 ? "rgba(16,185,129,.55)" : "rgba(239,68,68,.5)" };
    }));
    c.macdLine.setData(lineData(candles, (ind.macd || {}).macd));
    c.sigLine.setData(lineData(candles, (ind.macd || {}).signal));

    var last = candles[candles.length - 1];
    var candleStamp = chartTimeLabel(last.time, true);
    var quotePrefix = data.is_previous_session ? "Close " : "LTP ";
    setText("chartQuote", quotePrefix + fmtPrice(last.close) + " · " + candleStamp + (data.is_previous_session ? " (prev session)" : ""));
    var intervalLabel = { "1minute": "1 min", "3minute": "3 min", "5minute": "5 min", "15minute": "15 min", "30minute": "30 min", "60minute": "1 hour", "day": "1 day" }[data.interval] || data.interval;
    var sessionNote = (data.is_previous_session && data.session) ? " · " + data.session : "";
    setText("chartSubtitle", intervalLabel + sessionNote + " · " + (data.source || "Kite historical"));
    c.main.timeScale().fitContent();
    c.vol.timeScale().fitContent();
    c.rsi.timeScale().fitContent();
    c.macd.timeScale().fitContent();
    c.main.applyOptions({ timeScale: Object.assign({}, chartTheme().timeScale, { timeVisible: data.interval !== "day" }) });
  }

  function loadChart(force) {
    if (!S.chartReady && !ensureCharts()) return;
    var url = "/api/pro/chart?ticker=" + encodeURIComponent(S.ticker) + "&interval=" + encodeURIComponent(S.interval) + "&days=" + encodeURIComponent(S.days) + (force ? "&force=1" : "");
    return guard("chart", api(url, { timeout: 30000 })).then(function (res) {
      if (!res) return;
      if (res.ok) renderChart(res);
      else {
        setText("chartSubtitle", (res.interval || S.interval) + " · " + (res.error || "Chart data unavailable"));
        if (!S.chartReady) setHTML("chartMain", '<div class="tp-empty-inline">' + esc(res.error || "Chart data unavailable") + "</div>");
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Alerts                                                              */
  /* ------------------------------------------------------------------ */
  function renderAlerts(data) {
    if (!data || !data.ok) return;
    S.alertsData = data;
    S.alerts = data.alerts || [];
    var list = $("#alertList");
    var filtered = S.alerts.filter(function (a) {
      if (S.alertFilter === "all") return true;
      if (S.alertFilter === "live") return !!a.is_live;
      return String(a.category || "").toLowerCase() === String(S.alertFilter || "").toLowerCase();
    });
    if (list) {
      list.innerHTML = filtered.length ? filtered.map(function (a) {
        var isHigh = a.status === "high" || a.tone === "negative";
        var icon = a.is_live ? (isHigh ? "🚨" : "⚡") : (isHigh ? "🔴" : "🟡");
        var titleHtml = a.link
          ? '<a href="' + esc(a.link) + '" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;border-bottom:1px dotted rgba(148,163,184,0.4);">' + esc(a.message || a.title || "") + " ↗</a>"
          : esc(a.message || a.title || "");
        var headLabel = a.is_live
          ? esc(a.symbol || "LIVE") + " · " + esc(a.category || a.metric || "ALERT")
          : esc(a.category || a.symbol || "MACRO") + " · " + esc(a.metric || "MARKET CUE");
        return '<div class="tp-alert-row ' + (isHigh ? "negative" : "") + '">' +
          '<span class="tp-alert-icon" style="font-size:11px;">' + icon + "</span>" +
          '<div class="tp-alert-copy"><strong>' + headLabel + "</strong>" +
          '<span style="display:block;line-height:1.35;">' + titleHtml + "</span></div>" +
          '<span class="tp-alert-time" style="white-space:nowrap;">' + esc(a.time || "") + "</span></div>";
      }).join("") : '<div class="tp-empty-inline">No alerts triggered in this category yet.</div>';
    }
    var tgBadge = $("#tgAlertBadge");
    if (tgBadge && data.telegram) {
      var tgOn = !!(data.telegram.enabled && data.telegram.configured);
      tgBadge.textContent = tgOn ? "TG ON" : (data.telegram.configured ? "TG PAUSED" : "TG OFF");
      tgBadge.style.color = tgOn ? "#34D399" : "";
    }
    setText("alertAsOf", data.as_of ? (data.live_count ? data.live_count + " live · " : "") + timeOnly(data.as_of) : "—");
    var badge = $("#tpBellBadge");
    if (badge) {
      badge.textContent = String(S.alerts.length);
      badge.classList.toggle("hidden", S.alerts.length === 0);
    }
  }

  var _tpLastAckRegimeKey = "";
  function tpPlayAlarmBeep() {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      var ctx = new AudioCtx();
      [0, 0.22, 0.44].forEach(function (offset) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(880, ctx.currentTime + offset);
        gain.gain.setValueAtTime(0.08, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.17);
      });
    } catch (e) {}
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

  function tpTriggerRegimeAlarm(regime, ticker) {
    if (!isIstAlertWindowOpen()) return;
    if (!regime || (!regime.is_high_volatility && !regime.is_range_bound)) return;
    var key = ticker + "|" + !!regime.is_high_volatility + "|" + !!regime.is_range_bound + "|" + !!regime.is_expiry_day;
    if (_tpLastAckRegimeKey === key) return;
    var modal = $("#tpRegimeAlarmPopup");
    if (!modal) return;
    modal.dataset.alarmKey = key;
    setText("tpAlarmSub", (ticker || "NIFTY") + " · Immediate Risk Warning");
    var badges = [];
    if (regime.is_high_volatility) badges.push('<span class="tp-alarm-badge">🌪️ HIGH VOLATILITY</span>');
    if (regime.is_range_bound) badges.push('<span class="tp-alarm-badge chop">↔️ RANGE-BOUND / CHOPPY</span>');
    if (regime.is_expiry_day) badges.push('<span class="tp-alarm-badge exp">⚡ EXPIRY DAY</span>');
    var bEl = $("#tpAlarmBadges");
    if (bEl) bEl.innerHTML = badges.join("");
    var mEl = $("#tpAlarmMessages");
    if (mEl) mEl.innerHTML = (regime.warnings || []).map(function (w) { return "<div>• " + esc(w) + "</div>"; }).join("");
    setText("tpAlarmMetrics", "Day Range: " + (regime.day_range_pct || 0) + "% · Trend Efficiency: " + Math.round((regime.efficiency_ratio || 0) * 100) + "%");
    modal.classList.remove("hidden");
    tpPlayAlarmBeep();
  }

  function tpDismissRegimeAlarm() {
    var modal = $("#tpRegimeAlarmPopup");
    if (!modal) return;
    _tpLastAckRegimeKey = modal.dataset.alarmKey || _tpLastAckRegimeKey;
    modal.classList.add("hidden");
  }

  function loadAlerts(force) {
    return guard("alerts", api("/api/pro/alerts?ticker=" + encodeURIComponent(S.ticker) + (force ? "&force=1" : ""))).then(function (res) {
      if (res && res.ok) renderAlerts(res);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Reports                                                             */
  /* ------------------------------------------------------------------ */
  function renderReports(data) {
    var list = $("#reportList");
    if (!list) return;
    var reports = (data && data.reports) || [];
    if (!reports.length) {
      list.innerHTML = '<div class="tp-empty-inline">No generated reports. Run an analysis from the Live Desk.</div>';
      return;
    }
    list.innerHTML = reports.map(function (r) {
      return '<a class="tp-report-row" href="/api/reports/' + encodeURIComponent(r.filename) + '" target="_blank" rel="noopener">' +
        "<span>" + esc(r.ticker) + "</span><small>" + esc(r.modified) + " · " + Math.round((r.size || 0) / 1024) + " KB</small></a>";
    }).join("");
  }

  function loadReports() {
    return guard("reports", api("/api/reports")).then(function (res) {
      renderReports(res && res.ok ? res : { reports: [] });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Search                                                              */
  /* ------------------------------------------------------------------ */
  var searchTimer = null;
  function bindSearch() {
    var input = $("#tpSearchInput");
    var results = $("#tpSearchResults");
    if (!input || !results) return;

    function close() { results.classList.add("hidden"); results.innerHTML = ""; }

    function search() {
      var q = input.value.trim();
      if (q.length < 2) { close(); return; }
      api("/api/contracts/search?q=" + encodeURIComponent(q)).then(function (res) {
        if (!res || !res.ok || !(res.contracts || []).length) {
          var msg = (res && res.error) ? res.error : "No matching instruments";
          results.innerHTML = '<div class="tp-search-result"><span>' + esc(msg) + "</span></div>";
          results.classList.remove("hidden");
          return;
        }
        results.innerHTML = res.contracts.slice(0, 10).map(function (c, i) {
          var meta = [c.exchange || "", c.instrument_type || "", c.expiry || ""].filter(Boolean).join(" · ");
          return '<button class="tp-search-result" data-index="' + i +
            '" data-symbol="' + esc(c.tradingsymbol || "") +
            '" data-name="' + esc(c.name || "") +
            '" data-exchange="' + esc(c.exchange || "") +
            '" data-type="' + esc(c.instrument_type || "") +
            '" data-strike="' + esc(c.strike || "") +
            '" data-expiry="' + esc(c.expiry || "") + '">' +
            "<span>" + esc(c.tradingsymbol || "") + "</span><small>" + esc(meta) + "</small></button>";
        }).join("");
        results.classList.remove("hidden");
        $$(".tp-search-result", results).forEach(function (btn) {
          btn.onclick = function () {
            var sym = (btn.getAttribute("data-symbol") || "").trim().toUpperCase();
            var name = (btn.getAttribute("data-name") || "").trim().toUpperCase();
            var exch = (btn.getAttribute("data-exchange") || "").trim().toUpperCase();
            var itype = (btn.getAttribute("data-type") || "").trim().toUpperCase();
            var strike = num(btn.getAttribute("data-strike"));
            var expiry = (btn.getAttribute("data-expiry") || "").trim();
            var isDeriv = (itype === "CE" || itype === "PE" || itype === "FUT");
            var underlying = isDeriv ? (name || sym) : sym;
            if (underlying === "NIFTY 50") underlying = "NIFTY";
            else if (underlying === "NIFTY BANK") underlying = "BANKNIFTY";
            else if (underlying === "NIFTY FIN SERVICE") underlying = "FINNIFTY";
            else if (underlying === "NIFTY MID SELECT") underlying = "MIDCPNIFTY";

            close();
            input.value = "";
            if (!underlying) return;

            if ((itype === "CE" || itype === "PE") && strike !== null && strike > 0) {
              setTicker(underlying, {
                expiry: expiry,
                focusStrike: strike,
                focusOption: { tradingsymbol: sym, strike: strike, instrument_type: itype, expiry: expiry, exchange: exch },
                scrollToGreeks: true
              });
              toast("Loaded " + sym + " in Greeks Analytics (±5 strikes).", "success");
            } else {
              setTicker(underlying, { expiry: expiry, scrollToGreeks: true });
              toast("Loaded " + underlying + " analytics (±5 strikes).", "success");
            }
          };
        });
      });
    }

    input.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(search, 260);
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { close(); input.blur(); }
    });
    document.addEventListener("click", function (e) {
      if (!$("#tpSearchWrap").contains(e.target)) close();
    });
    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Navigation / drawers / controls                                     */
  /* ------------------------------------------------------------------ */
  function openDrawer(id) {
    var d = document.getElementById(id);
    if (!d) return;
    $("#tpOverlay").classList.remove("hidden");
    d.classList.add("open");
    d.setAttribute("aria-hidden", "false");
  }

  function closeDrawers() {
    $$(".tp-drawer").forEach(function (d) { d.classList.remove("open"); d.setAttribute("aria-hidden", "true"); });
    $$(".tp-modal").forEach(function (m) { m.classList.add("hidden"); });
    $("#tpOverlay").classList.add("hidden");
  }

  function scrollToSection(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("tp-flash");
    setTimeout(function () { el.classList.remove("tp-flash"); }, 1100);
    $$(".tp-nav-item").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-target") === id); });
  }

  function bindUi() {
    $("#tpOverlay").addEventListener("click", closeDrawers);
    $$("[data-close-drawer]").forEach(function (b) { b.onclick = closeDrawers; });
    $$("[data-close-modal]").forEach(function (b) { b.onclick = closeDrawers; });

    $$(".tp-nav-item").forEach(function (b) {
      b.addEventListener("click", function () {
        var target = b.getAttribute("data-target");
        if (target === "top") window.scrollTo({ top: 0, behavior: "smooth" });
        else scrollToSection(target);
        if (window.innerWidth < 820) {
          /* keep the rail visible; nothing to close on mobile */
        }
      });
    });

    $("#tpCollapseBtn").addEventListener("click", function () {
      document.body.classList.toggle("tp-sidebar-collapsed");
      try { localStorage.setItem("tradeal_pro_collapsed", document.body.classList.contains("tp-sidebar-collapsed") ? "1" : "0"); } catch (e) {}
      setTimeout(function () { if (S.chartReady) restyleCharts(); }, 220);
    });
    try {
      if (localStorage.getItem("tradeal_pro_collapsed") === "1") document.body.classList.add("tp-sidebar-collapsed");
    } catch (e) {}

    $("#tpSettingsBtn").addEventListener("click", function () { applySettingsToControls(); openDrawer("tpSettingsDrawer"); });
    $("#tpProfileBtn").addEventListener("click", function () { openDrawer("tpProfileDrawer"); });
    $("#tpBellBtn").addEventListener("click", function () { scrollToSection("alerts-center"); });
    $("#tpClassicLink").addEventListener("click", function () { window.location.href = "/classic"; });
    $("#tpUpgradeBtn").addEventListener("click", function () { toast("This terminal is the Pro analytics view. Account upgrade is managed by your broker.", "info"); });

    $("#tpThemeToggle").addEventListener("click", function () {
      var order = ["tradeal-dark", "tradeal-light", "cloudflare", "hostycare"];
      var idx = order.indexOf(S.settings.theme);
      S.settings.theme = order[(idx + 1) % order.length];
      applyAppearance();
      saveSettings({ theme: S.settings.theme });
    });
    $("#themeControl").addEventListener("change", function (e) {
      S.settings.theme = e.target.value;
      applyAppearance();
    });
    $$("#densityControl button").forEach(function (b) {
      b.addEventListener("click", function () {
        S.settings.density = b.getAttribute("data-density");
        applyAppearance();
      });
    });

    $("#tpRefreshAll").addEventListener("click", function () { refreshAll(true); });
    $("#chainRefresh").addEventListener("click", function () { loadChain(true, { center: false }); });
    $("#chainAtmBtn").addEventListener("click", centerAtm);
    $("#chainGreeksBtn").addEventListener("click", function () {
      var btn = $("#chainGreeksBtn");
      var on = btn.classList.toggle("active");
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      ["delta", "gamma", "theta", "vega"].forEach(function (k) {
        var idx = S.columns.indexOf(k);
        if (on && idx === -1) S.columns.push(k);
        if (!on && idx !== -1) S.columns.splice(idx, 1);
      });
      rebuildColumnMenu();
      if (S.chain) renderChain(S.chain, { center: false });
    });

    $("#chainColumnsBtn").addEventListener("click", function (e) {
      e.stopPropagation();
      var menu = $("#chainColumnsMenu");
      menu.classList.toggle("hidden");
      $("#chainColumnsBtn").setAttribute("aria-expanded", menu.classList.contains("hidden") ? "false" : "true");
    });
    document.addEventListener("click", function (e) {
      var menu = $("#chainColumnsMenu");
      if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target) && e.target.id !== "chainColumnsBtn") {
        menu.classList.add("hidden");
      }
    });

    $("#chainStrikeSearch").addEventListener("input", function (e) {
      var q = e.target.value.trim();
      $$("#chainTbody tr[data-strike]").forEach(function (tr) {
        tr.style.display = !q || tr.getAttribute("data-strike").indexOf(q) !== -1 ? "" : "none";
      });
    });

    $$("[data-chain-side]").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("[data-chain-side]").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        S.chainSide = b.getAttribute("data-chain-side");
        if (S.chain) renderChain(S.chain, { center: false });
      });
    });

    $("#chainTicker").addEventListener("change", function (e) { setTicker(e.target.value); });
    $("#chainStrikes").addEventListener("change", function (e) {
      S.strikes = parseInt(e.target.value, 10) || 10;
      loadChain(true, { center: true });
    });
    $("#chainExpiry").addEventListener("change", function (e) {
      S.expiry = e.target.value;
      S.autoCenter = true;
      loadChain(true, { center: true });
    });
    $("#tpExchange").addEventListener("change", function () { /* exchange is derived from underlying */ });

    $$("#chartTimeframes .tp-tf").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#chartTimeframes .tp-tf").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        S.interval = b.getAttribute("data-interval");
        var daysMap = { "1minute": 1, "3minute": 1, "5minute": 2, "15minute": 5, "30minute": 7, "60minute": 15, "day": 90 };
        S.days = daysMap[S.interval] || 2;
        loadChart(true);
      });
    });
    $$(".tp-legend-toggle").forEach(function (b) {
      b.addEventListener("click", function () {
        var key = b.getAttribute("data-overlay");
        var on = b.classList.toggle("active");
        if (!S.chartReady) return;
        var map = { ema20: [S.charts.ema20], ema50: [S.charts.ema50], vwap: [S.charts.vwap], bollinger: [S.charts.bbUp, S.charts.bbLow] };
        (map[key] || []).forEach(function (s) { if (s) s.applyOptions({ visible: on }); });
      });
    });

    $("#builderOpenBtn").addEventListener("click", function () { scrollToSection("strategy-analytics"); });
    $("#payoffStrategy").addEventListener("change", function (e) {
      S.builder.strategy = e.target.value;
      S.builder.legs = buildTemplateLegs(e.target.value);
      recalcBuilder();
      loadPayoff(e.target.value, false);
    });
    $$("#stratViewPills .tp-pill-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        $$("#stratViewPills .tp-pill-btn").forEach(function (x) { x.classList.remove("active"); });
        btn.classList.add("active");
        S.builder.view = btn.getAttribute("data-view") || "all";
        if (S.strategies) renderStrategies(S.strategies);
      });
    });
    var legsBody = $("#stratLegsBody");
    if (legsBody) {
      legsBody.addEventListener("click", function (e) {
        var btn = e.target.closest("button[data-act]");
        var tr = e.target.closest("tr[data-leg]");
        if (!btn || !tr) return;
        var idx = parseInt(tr.getAttribute("data-leg"), 10);
        var leg = S.builder.legs[idx];
        if (!leg) return;
        var act = btn.getAttribute("data-act");
        var step = (S.chain && num(S.chain.strike_interval)) || 50;
        if (act === "bs") leg.side = leg.side === "BUY" ? "SELL" : "BUY";
        else if (act === "type") {
          var newType = leg.type === "CE" ? "PE" : "CE";
          var f = makeLeg(leg.side, leg.strike, newType, leg.lots);
          S.builder.legs[idx] = f;
        } else if (act === "k-minus" || act === "k-plus") {
          var nk = leg.strike + (act === "k-plus" ? step : -step);
          S.builder.legs[idx] = makeLeg(leg.side, nk, leg.type, leg.lots);
        } else if (act === "q-minus") leg.lots = Math.max(1, leg.lots - 1);
        else if (act === "q-plus") leg.lots = Math.min(100, leg.lots + 1);
        else if (act === "del") S.builder.legs.splice(idx, 1);
        S.builder.strategy = "custom";
        recalcBuilder();
      });
    }
    var addLegBtn = $("#stAddLegBtn");
    if (addLegBtn) addLegBtn.addEventListener("click", function () {
      var atm = (S.chain && num(S.chain.atm_strike)) || 0;
      S.builder.legs.push(makeLeg("BUY", atm, "CE", 1));
      S.builder.strategy = "custom";
      recalcBuilder();
    });
    var resetLegBtn = $("#stResetLegsBtn");
    if (resetLegBtn) resetLegBtn.addEventListener("click", function () {
      var key = $("#payoffStrategy") ? $("#payoffStrategy").value : "short_strangle";
      S.builder.strategy = key;
      S.builder.multiplier = 1;
      S.builder.dayOffset = 0;
      S.builder.ivShift = 0;
      S.builder.legs = buildTemplateLegs(key);
      var sl = $("#stDaySlider");
      if (sl) sl.value = "0";
      recalcBuilder();
    });
    var multMinus = $("#stMultMinus"), multPlus = $("#stMultPlus");
    if (multMinus) multMinus.addEventListener("click", function () { S.builder.multiplier = Math.max(1, (S.builder.multiplier || 1) - 1); recalcBuilder(); });
    if (multPlus) multPlus.addEventListener("click", function () { S.builder.multiplier = Math.min(50, (S.builder.multiplier || 1) + 1); recalcBuilder(); });
    var tMinus = $("#stTargetMinus"), tPlus = $("#stTargetPlus"), tInp = $("#stTargetInput");
    function setTgt(val) {
      S.builder.target = val;
      if (tInp) tInp.value = Math.round(val);
      recalcBuilder();
    }
    if (tMinus) tMinus.addEventListener("click", function () {
      var step = (S.chain && num(S.chain.strike_interval)) || 50;
      setTgt((num(S.builder.target) || (S.chain && num(S.chain.spot_price)) || 0) - step);
    });
    if (tPlus) tPlus.addEventListener("click", function () {
      var step = (S.chain && num(S.chain.strike_interval)) || 50;
      setTgt((num(S.builder.target) || (S.chain && num(S.chain.spot_price)) || 0) + step);
    });
    if (tInp) tInp.addEventListener("change", function () { var v = num(tInp.value); if (v !== null) { S.builder.target = v; recalcBuilder(); } });
    var daySl = $("#stDaySlider");
    if (daySl) daySl.addEventListener("input", function () { S.builder.dayOffset = parseInt(daySl.value, 10) || 0; recalcBuilder(); });
    var ivM = $("#stIvMinus"), ivP = $("#stIvPlus");
    if (ivM) ivM.addEventListener("click", function () { S.builder.ivShift = Math.max(-15, (S.builder.ivShift || 0) - 1); recalcBuilder(); });
    if (ivP) ivP.addEventListener("click", function () { S.builder.ivShift = Math.min(30, (S.builder.ivShift || 0) + 1); recalcBuilder(); });
    $("#portfolioAccount").addEventListener("change", function (e) {
      S.accountFilter = e.target.value;
      if (S.accounts) renderPortfolio(S.accounts, S.accountFilter);
    });

    $$("#alertTabs button").forEach(function (b) {
      b.addEventListener("click", function () {
        $$("#alertTabs button").forEach(function (x) { x.classList.remove("active"); });
        b.classList.add("active");
        S.alertFilter = b.getAttribute("data-alert-filter");
        if (S.alerts.length) renderAlerts(S.alertsData || { ok: true, alerts: S.alerts, as_of: null });
      });
    });
    var alarmDis = $("#tpAlarmDismissBtn"), alarmAck = $("#tpAlarmAckBtn");
    if (alarmDis) alarmDis.addEventListener("click", tpDismissRegimeAlarm);
    if (alarmAck) alarmAck.addEventListener("click", tpDismissRegimeAlarm);
    $("#alertsRefresh").addEventListener("click", function () { loadAlerts(true); });
    $("#alertsConfigBtn").addEventListener("click", function () {
      applySettingsToControls();
      api("/api/alerts/whatsapp").then(function (res) {
        if (res && res.ok && res.config) {
          var c = res.config;
          var en = $("#modalTgEnabled"), tok = $("#modalTgToken"), cid = $("#modalTgChatId"), st = $("#modalTgStatus");
          if (en) en.checked = !!c.enabled;
          if (tok) tok.value = c.api_key || "";
          if (cid) cid.value = c.phone || "";
          if (st) st.textContent = "Provider: " + (c.provider || "telegram") + " · Sent: " + (res.sent_count || 0) + (res.last_error ? " · Error: " + res.last_error : "");
          if ($("#modalWaEnabled")) $("#modalWaEnabled").checked = !!c.openwa_enabled;
          if ($("#modalWaPhone")) $("#modalWaPhone").value = c.openwa_phone || "916302033569";
          if ($("#modalWaUrl")) $("#modalWaUrl").value = c.openwa_url || "http://127.0.0.1:2785";
          if ($("#modalWaKey")) $("#modalWaKey").value = c.openwa_key || "";
        }
      });
      $("#tpAlertsModal").classList.remove("hidden");
      $("#tpOverlay").classList.remove("hidden");
    });
    var waGen = $("#modalWaGenKeyBtn");
    if (waGen) waGen.addEventListener("click", function () {
      var phone = ($("#modalWaPhone") && $("#modalWaPhone").value || "916302033569").trim();
      var url = ($("#modalWaUrl") && $("#modalWaUrl").value || "http://127.0.0.1:2785").trim();
      api("/api/alerts/openwa/generate-key", { method: "POST", body: { phone: phone, openwa_url: url } }).then(function (res) {
        if (res && res.ok) {
          if ($("#modalWaKey")) $("#modalWaKey").value = res.api_key;
          if ($("#modalWaPhone")) $("#modalWaPhone").value = res.phone;
          setText("modalWaStatus", "✅ Generated OpenWA key for " + res.chat_id + " (" + res.session_name + ")");
        } else {
          setText("modalWaStatus", "❌ " + ((res && res.error) || "Key generation failed"));
        }
      });
    });
    var waConn = $("#modalWaConnectBtn");
    if (waConn) waConn.addEventListener("click", function () {
      var payload = {
        phone: ($("#modalWaPhone") && $("#modalWaPhone").value || "916302033569").trim(),
        openwa_url: ($("#modalWaUrl") && $("#modalWaUrl").value || "http://127.0.0.1:2785").trim(),
        openwa_key: ($("#modalWaKey") && $("#modalWaKey").value || "").trim()
      };
      setText("modalWaStatus", "Connecting to OpenWA session…");
      api("/api/alerts/openwa/connect", { method: "POST", body: payload }).then(function (res) {
        var qrWrap = $("#modalWaQrWrap"), qrImg = $("#modalWaQrImg");
        if (res && res.ok) {
          setText("modalWaStatus", "✅ Session " + res.session_id + " status: " + res.status);
          if (res.qr && qrWrap && qrImg) {
            qrImg.src = res.qr;
            qrWrap.classList.remove("hidden");
          } else if (qrWrap) {
            qrWrap.classList.add("hidden");
          }
        } else {
          if (qrWrap) qrWrap.classList.add("hidden");
          var extra = (res && res.docker_cmd) ? (" | Run on VM: " + res.docker_cmd) : "";
          setText("modalWaStatus", "❌ " + ((res && res.error) || "Connect failed") + extra);
        }
      });
    });
    var waSave = $("#modalWaSaveBtn");
    if (waSave) waSave.addEventListener("click", function () {
      var payload = {
        openwa_enabled: !!($("#modalWaEnabled") && $("#modalWaEnabled").checked),
        openwa_phone: ($("#modalWaPhone") && $("#modalWaPhone").value || "916302033569").trim(),
        openwa_url: ($("#modalWaUrl") && $("#modalWaUrl").value || "http://127.0.0.1:2785").trim(),
        openwa_key: ($("#modalWaKey") && $("#modalWaKey").value || "").trim()
      };
      api("/api/alerts/whatsapp", { method: "POST", body: payload }).then(function (res) {
        setText("modalWaStatus", (res && res.ok) ? "✅ OpenWA settings saved!" : "❌ Save failed");
      });
    });
    var waTest = $("#modalWaTestBtn");
    if (waTest) waTest.addEventListener("click", function () {
      var payload = {
        phone: ($("#modalWaPhone") && $("#modalWaPhone").value || "916302033569").trim(),
        openwa_url: ($("#modalWaUrl") && $("#modalWaUrl").value || "http://127.0.0.1:2785").trim(),
        openwa_key: ($("#modalWaKey") && $("#modalWaKey").value || "").trim()
      };
      setText("modalWaStatus", "Sending test WhatsApp via OpenWA…");
      api("/api/alerts/openwa/test", { method: "POST", body: payload }).then(function (res) {
        setText("modalWaStatus", (res && res.ok) ? "✅ Test WhatsApp sent to " + (res.chat_id || "6302033569") + "!" : "❌ " + ((res && res.error) || "Test failed"));
      });
    });
    var tgDetect = $("#modalTgDetectBtn");
    if (tgDetect) tgDetect.addEventListener("click", function () {
      var tok = ($("#modalTgToken") && $("#modalTgToken").value || "").trim();
      setText("modalTgStatus", "Detecting Telegram Chat ID…");
      api("/api/alerts/telegram/detect", { method: "POST", body: { api_key: tok } }).then(function (res) {
        if (res && res.ok && res.chat_id) {
          if ($("#modalTgChatId")) $("#modalTgChatId").value = res.chat_id;
          setText("modalTgStatus", "✅ Detected Chat ID " + res.chat_id + " (" + (res.user || "User") + ")");
        } else {
          setText("modalTgStatus", "❌ " + ((res && res.error) || "Could not detect — send /start to your bot first."));
        }
      });
    });
    var tgSave = $("#modalTgSaveBtn");
    if (tgSave) tgSave.addEventListener("click", function () {
      var payload = {
        enabled: !!($("#modalTgEnabled") && $("#modalTgEnabled").checked),
        provider: "telegram",
        api_key: ($("#modalTgToken") && $("#modalTgToken").value || "").trim(),
        phone: ($("#modalTgChatId") && $("#modalTgChatId").value || "").trim()
      };
      api("/api/alerts/whatsapp", { method: "POST", body: payload }).then(function (res) {
        if (res && res.ok) {
          setText("modalTgStatus", "✅ Telegram settings saved!");
          toast("Telegram alert settings saved.", "success");
          loadAlerts(true);
        } else {
          setText("modalTgStatus", "❌ " + ((res && res.error) || "Save failed"));
        }
      });
    });
    var tgTest = $("#modalTgTestBtn");
    if (tgTest) tgTest.addEventListener("click", function () {
      var payload = {
        provider: "telegram",
        api_key: ($("#modalTgToken") && $("#modalTgToken").value || "").trim(),
        phone: ($("#modalTgChatId") && $("#modalTgChatId").value || "").trim()
      };
      setText("modalTgStatus", "Sending test message to Telegram…");
      api("/api/alerts/whatsapp/test", { method: "POST", body: payload }).then(function (res) {
        if (res && res.ok) {
          if (res.chat_id && $("#modalTgChatId") && !$("#modalTgChatId").value.trim()) {
            $("#modalTgChatId").value = res.chat_id;
          }
          setText("modalTgStatus", "✅ Test alert sent to Telegram!");
        } else {
          setText("modalTgStatus", "❌ " + ((res && res.error) || "Test failed"));
        }
      });
    });
    if ($("#reportsRefresh")) $("#reportsRefresh").addEventListener("click", loadReports);

    $("#settingsSave").addEventListener("click", function () {
      var patch = {
        refresh_seconds: parseInt($("#refreshControl").value, 10) || 3,
        default_ticker: ($("#defaultTickerControl").value || "NIFTY").trim().toUpperCase(),
        density: S.settings.density,
        theme: S.settings.theme,
        thresholds: {
          index_move_pct: parseFloat($("#thIndex").value),
          pcr_high: parseFloat($("#thPcrHigh").value),
          pcr_low: parseFloat($("#thPcrLow").value),
          breadth_high: parseFloat($("#thBreadthHigh").value),
          breadth_low: parseFloat($("#thBreadthLow").value),
          stale_seconds: parseFloat($("#thStale").value)
        }
      };
      saveSettings(patch, function () {
        setText("settingsSaveMsg", "Saved at " + new Date().toLocaleTimeString("en-IN", { hour12: false }));
        setTimeout(function () { setText("settingsSaveMsg", ""); }, 4000);
      });
    });
    $("#alertsModalSave").addEventListener("click", function () {
      saveSettings({ thresholds: {
        index_move_pct: parseFloat($("#modalThIndex").value),
        pcr_high: parseFloat($("#modalThPcrHigh").value),
        pcr_low: parseFloat($("#modalThPcrLow").value),
        breadth_high: parseFloat($("#modalThBreadthHigh").value),
        breadth_low: parseFloat($("#modalThBreadthLow").value)
      } }, function () {
        closeDrawers();
        loadAlerts();
      });
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeDrawers();
    });
  }

  function rebuildColumnMenu() {
    var menu = $("#chainColumnsMenu");
    if (!menu) return;
    var keys = ["oi", "change_oi", "volume", "iv", "ltp", "bid", "ask", "delta", "gamma", "theta", "vega", "rho"];
    menu.innerHTML = keys.map(function (k) {
      var c = COLUMNS[k];
      return '<label><input type="checkbox" data-col="' + k + '"' + (S.columns.indexOf(k) !== -1 ? " checked" : "") + " /> " + esc(c.label) + "</label>";
    }).join("");
    $$("input[data-col]", menu).forEach(function (cb) {
      cb.addEventListener("change", function () {
        var k = cb.getAttribute("data-col");
        var idx = S.columns.indexOf(k);
        if (cb.checked && idx === -1) S.columns.push(k);
        if (!cb.checked && idx !== -1) S.columns.splice(idx, 1);
        if (S.chain) renderChain(S.chain, { center: false });
      });
    });
  }

  function setTicker(ticker, opts) {
    if (!ticker) return;
    opts = opts || {};
    S.ticker = String(ticker).toUpperCase();
    S.expiry = opts.expiry || "";
    S.focusStrike = (opts.focusStrike !== undefined && opts.focusStrike !== null) ? num(opts.focusStrike) : null;
    S.focusOption = opts.focusOption || null;
    S.autoCenter = true;
    var sel = $("#chainTicker");
    if (sel) {
      var exists = $$("option", sel).some(function (o) { return o.value === S.ticker; });
      if (!exists) {
        var opt = document.createElement("option");
        opt.value = S.ticker;
        opt.textContent = S.ticker;
        sel.appendChild(opt);
      }
      sel.value = S.ticker;
    }
    setText("chartTicker", S.ticker);
    loadChain(true, { center: true, scrollToGreeks: !!opts.scrollToGreeks });
    loadChart(true);
    loadAlerts();
  }

  /* ------------------------------------------------------------------ */
  /* Polling                                                             */
  /* ------------------------------------------------------------------ */
  function every(key, ms, fn, immediate) {
    if (S.timers[key]) clearInterval(S.timers[key]);
    S.timers[key] = setInterval(fn, ms);
    if (immediate) fn();
  }

  function refreshAll(force) {
    loadHealth();
    guard("market", api("/api/pro/market" + (force ? "?force=1" : ""))).then(function (res) {
      if (res && res.ok) { renderMarket(res); stampSync(); }
      else if (res) renderMarket(res);
    });
    guard("breadth", api("/api/pro/breadth" + (force ? "?force=1" : ""))).then(function (res) {
      if (res && res.ok) renderBreadth(res);
    });
    guard("accounts", api("/api/pro/accounts")).then(function (res) {
      if (res && res.ok) renderAccounts(res);
    });
    guard("fiidii", api("/api/pro/fii_dii")).then(function (res) {
      if (res) renderFiiDii(res);
    });
    guard("strategies", api("/api/pro/strategies?ticker=" + encodeURIComponent(S.ticker))).then(function (res) {
      if (res && res.ok) renderStrategies(res);
    });
    loadChain(force);
    loadChart(force);
    loadAlerts();
    loadReports();
  }

  function restartPolling() {
    var base = Math.max(2, Math.min(120, parseInt(S.settings.refresh_seconds, 10) || 3));
    every("market", base * 1000, function () {
      if (document.hidden) return;
      guard("market", api("/api/pro/market")).then(function (res) {
        if (res && res.ok) { renderMarket(res); stampSync(); }
        else if (res) renderMarket(res);
      });
    });
    every("chain", Math.max(3, base) * 1000, function () {
      if (document.hidden) return;
      loadChain(false);
    });
    every("breadth", 60000, function () {
      if (document.hidden) return;
      guard("breadth", api("/api/pro/breadth")).then(function (res) { if (res && res.ok) renderBreadth(res); });
    });
    every("accounts", 2000, function () {
      if (document.hidden) return;
      guard("accounts", api("/api/pro/accounts")).then(function (res) { if (res && res.ok) renderAccounts(res); });
    });
    every("alerts", 10000, function () {
      if (document.hidden) return;
      loadAlerts();
    });
    every("health", 20000, function () {
      if (document.hidden) return;
      loadHealth();
    });
    every("chart", 90000, function () {
      if (document.hidden) return;
      loadChart(false);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Socket (optional; REST remains the source of truth)                 */
  /* ------------------------------------------------------------------ */
  function connectSocket() {
    if (typeof io !== "function") return;
    try {
      var socket = io({ transports: ["websocket", "polling"] });
      socket.on("connect", function () { setConnection("live", "Feed linked"); });
      socket.on("disconnect", function () { setConnection("delayed", "Reconnecting"); });
      socket.on("guardian_update", function (state) {
        if (state && state.account_id) {
          var now = Date.now();
          if (!S._lastGdSocketRefresh || (now - S._lastGdSocketRefresh > 1000)) {
            S._lastGdSocketRefresh = now;
            clearTimeout(S.guardianDebounce);
            S.guardianDebounce = setTimeout(function () {
              if (document.hidden) return;
              guard("accounts", api("/api/pro/accounts")).then(function (res) { if (res && res.ok) renderAccounts(res); });
              if (typeof window.tpLoadGuardianStatus === "function") window.tpLoadGuardianStatus();
            }, 150);
          }
        }
      });
    } catch (e) { /* REST polling still works */ }
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  function boot() {
    loadLocalAppearance();
    applySettingsToControls();
    bindUi();
    bindSearch();
    rebuildColumnMenu();
    tickClock();
    setInterval(tickClock, 1000);

    // Seed ticker / strikes from settings.
    S.ticker = (S.settings.default_ticker || "NIFTY").toUpperCase();
    S.strikes = parseInt(S.settings.default_strikes_n, 10) || 10;
    setValue("#chainStrikes", S.strikes);
    setText("chartTicker", S.ticker);

    if ($("#chainGreeksBtn")) $("#chainGreeksBtn").setAttribute("aria-pressed", "false");

    refreshAll(false);
    restartPolling();
    connectSocket();

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) {
        loadHealth();
        loadChain(false);
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  /* ------------------------------------------------------------------ */
  /* TradeAIPro: 2-Account Kite Login + Top Positions & SL Switches     */
  /* ------------------------------------------------------------------ */
  var _tpGdAccountId = "all";
  var _tpGdLastPositions = [];

  function _tpSafeJson(res) {
    return res.text().then(function (txt) {
      try {
        return JSON.parse(txt);
      } catch (e) {
        if (res.status === 429) {
          return { ok: false, status: 429, error: "Rate limited by Render/Cloudflare (HTTP 429) — please wait 3s and retry." };
        }
        var snippet = (txt || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
        return { ok: false, status: res.status, error: "Server returned HTTP " + res.status + (snippet ? ": " + snippet : "") };
      }
    });
  }

  function _tpFetchJsonRetry(url, opts, attempt) {
    var n = attempt || 0;
    return fetch(url, opts).then(function (res) {
      if (res.status === 429 && n < 2) {
        return new Promise(function (resolve) {
          setTimeout(function () { resolve(_tpFetchJsonRetry(url, opts, n + 1)); }, 2500);
        });
      }
      return _tpSafeJson(res);
    });
  }

  window.tpLoginAccountById = function (accId, forceLogin) {
    var id = accId || "primary";
    var accounts = (S.accounts && S.accounts.accounts) || [];
    var existing = accounts.filter(function (a) { return a.id === id; })[0];
    var forceFlag = (typeof forceLogin === "boolean") ? forceLogin : !!(existing && existing.connected);
    if (existing && existing.connected && !confirm("Account [" + (existing.label || id) + "] is already connected for today. Re-login?")) {
      return;
    }
    _tpFetchJsonRetry("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: id, force: forceFlag, incognito: true, prefer_edge: true })
    }).then(function (d) {
      if (!d.ok) {
        alert("Login error (" + id + "): " + (d.error || "Configure API key/secret first"));
        return;
      }
      if (d.already_logged_in) {
        if (typeof loadAccounts === "function") loadAccounts();
        tpLoadGuardianStatus();
        return;
      }
      if (!d.launched_incognito && d.login_url) {
        if (id !== "primary") {
          window._tpPendingIncognitoAccId = id;
          var urlEl = document.getElementById("tpIncognitoLoginUrl");
          if (urlEl) urlEl.value = d.login_url;
          var tokEl = document.getElementById("tpIncognitoTokenInput");
          if (tokEl) tokEl.value = "";
          var modal = document.getElementById("tpIncognitoLoginModal");
          if (modal) modal.classList.remove("hidden");
          var ov = document.getElementById("tpOverlay");
          if (ov) ov.classList.remove("hidden");
        } else {
          window.open(d.login_url, "_blank");
        }
      }
      setTimeout(function () { if (typeof loadAccounts === "function") loadAccounts(); tpLoadGuardianStatus(); }, 3000);
    }).catch(function (e) { alert("Login request failed: " + e.message); });
  };

  window.tpLoginAccount = function (idx) {
    var accounts = (S.accounts && S.accounts.accounts) || [];
    var acc = accounts[idx];
    if (!acc) {
      if (idx === 0) { window.tpLoginAccountById("primary"); return; }
      if (idx === 1) {
        fetch("/api/accounts").then(_tpSafeJson).then(function (d) {
          var list = (d && d.accounts) || [];
          if (list[1]) window.tpLoginAccountById(list[1].id);
          else window.tpOpenAddAccountModal();
        }).catch(function () { window.tpOpenAddAccountModal(); });
        return;
      }
      window.tpOpenAddAccountModal();
      return;
    }
    window.tpLoginAccountById(acc.id);
  };

  window.tpCloseAccountModals = function () {
    ["tpAddAccountModal", "tpManualTokenModal", "tpIncognitoLoginModal", "tpManualOptOrderModal"].forEach(function (id) {
      var m = document.getElementById(id);
      if (m) m.classList.add("hidden");
    });
    var ov = document.getElementById("tpOverlay");
    if (ov) ov.classList.add("hidden");
  };

  window.tpOpenChainOrderModal = function (txnType, ticker, optType, strike, tradingsymbol, expiry, ltp, lotSize) {
    var lotN = parseInt(lotSize, 10) || 1;
    window._tpPendingChainOrd = {
      txnType: txnType,
      ticker: ticker,
      optType: optType,
      strike: Number(strike),
      tradingsymbol: tradingsymbol,
      expiry: expiry,
      ltp: Number(ltp || 0),
      lotSize: lotN
    };
    var isBuy = txnType === "BUY";
    setText("tpOptOrdTitle", (isBuy ? "▲ BUY " : "▼ SELL ") + ticker + " " + strike + " " + optType);
    var sumEl = document.getElementById("tpOptOrdSummary");
    if (sumEl) {
      sumEl.innerHTML = '<div><strong>Contract:</strong> ' + esc(tradingsymbol || (ticker + " " + strike + " " + optType)) + "</div>" +
        '<div><strong>Expiry:</strong> ' + esc(expiry || "—") + ' · <strong>LTP:</strong> ₹' + fmtNum(ltp || 0, 2) + "</div>" +
        '<div><strong>Side:</strong> <span style="color:' + (isBuy ? "#10b981" : "#ef4444") + ';font-weight:800;">' + txnType + " (MIS · MARKET)</span></div>";
    }
    var accSel = document.getElementById("tpOptOrdAccount");
    if (accSel) {
      var accounts = (S.accounts && S.accounts.accounts) || [];
      var opts = [];
      if (accounts.length > 1) {
        opts.push('<option value="all">⚡ Both Accounts (' + accounts.map(function (a) { return esc(a.label || a.id); }).join(" + ") + ")</option>");
      }
      (accounts.length ? accounts : [{ id: "primary", label: "Primary Kite" }]).forEach(function (a) {
        opts.push('<option value="' + esc(a.id) + '">' + esc(a.label || a.id) + (a.connected ? " ✓" : " (Offline)") + "</option>");
      });
      accSel.innerHTML = opts.join("");
    }
    var lotsEl = document.getElementById("tpOptOrdLots");
    if (lotsEl) lotsEl.value = "1";
    setText("tpOptOrdLotInfo", "(1 lot = " + lotN + ")");
    var errEl = document.getElementById("tpOptOrdError");
    if (errEl) { errEl.style.display = "none"; errEl.textContent = ""; }
    var btn = document.getElementById("tpOptOrdConfirmBtn");
    if (btn) {
      btn.textContent = (isBuy ? "▲ Confirm BUY" : "▼ Confirm SELL");
      btn.style.background = isBuy ? "#10b981" : "#ef4444";
      btn.disabled = false;
    }
    window.tpUpdateChainOrderQty();
    var modal = document.getElementById("tpManualOptOrderModal");
    if (modal) modal.classList.remove("hidden");
    var ov = document.getElementById("tpOverlay");
    if (ov) ov.classList.remove("hidden");
  };

  window.tpUpdateChainOrderQty = function () {
    var o = window._tpPendingChainOrd;
    if (!o) return;
    var lots = Math.max(1, parseInt(document.getElementById("tpOptOrdLots")?.value || "1", 10) || 1);
    var qty = lots * (o.lotSize || 1);
    var est = o.ltp > 0 ? " · Est. Value: ₹" + fmtNum(qty * o.ltp, 0) : "";
    setText("tpOptOrdQtyLine", "Total Quantity: " + qty + " (" + lots + " lot" + (lots > 1 ? "s" : "") + ")" + est);
  };

  window.tpConfirmChainOrder = function () {
    var o = window._tpPendingChainOrd;
    if (!o) return;
    var accId = (document.getElementById("tpOptOrdAccount")?.value || "primary").trim();
    var lots = Math.max(1, parseInt(document.getElementById("tpOptOrdLots")?.value || "1", 10) || 1);
    var qty = lots * (o.lotSize || 1);
    var errEl = document.getElementById("tpOptOrdError");
    var btn = document.getElementById("tpOptOrdConfirmBtn");
    if (btn) btn.disabled = true;
    _tpFetchJsonRetry("/api/option/manual_order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ticker: o.ticker,
        option_type: o.optType,
        strike: o.strike,
        tradingsymbol: o.tradingsymbol,
        expiry: o.expiry,
        transaction_type: o.txnType,
        lots: lots,
        quantity: qty,
        account_id: accId
      })
    }).then(function (d) {
      if (btn) btn.disabled = false;
      if (!d.ok) {
        if (errEl) { errEl.textContent = d.error || "Order failed"; errEl.style.display = "block"; }
        return;
      }
      window.tpCloseAccountModals();
      if (typeof toast === "function") toast("✓ " + o.txnType + " " + qty + " × " + (o.tradingsymbol || o.ticker) + " (" + (d.order_id || "OK") + ")", "success");
      tpLoadGuardianStatus();
      if (typeof loadAccounts === "function") loadAccounts();
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      if (errEl) { errEl.textContent = e.message; errEl.style.display = "block"; }
    });
  };

  window.tpCopyIncognitoUrl = function () {
    var url = document.getElementById("tpIncognitoLoginUrl")?.value || "";
    if (!url) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () {
        alert("Copied! Press Ctrl+Shift+N (Chrome Incognito / Edge InPrivate), paste the URL, and log in as Account 2.");
      }).catch(function () { prompt("Copy this URL into Incognito / Edge InPrivate:", url); });
    } else {
      prompt("Copy this URL into Incognito / Edge InPrivate:", url);
    }
  };

  window.tpOpenIncognitoUrlDirect = function () {
    var url = document.getElementById("tpIncognitoLoginUrl")?.value || "";
    if (url) window.open(url, "_blank");
  };

  window.tpSubmitIncognitoToken = function () {
    var accId = window._tpPendingIncognitoAccId || "acc_2";
    var tok = (document.getElementById("tpIncognitoTokenInput")?.value || "").trim();
    if (!tok) { alert("Paste the redirect URL or request_token first."); return; }
    _tpFetchJsonRetry("/api/login/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: accId, token_or_url: tok })
    }).then(function (d) {
      if (!d.ok) { alert("Login failed: " + (d.error || "error")); return; }
      window.tpCloseAccountModals();
      if (typeof loadAccounts === "function") loadAccounts();
      tpLoadGuardianStatus();
    });
  };

  window.tpOpenAddAccountModal = function () {
    var m = document.getElementById("tpAddAccountModal");
    if (!m) return;
    var err = document.getElementById("tpAddAccError");
    if (err) { err.style.display = "none"; err.textContent = ""; }
    ["tpAddAccLabel", "tpAddAccKey", "tpAddAccSecret"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.value = "";
    });
    var lots = document.getElementById("tpAddAccLots");
    if (lots) lots.value = "1";
    var live = document.getElementById("tpAddAccLive");
    if (live) live.checked = true;
    m.classList.remove("hidden");
    var ov = document.getElementById("tpOverlay");
    if (ov) ov.classList.remove("hidden");
  };

  window.tpSubmitAddAccount = function (andLogin) {
    var label = (document.getElementById("tpAddAccLabel")?.value || "").trim();
    var apiKey = (document.getElementById("tpAddAccKey")?.value || "").trim();
    var apiSecret = (document.getElementById("tpAddAccSecret")?.value || "").trim();
    var lotMult = parseInt(document.getElementById("tpAddAccLots")?.value || "1", 10) || 1;
    var isLive = !!(document.getElementById("tpAddAccLive")?.checked);
    var err = document.getElementById("tpAddAccError");
    if (!label || !apiKey || !apiSecret) {
      if (err) { err.textContent = "Please fill Account Label, Kite API Key, and Kite API Secret."; err.style.display = "block"; }
      return;
    }
    _tpFetchJsonRetry("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: label, api_key: apiKey, api_secret: apiSecret, dry_run: !isLive, lot_multiplier: lotMult })
    }).then(function (d) {
      if (!d.ok) {
        if (err) { err.textContent = d.error || "Failed to save account"; err.style.display = "block"; }
        return;
      }
      window.tpCloseAccountModals();
      if (typeof loadAccounts === "function") loadAccounts();
      if (andLogin && d.account && d.account.id) {
        window.tpLoginAccountById(d.account.id);
      }
    }).catch(function (e) {
      if (err) { err.textContent = e.message; err.style.display = "block"; }
    });
  };

  window.tpOpenManualTokenModal = function () {
    var m = document.getElementById("tpManualTokenModal");
    if (!m) return;
    var err = document.getElementById("tpManualAccError");
    if (err) { err.style.display = "none"; err.textContent = ""; }
    var inp = document.getElementById("tpManualTokenInput");
    if (inp) inp.value = "";
    var sel = document.getElementById("tpManualAccSelect");
    var accounts = (S.accounts && S.accounts.accounts) || [];
    if (sel) {
      sel.innerHTML = (accounts.length ? accounts : [{ id: "primary", label: "Primary Kite" }]).map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.label || a.id) + " (" + esc(a.id) + ")</option>";
      }).join("");
    }
    m.classList.remove("hidden");
    var ov = document.getElementById("tpOverlay");
    if (ov) ov.classList.remove("hidden");
  };

  window.tpSubmitManualToken = function () {
    var accId = (document.getElementById("tpManualAccSelect")?.value || "primary").trim();
    var tok = (document.getElementById("tpManualTokenInput")?.value || "").trim();
    var err = document.getElementById("tpManualAccError");
    if (!tok) {
      if (err) { err.textContent = "Please paste the redirect URL or request_token."; err.style.display = "block"; }
      return;
    }
    fetch("/api/login/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: accId, token_or_url: tok })
    }).then(_tpSafeJson).then(function (d) {
      if (!d.ok) {
        if (err) { err.textContent = d.error || "Manual login failed"; err.style.display = "block"; }
        return;
      }
      window.tpCloseAccountModals();
      if (typeof loadAccounts === "function") loadAccounts();
      tpLoadGuardianStatus();
    }).catch(function (e) {
      if (err) { err.textContent = e.message; err.style.display = "block"; }
    });
  };

  window.tpSelectGuardianAccount = function (accId) {
    _tpGdAccountId = accId || "all";
    tpLoadGuardianStatus();
  };

  function _tpRenderGuardian(st) {
    if (!st) return;
    _tpGdLastPositions = st.positions || [];
    var closedPositions = st.closed_positions || [];
    var mtm = Number(st.current_mtm || 0);
    var dayPnl = Number(st.day_total_pnl || 0);
    var peak = Number(st.peak_mtm || 0);
    var sl = Number(st.effective_sl || -4000);
    var subEl = document.getElementById("tpGuardianSub");
    if (subEl) {
      subEl.innerHTML = 'Real-time 1s protection · Day P&amp;L: <strong style="color:' + (dayPnl >= 0 ? "#10b981" : "#ef4444") + ';">' + (dayPnl >= 0 ? "+" : "") + "₹" + fmtNum(dayPnl, 2) + '</strong> · Open MTM: <strong id="tpGdCurrentMtm">' + (mtm >= 0 ? "+" : "") + "₹" + fmtNum(mtm, 2) + '</strong> · Peak: <strong id="tpGdPeakMtm">₹' + fmtNum(peak, 2) + '</strong> · Active SL: <strong id="tpGdActiveSl" style="color:#f43f5e;">₹' + fmtNum(sl, 2) + "</strong>";
    }
    var vmDay = document.getElementById("tpVmDayPnl");
    if (vmDay) {
      vmDay.textContent = (dayPnl >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(dayPnl), 2);
      vmDay.style.color = dayPnl >= 0 ? "#10b981" : "#ef4444";
    }
    var vmMtm = document.getElementById("tpVmOpenMtm");
    if (vmMtm) {
      vmMtm.textContent = (mtm >= 0 ? "+" : "−") + "₹" + fmtNum(Math.abs(mtm), 2);
      vmMtm.style.color = mtm >= 0 ? "#10b981" : "#ef4444";
    }

    var pills = document.getElementById("tpGdAccountPills");
    if (pills && Array.isArray(st.accounts)) {
      var html = '<button type="button" class="tp-pill-btn ' + (_tpGdAccountId === "all" ? "active" : "") + '" onclick="tpSelectGuardianAccount(\'all\')">All Accounts</button>';
      st.accounts.forEach(function (a) {
        html += '<button type="button" class="tp-pill-btn ' + (_tpGdAccountId === a.account_id ? "active" : "") + '" onclick="tpSelectGuardianAccount(\'' + esc(a.account_id) + '\')">' + esc(a.label || a.account_id) + "</button>";
      });
      pills.innerHTML = html;
    }

    var tbody = document.getElementById("tpGdPositionsBody");
    if (tbody) {
      var combinedRows = _tpGdLastPositions.concat(closedPositions);
      if (!combinedRows.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="muted-cell">No Kite positions today.</td></tr>';
      } else {
        tbody.innerHTML = combinedRows.map(function (p) {
          var pMtm = Number(p.pnl != null ? p.pnl : (p.mtm || 0));
          var side = (p.side || (Number(p.quantity || 0) >= 0 ? "LONG" : "SHORT")).toUpperCase();
          var isClosed = side === "CLOSED" || p.status === "CLOSED" || Number(p.quantity || 0) === 0;
          var qtyDisp = isClosed ? (p.traded_qty || 0) : Math.abs(Number(p.quantity || 0));
          var accId = p.account_id || (_tpGdAccountId === "all" ? "primary" : _tpGdAccountId);
          var sideCol = isClosed ? "#94a3b8" : (side === "LONG" ? "#10b981" : "#f43f5e");
          var liveLtp = p.last_price != null ? p.last_price : (p.exit_price || 0);
          var exitHtml = isClosed && p.exit_price != null ? ("₹" + fmtNum(p.exit_price, 2)) : "—";
          var reTx = isClosed
            ? ((p.prev_side || "LONG").toUpperCase() === "SHORT" ? "SELL" : "BUY")
            : (side === "SHORT" ? "SELL" : "BUY");
          var defQty = Math.max(1, Number(qtyDisp || 1));
          var exch = p.exchange || "NFO";
          var prod = p.product || "MIS";
          var tsym = p.tradingsymbol || p.symbol || "";
          var addBtn = '<button type="button" class="tp-mini-login-btn" style="background:rgba(16,185,129,0.16);color:#34d399;border-color:rgba(16,185,129,0.4);" onclick="tpGuardianAddPos(\'' + esc(tsym) + '\',\'' + esc(exch) + '\',\'' + esc(reTx) + '\',' + defQty + ',\'' + esc(accId) + '\',\'' + esc(prod) + '\')">' + (isClosed ? "↻ Buy Again" : "+ Add") + "</button>";
          var exitBtn = isClosed
            ? ""
            : ' <button type="button" class="tp-mini-login-btn" onclick="tpGuardianExitPos(\'' + esc(p.key || "") + '\',\'' + esc(tsym) + '\',\'' + esc(accId) + '\')">Exit</button>';
          return "<tr>" +
            "<td><strong>" + esc(tsym || "—") + "</strong></td>" +
            "<td>" + esc(p.account_label || accId) + "</td>" +
            '<td><span style="color:' + sideCol + ';font-weight:700;">' + side + "</span></td>" +
            "<td>" + fmtNum(qtyDisp, 0) + "</td>" +
            "<td>₹" + fmtNum(p.average_price || 0, 2) + "</td>" +
            "<td>₹" + fmtNum(liveLtp, 2) + "</td>" +
            "<td>" + exitHtml + "</td>" +
            '<td style="color:' + (pMtm >= 0 ? "#10b981" : "#ef4444") + ';font-weight:700;">' + (pMtm >= 0 ? "+" : "") + "₹" + fmtNum(pMtm, 2) + "</td>" +
            '<td style="white-space:nowrap;">' + addBtn + exitBtn + "</td>" +
            "</tr>";
        }).join("");
      }
    }

    var cfg = st.config || {};
    if (!window._tpGdDirty) {
      var setChk = function (id, val) { var el = document.getElementById(id); if (el) el.checked = !!val; };
      var setVal = function (id, val) { var el = document.getElementById(id); if (el && val !== undefined && val !== null) el.value = val; };
      setChk("tpGdMtmSlEnabled", cfg.mtm_sl_enabled !== false);
      setVal("tpGdMaxLoss", cfg.max_loss || 24000);
      setChk("tpGdTrailEnabled", cfg.trailing_sl_enabled !== false);
      setVal("tpGdTrailAct", cfg.trailing_activation || 89500);
      setVal("tpGdTrailGap", cfg.trailing_gap || 5750);
      setChk("tpGdPerPosEnabled", cfg.per_pos_sl_enabled !== false);
      setVal("tpGdPerPosPct", cfg.per_pos_sl_pct || 25);
      setChk("tpGdTargetEnabled", cfg.target_enabled !== false);
      setVal("tpGdTargetProfit", cfg.target_profit || 24000);
      setChk("tpGdRunnerEnabled", cfg.runner_target_enabled !== false);
      setChk("tpGdPartialEnabled", cfg.partial_book_enabled !== false);
      setChk("tpGdWickEnabled", cfg.wick_filter_enabled !== false);
    }
  }

  window.tpLoadGuardianStatus = function () {
    fetch("/api/guardian/status?account_id=" + encodeURIComponent(_tpGdAccountId))
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.ok) _tpRenderGuardian(d); })
      .catch(function () {});
  };

  window.tpSaveGuardianConfig = function () {
    window._tpGdDirty = true;
    var chk = function (id, def) { var el = document.getElementById(id); return el ? !!el.checked : def; };
    var numV = function (id, def) { var el = document.getElementById(id); return el ? Number(el.value || def) : def; };
    var basePayload = {
      mtm_sl_enabled: chk("tpGdMtmSlEnabled", true),
      max_loss: numV("tpGdMaxLoss", 24000),
      trailing_sl_enabled: chk("tpGdTrailEnabled", true),
      trailing_activation: numV("tpGdTrailAct", 89500),
      trailing_gap: numV("tpGdTrailGap", 5750),
      per_pos_sl_enabled: chk("tpGdPerPosEnabled", true),
      per_pos_sl_pct: numV("tpGdPerPosPct", 25),
      target_enabled: chk("tpGdTargetEnabled", true),
      target_profit: numV("tpGdTargetProfit", 24000),
      runner_target_enabled: chk("tpGdRunnerEnabled", true),
      partial_book_enabled: chk("tpGdPartialEnabled", true),
      wick_filter_enabled: chk("tpGdWickEnabled", true)
    };
    var targets = _tpGdAccountId === "all"
      ? (((S.accounts && S.accounts.accounts) || []).map(function (a) { return a.id; }).filter(Boolean))
      : [_tpGdAccountId];
    if (!targets.length) targets = ["primary"];

    Promise.all(targets.map(function (aid) {
      return fetch("/api/guardian/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.assign({ account_id: aid }, basePayload))
      }).then(function (r) { return r.json(); });
    })).then(function () {
      window._tpGdDirty = false;
      setText("tpGdStatusBadge", "✓ ARMED & SAVED");
      tpLoadGuardianStatus();
    }).catch(function () { window._tpGdDirty = false; });
  };

  window.tpGuardianAddPos = function (tsym, exch, txType, defaultQty, accId, prod) {
    if (!tsym) return;
    var sideLabel = (txType || "BUY").toUpperCase();
    var qtyStr = prompt(sideLabel + " " + tsym + " (" + (accId || "primary") + " · " + (prod || "MIS") + ")\nEnter quantity to place at MARKET:", String(defaultQty || 1));
    if (qtyStr === null) return;
    var qty = parseInt(qtyStr, 10);
    if (!qty || qty < 1) { toast("Enter a valid quantity >= 1.", "error"); return; }
    var optType = /PE$/i.test(tsym) ? "PE" : "CE";
    fetch("/api/option/manual_order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tradingsymbol: tsym,
        ticker: tsym,
        exchange: exch || "NFO",
        option_type: optType,
        transaction_type: sideLabel,
        quantity: qty,
        product: prod || "MIS",
        account_id: accId || "primary"
      })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (res && res.ok) {
        toast(sideLabel + " " + qty + " × " + tsym + " order placed.", "success");
        tpLoadGuardianStatus();
      } else {
        toast("Order failed: " + ((res && res.error) || "Unknown error"), "error");
      }
    }).catch(function (err) { toast("Order error: " + String(err), "error"); });
  };

  window.tpGuardianExitPos = function (key, tsym, accId) {
    if (!confirm("Exit " + tsym + " at MARKET?")) return;
    fetch("/api/guardian/exit_position", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: key, tradingsymbol: tsym, account_id: accId || "primary" })
    }).then(function () { tpLoadGuardianStatus(); });
  };

  window.tpGuardianExitBySide = function (side) {
    var matches = _tpGdLastPositions.filter(function (p) {
      var s = (p.side || (Number(p.quantity || 0) >= 0 ? "LONG" : "SHORT")).toUpperCase();
      return s === side;
    });
    if (!matches.length) { alert("No open " + side + " positions."); return; }
    if (!confirm("Exit " + matches.length + " open " + side + " position(s) at MARKET?")) return;
    matches.forEach(function (p) {
      fetch("/api/guardian/exit_position", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: p.key, tradingsymbol: p.tradingsymbol, account_id: p.account_id || "primary" })
      }).then(function () { tpLoadGuardianStatus(); });
    });
  };

  window.tpGuardianExitAll = function () {
    if (!confirm("SQUARE OFF ALL open positions across accounts at MARKET?")) return;
    fetch("/api/guardian/exit_all", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_id: _tpGdAccountId })
    }).then(function () { tpLoadGuardianStatus(); });
  };

  setTimeout(tpLoadGuardianStatus, 500);
  setInterval(function () { if (!document.hidden) tpLoadGuardianStatus(); }, 2000);

  /* ------------------------------------------------------------------ */
  /* TradeAIPro: View Mode Switcher & Strategy E/F/G Scanner + Alerts   */
  /* ------------------------------------------------------------------ */
  window.tpPostPnlNow = function () {
    var btn = document.getElementById("tpVmPostPnlBtn");
    if (btn) btn.disabled = true;
    fetch("/api/pro/pnl/post", { method: "POST" })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (btn) btn.disabled = false;
        if (res && res.ok) toast("Live P&L posted to Telegram!", "success");
        else toast((res && res.error) || "Could not post P&L to Telegram.", "error");
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        toast("Network error posting P&L.", "error");
      });
  };

  window.tpSetViewMode = function (mode) {
    var m = mode || "all";
    document.querySelectorAll("[data-view-mode]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-view-mode") === m);
    });
    var main = document.getElementById("tpMain");
    if (!main) return;
    var sections = main.querySelectorAll(":scope > section");
    sections.forEach(function (sec) {
      if (m === "all") {
        sec.style.display = "";
        return;
      }
      var id = sec.id || "";
      var show = false;
      if (m === "positions") {
        show = (id === "tpIndexGrid" || id === "tpGuardianSection" || id === "multi-account" || id === "tpEfgSection");
      } else if (m === "chain") {
        show = (id === "tpIndexGrid" || id === "option-chain" || sec.classList.contains("tp-metric-grid") || sec.classList.contains("tp-analytics-row"));
      } else if (m === "toolkit") {
        show = (id === "tpIndexGrid" || id === "trader-toolkit" || !!sec.querySelector("#trader-toolkit"));
      } else if (m === "efg") {
        show = (id === "tpIndexGrid" || id === "tpEfgSection" || sec.classList.contains("tp-bottom-grid"));
      } else if (m === "journal") {
        show = (id === "tpIndexGrid" || id === "tpJournalSection");
      }
      sec.style.display = show ? "" : "none";
    });
    if (m === "journal" && typeof window.tpLoadJournalInit === "function") {
      window.tpLoadJournalInit();
    }
  };

  window.tpStartEfgScanner = function () {
    var useE = !!(document.getElementById("tpStratE") && document.getElementById("tpStratE").checked);
    var useF = !!(document.getElementById("tpStratF") && document.getElementById("tpStratF").checked);
    var useG = !!(document.getElementById("tpStratG") && document.getElementById("tpStratG").checked);
    var allFno = !!(document.getElementById("tpStratAllFno") && document.getElementById("tpStratAllFno").checked);
    fetch("/api/scanner/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled_e: useE, enabled_f: useF, enabled_g: useG, all_fno: allFno })
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d.ok) { alert("Scanner error: " + (d.error || "failed")); return; }
      setText("tpEfgStatusText", "Running · Monitoring E/F/G live every 60s");
      tpLoadEfgScanner();
    }).catch(function () {});
  };

  window.tpStopEfgScanner = function () {
    fetch("/api/scanner/stop", { method: "POST" })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        setText("tpEfgStatusText", "Stopped · Click Start E/F/G Scanner to resume");
        tpLoadEfgScanner();
      }).catch(function () {});
  };

  window.tpLoadEfgScanner = function () {
    fetch("/api/scanner/status").then(function (r) { return r.json(); }).then(function (st) {
      if (st && st.running) {
        setText("tpEfgStatusText", "Running · " + (st.symbol_count || 0) + " symbols · " + (st.signal_count || 0) + " signals · Alerts active");
      } else {
        setText("tpEfgStatusText", "Stopped · Scans every 60s with live signal alerts");
      }
    }).catch(function () {});

    Promise.all([
      fetch("/api/scanner/smart_money").then(function (r) { return r.json(); }).catch(function () { return {}; }),
      fetch("/api/scanner/sustained_breakout").then(function (r) { return r.json(); }).catch(function () { return {}; }),
      fetch("/api/scanner/gti").then(function (r) { return r.json(); }).catch(function () { return {}; }),
      fetch("/api/scanner/signals").then(function (r) { return r.json(); }).catch(function () { return {}; })
    ]).then(function (res) {
      var rows = [];
      // Live scanner signals (all E/F/G active alerts)
      (res[3].signals || []).forEach(function (s) {
        rows.push({
          strat: s.strategy_label || s.strategy || "Scanner",
          sym: s.symbol || s.ticker || "—",
          sig: s.direction || s.signal || "ALERT",
          score: s.confluence_score != null ? s.confluence_score : (s.spot_price != null ? "₹" + s.spot_price : "—"),
          info: s.reason || (s.atm_option && s.atm_option.tradingsymbol) || "Live Scanner Signal",
          time: s.time || s.timestamp || "Live"
        });
      });

      // Strategy E: Smart Money sections
      var sm = (res[0] && res[0].smart_money) || {};
      [].concat(sm.confirmed || [], sm.bottom_accumulation || [], sm.top_distribution || [], sm.watchlist || []).forEach(function (s) {
        rows.push({
          strat: "E (Smart Money)",
          sym: s.symbol || s.ticker || "—",
          sig: s.signal || s.bias || s.direction || "WATCH",
          score: s.score != null ? s.score : (s.ltp != null ? "₹" + s.ltp : "—"),
          info: s.reason || s.pattern || s.stage || "Accumulation / Distribution",
          time: s.time || "Live"
        });
      });

      // Strategy F: Sustained Breakout + OI
      var fData = (res[1] && res[1].data) || {};
      var fSig = fData.trading_signal || {};
      if (fSig.signal || fSig.direction) {
        rows.push({
          strat: "F (Breakout+OI)",
          sym: fData.symbol || "NIFTY",
          sig: fSig.signal || fSig.direction || "NEUTRAL",
          score: fSig.confidence_score != null ? (fSig.confidence_score + "%") : (fData.spot_price ? "₹" + fData.spot_price : "—"),
          info: fSig.reason || ((fData.market_trend && fData.market_trend.trend) ? ("Trend: " + fData.market_trend.trend) : "NIFTY Breakout + F&O OI"),
          time: res[1].simulation ? "Sim" : "Live"
        });
      }

      // Strategy G: GTI Smart Money
      var gData = (res[2] && res[2].data) || {};
      var gSig = gData.smart_signal || {};
      var gStat = gData.gti_status || {};
      if (gSig.signal || gStat.current_candle_color) {
        var gOpt = gData.option_suggestion || {};
        rows.push({
          strat: "G (GTI)",
          sym: gData.symbol || "NIFTY",
          sig: gSig.signal || gStat.current_candle_color || "WAIT",
          score: gSig.confidence != null ? (gSig.confidence + "%") : (gStat.current_candle_color || "—"),
          info: (gOpt.tradingsymbol ? (gOpt.tradingsymbol + " · ") : "") + (gSig.reason || ("Candle: " + (gStat.current_candle_color || "—"))),
          time: res[2].simulation ? "Sim" : "Live"
        });
      }

      var tbody = document.getElementById("tpEfgAlertsBody");
      if (!tbody) return;
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="muted-cell">No E/F/G alerts yet. Start scanner or wait for live signals.</td></tr>';
        return;
      }
      tbody.innerHTML = rows.slice(0, 25).map(function (r) {
        var isBull = /BULL|BUY|LONG|CE|GREEN|ACCUM/i.test(String(r.sig));
        var isWait = /WAIT|NEUTRAL|WATCH|YELLOW/i.test(String(r.sig));
        var col = isBull ? "#10b981" : (isWait ? "#f59e0b" : "#ef4444");
        return "<tr>" +
          "<td>" + esc(r.time) + "</td>" +
          '<td><span class="tp-acc-badge">' + esc(r.strat) + "</span></td>" +
          "<td><strong>" + esc(r.sym || "—") + "</strong></td>" +
          '<td style="color:' + col + ';font-weight:800;">' + esc(r.sig) + "</td>" +
          "<td>" + esc(String(r.score)) + "</td>" +
          "<td>" + esc(r.info) + "</td>" +
          "</tr>";
      }).join("");
    });
  };

  setTimeout(tpLoadEfgScanner, 2400);
  setInterval(function () { if (!document.hidden) tpLoadEfgScanner(); }, 30000);
  window.tpLoadJournalInit = function () {
    var sel = document.getElementById("tpJournalDateSelect");
    var todayStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    fetch("/api/journal/list")
      .then(function (r) { return r.json(); })
      .then(function (lr) {
        if (sel && lr && lr.ok && Array.isArray(lr.dates)) {
          var cur = sel.value || "today";
          var opts = ['<option value="today">Today (' + todayStr + " · Live)</option>"];
          lr.dates.forEach(function (d) {
            if (d.date !== todayStr) {
              opts.push('<option value="' + esc(d.date) + '">' + esc(d.date) + " (₹" + Number(d.combined_pnl || 0).toFixed(0) + " · " + d.total_trades + " trades)</option>");
            }
          });
          sel.innerHTML = opts.join("");
          if (cur) sel.value = cur;
          if (!sel.value) sel.value = "today";
        }
      })
      .catch(function () {})
      .finally(function () {
        tpLoadJournalDate((sel && sel.value) || "today");
      });
  };

  window.tpLoadJournalDate = function (dateStr) {
    var statusEl = document.getElementById("tpJournalSaveStatus");
    if (statusEl) statusEl.textContent = "Loading…";
    fetch("/api/journal/" + encodeURIComponent(dateStr || "today"))
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok || !res.entry) {
          if (statusEl) statusEl.textContent = (res && res.error) || "No journal data yet.";
          return;
        }
        var entry = res.entry;
        var cardsEl = document.getElementById("tpJournalSummaryCards");
        if (cardsEl) {
          var cCol = Number(entry.combined_pnl || 0) >= 0 ? "#10b981" : "#f43f5e";
          var cards = ['<div class="tp-journal-card"><span>Combined Day P&amp;L</span>' +
            '<strong style="color:' + cCol + ';">' + (Number(entry.combined_pnl || 0) >= 0 ? "+" : "") + "₹" + fmtNum(entry.combined_pnl || 0, 2) + "</strong>" +
            "<small>" + (entry.total_trades || 0) + " trades · " + (entry.overall_win_rate || 0) + "% Win Rate</small></div>"];
          (entry.accounts || []).forEach(function (a) {
            var aCol = Number(a.day_pnl || 0) >= 0 ? "#10b981" : "#f43f5e";
            cards.push('<div class="tp-journal-card"><span>' + esc(a.user_name || a.account_id || "Account") + "</span>" +
              '<strong style="color:' + aCol + ';">' + (Number(a.day_pnl || 0) >= 0 ? "+" : "") + "₹" + fmtNum(a.day_pnl || 0, 2) + "</strong>" +
              "<small>" + (a.wins || 0) + "W / " + (a.losses || 0) + "L (" + (a.win_rate || 0) + "%)</small></div>");
          });
          cardsEl.innerHTML = cards.join("");
        }

        var tbody = document.getElementById("tpJournalTradesBody");
        if (tbody) {
          var rows = [];
          (entry.accounts || []).forEach(function (a) {
            (a.trades || []).forEach(function (t) {
              var pCol = Number(t.pnl || 0) >= 0 ? "#10b981" : "#f43f5e";
              var sCol = t.side === "LONG" ? "#10b981" : "#f43f5e";
              rows.push("<tr>" +
                "<td>" + esc(a.user_name || a.account_id || "—") + "</td>" +
                "<td><strong>" + esc(t.tradingsymbol || "—") + "</strong></td>" +
                '<td><span style="color:' + sCol + ';font-weight:700;">' + esc(t.side || "—") + "</span></td>" +
                "<td>" + fmtNum(t.qty || 0, 0) + "</td>" +
                "<td>₹" + fmtNum(t.entry_price || 0, 2) + "</td>" +
                "<td>₹" + fmtNum(t.exit_price || 0, 2) + "</td>" +
                '<td style="font-weight:800;color:' + pCol + ';">' + (Number(t.pnl || 0) >= 0 ? "+" : "") + "₹" + fmtNum(t.pnl || 0, 2) + "</td>" +
                '<td style="font-size:10px;">' + esc(t.entry_time || "—") + " → " + esc(t.exit_time || "—") + "</td>" +
                "</tr>");
            });
          });
          tbody.innerHTML = rows.length ? rows.join("") : '<tr><td colspan="8" class="muted-cell">No closed trades recorded for this date.</td></tr>';
        }

        var doneEl = document.getElementById("tpJournalWhatDone");
        if (doneEl) doneEl.innerHTML = (entry.what_was_done || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("");
        var nextEl = document.getElementById("tpJournalWhatNext");
        if (nextEl) nextEl.innerHTML = (entry.what_to_do || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("");
        var notesEl = document.getElementById("tpJournalUserNotes");
        if (notesEl) notesEl.value = entry.user_notes || "";
        if (statusEl) statusEl.textContent = "Loaded " + (entry.date || dateStr) + (entry.updated_at ? " (updated " + entry.updated_at + ")" : "");
      })
      .catch(function (e) { if (statusEl) statusEl.textContent = "Error: " + e.message; });
  };

  window.tpSaveJournalEntry = function (pushGithub) {
    var sel = document.getElementById("tpJournalDateSelect");
    var dateStr = (sel && sel.value) || "today";
    var notesEl = document.getElementById("tpJournalUserNotes");
    var notes = notesEl ? notesEl.value : "";
    var statusEl = document.getElementById("tpJournalSaveStatus");
    if (statusEl) statusEl.textContent = pushGithub ? "Saving & pushing to GitHub…" : "Saving locally…";
    fetch("/api/journal/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: dateStr, user_notes: notes, push_github: !!pushGithub })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (res && res.ok) {
        var ghMsg = res.github ? (res.github.ok ? " · " + res.github.message : " · GitHub error: " + res.github.error) : "";
        if (statusEl) statusEl.textContent = "✅ Saved " + res.entry.date + ghMsg;
      } else {
        if (statusEl) statusEl.textContent = "❌ " + ((res && res.error) || "Save failed");
      }
    }).catch(function (e) { if (statusEl) statusEl.textContent = "❌ " + e.message; });
  };

  setTimeout(function () { if (typeof window.tpLoadJournalInit === "function") window.tpLoadJournalInit(); }, 2200);
})();
