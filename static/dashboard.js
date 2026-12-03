/**
 * StockEdge Options — Dashboard JavaScript
 * NSE Futures Analysis Engine
 *
 * Handles:
 *  - SocketIO real-time events (log, engine_event, tick, login_status)
 *  - Analyze / Execute / Stop / Manual buttons
 *  - Trade Score dashboard rendering
 *  - Lightweight-charts candlestick chart
 *  - Report listing and viewer
 *  - Settings form save
 *  - Live LTP polling (idle)
 */

/* ── SocketIO ─────────────────────────────────── */
const socket = io();

/* ── DOM refs ─────────────────────────────────── */
const $ = id => document.getElementById(id);
const btnAnalyze     = $('btnAnalyze');
const btnExecute     = $('btnExecute');
const btnLogin       = $('btnLogin');
const btnStop        = $('btnStop');
const btnLong        = $('btnLong');
const btnShort       = $('btnShort');
const btnManualLogin = $('btnManualLogin');
const btnRefreshRpts = $('btnRefreshReports');
const btnCloseReport = $('btnCloseReport');
const tickerInput    = $('tickerInput');
const tickerDropdown = $('tickerDropdown');
const adxSetupCard   = $('adxSetupCard');
const adxStatusBadge = $('adxStatusBadge');
const adxEmaStatus   = $('adxEmaStatus');
const adxVolStatus   = $('adxVolStatus');
const adxDiStatus    = $('adxDiStatus');
const adxPivotStatus = $('adxPivotStatus');
const adxSummaryNotes= $('adxSummaryNotes');
const loginDot       = $('loginDot');
const loginStatus    = $('loginStatus');
const engineDot      = $('engineDot');
const engineStatus   = $('engineStatus');
const progressBar    = $('progressBar');
const progressMsg    = $('progressMsg');
const scoreDashboard = $('scoreDashboard');
const pnlCard        = $('pnlCard');
const pnlDisplay     = $('pnlDisplay');
const positionsTable = $('positionsTable');
const livePriceBox   = $('livePriceBox');
const livePriceTicker= $('livePriceTicker');
const modeToggle     = $('modeToggle');
const modeLabel      = $('modeLabel');
const modeTag        = $('modeTag');
const aiProviderSelect = $('aiProviderSelect');
const logContainer   = $('logContainer');
const reportsList    = $('reportsList');
const reportViewer   = $('reportViewer');
const reportViewerTitle   = $('reportViewerTitle');
const reportViewerContent = $('reportViewerContent');
const optionChainCard     = $('optionChainCard');
const viewBtnBoth         = $('viewBtnBoth');
const viewBtnFutures      = $('viewBtnFutures');
const viewBtnOptions      = $('viewBtnOptions');

/* ── State ───────────────────────────────────── */
let isLoggedIn  = (typeof window.SERVER_LOGGED_IN !== 'undefined') ? window.SERVER_LOGGED_IN : false;
let isRunning   = false;
let ltpPollerId = null;
let currentChart = null;
let candleSeries  = null;
let lastTickByToken = {};
let currentViewMode = 'both';
let hasScoreData = false;
let hasOptionData = false;

/* ── View Switcher Modes ─────────────────────── */
function applyViewMode(mode) {
  currentViewMode = mode;
  [viewBtnBoth, viewBtnFutures, viewBtnOptions].forEach(b => {
    if (b) b.classList.remove('active');
  });
  if (mode === 'both' && viewBtnBoth) viewBtnBoth.classList.add('active');
  if (mode === 'futures' && viewBtnFutures) viewBtnFutures.classList.add('active');
  if (mode === 'options' && viewBtnOptions) viewBtnOptions.classList.add('active');

  if (mode === 'both') {
    if (hasScoreData && scoreDashboard) scoreDashboard.classList.remove('hidden');
    if (optionChainCard) {
      if (hasOptionData) optionChainCard.classList.remove('hidden');
      else {
        optionChainCard.classList.remove('hidden');
        const t = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || 'NIFTY').trim();
        if (t) loadOptionChain(t);
      }
    }
  } else if (mode === 'futures') {
    if (hasScoreData && scoreDashboard) scoreDashboard.classList.remove('hidden');
    if (optionChainCard) optionChainCard.classList.add('hidden');
  } else if (mode === 'options') {
    if (scoreDashboard) scoreDashboard.classList.add('hidden');
    if (optionChainCard) optionChainCard.classList.remove('hidden');
    if (!hasOptionData) {
      const t = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || 'NIFTY').trim();
      if (t) loadOptionChain(t);
    }
  }
}

if (viewBtnBoth) viewBtnBoth.addEventListener('click', () => applyViewMode('both'));
if (viewBtnFutures) viewBtnFutures.addEventListener('click', () => applyViewMode('futures'));
if (viewBtnOptions) viewBtnOptions.addEventListener('click', () => applyViewMode('options'));

/* ── Chart setup ─────────────────────────────── */
function initChart() {
  if (currentChart) return;
  const container = $('chart');
  if (!container) return;
  currentChart = LightweightCharts.createChart(container, {
    layout: { background: { color: '#172b4d' }, textColor: '#8898aa' },
    grid: { vertLines: { color: '#1f355d' }, horzLines: { color: '#1f355d' } },
    timeScale: { timeVisible: true, secondsVisible: false },
    width: container.offsetWidth,
    height: 300,
  });
  candleSeries = currentChart.addCandlestickSeries({
    upColor: '#2dce89', downColor: '#f5365c',
    borderUpColor: '#2dce89', borderDownColor: '#f5365c',
    wickUpColor: '#2dce89', wickDownColor: '#f5365c',
  });
  window.addEventListener('resize', () => {
    currentChart.applyOptions({ width: container.offsetWidth });
  });
}
initChart();

/* ── Login state helpers ─────────────────────── */
function setLoggedIn(val, userName) {
  isLoggedIn = val;
  loginDot.className = 'dot ' + (val ? 'green' : '');
  const displayName = userName || (typeof window.SERVER_USER_NAME !== 'undefined' ? window.SERVER_USER_NAME : '');
  loginStatus.textContent = val ? (displayName ? `Connected (${displayName})` : 'Logged in to Kite') : 'Not logged in';
  btnLogin.textContent = val ? (displayName ? `✓ Connected (${displayName})` : '✓ Connected to Kite') : 'Login to Kite';
  if (val) {
    btnLogin.classList.add('btn-success');
    btnLogin.classList.remove('btn-secondary');
    if (displayName) {
      const avatarName = $('userAvatarName');
      if (avatarName) avatarName.textContent = displayName;
    }
  } else {
    btnLogin.classList.remove('btn-success');
    btnLogin.classList.add('btn-secondary');
  }
  if (btnAnalyze) btnAnalyze.disabled = !val;
  if (btnLong)    btnLong.disabled    = !val;
  if (btnShort)   btnShort.disabled   = !val;
  if (val) startLtpPoller();
  else      stopLtpPoller();
}

function setRunning(val) {
  isRunning = val;
  engineDot.className  = 'dot ' + (val ? 'orange' : 'green');
  engineStatus.textContent = val ? 'Running…' : 'Idle';
  btnStop.disabled    = !val;
  if (btnAnalyze) btnAnalyze.disabled = val || !isLoggedIn;
  if (btnLong)    btnLong.disabled    = val || !isLoggedIn;
  if (btnShort)   btnShort.disabled   = val || !isLoggedIn;
  if (val) {
    progressBar.classList.remove('hidden');
    stopLtpPoller();
  } else {
    progressBar.classList.add('hidden');
    if (isLoggedIn) startLtpPoller();
  }
}

/* ── Logging ─────────────────────────────────── */
function addLog(msg, isError) {
  const line = document.createElement('div');
  line.className = 'log-line' + (isError ? ' error' : '');
  const ts = new Date().toLocaleTimeString('en-IN', {hour12: false});
  line.textContent = `[${ts}] ${msg}`;
  logContainer.appendChild(line);
  logContainer.scrollTop = logContainer.scrollHeight;
}

/* ── SocketIO events ─────────────────────────── */
socket.on('log', d => addLog(d.message));

socket.on('login_status', d => {
  if (d.status === 'success') {
    setLoggedIn(true, d.user_name);
    addLog(`✓ Kite login successful ${d.user_name ? '(' + d.user_name + ')' : ''}`);
    loadSpotChart();
    loadReports();
  } else if (d.status === 'error') {
    addLog(`✗ Kite login error: ${d.message}`, true);
  } else if (d.status === 'waiting') {
    addLog('→ Waiting for Kite login redirect…');
  }
});

socket.on('engine_status', d => setRunning(d.running));

socket.on('engine_event', evt => {
  const t = evt.type;

  if (t === 'stopped') {
    progressBar.classList.add('hidden');
    addLog(`■ ${evt.message || 'Analysis stopped by user.'}`);
    setRunning(false);
  }

  if (t === 'progress') {
    progressMsg.textContent = evt.message || 'Processing…';
  }

  if (t === 'universe_ready') {
    const sym = evt.ticker || '';
    if ($('chartTicker')) $('chartTicker').textContent = sym;
    if (livePriceTicker) livePriceTicker.textContent = evt.futures_tradingsymbol || sym;
    $('scoreTicker').textContent = sym;
    addLog(`Universe: ${evt.futures_tradingsymbol} | Expiry: ${evt.nearest_expiry} | Lot: ${evt.lot_size}`);
  }

  if (t === 'discovery_complete') {
    const b = evt.discovery_brief || {};
    if (b.ticker) $('scoreTicker').textContent = b.ticker;
    if (b.company_name) $('scoreCompany').textContent = b.company_name;
    addLog(`Discovery: ${b.company_name || ''} @ ₹${b.current_price || 'N/A'} | Sector: ${b.sector || 'N/A'}`);
  }

  if (t === 'agents_complete') {
    addLog('✓ All 5 analysis agents completed');
  }

  if (t === 'option_chain') {
    if (evt.option_chain) renderOptionChain(evt.option_chain);
  }

  if (t === 'decision' || t === 'analysis_complete') {
    const src = evt.result || evt;
    if (src.ticker) $('scoreTicker').textContent = src.ticker;
    renderScoreDashboard(src);
    if (src.option_chain) renderOptionChain(src.option_chain);
    loadReports();
  }

  if (t === 'positions_entered') {
    pnlCard.classList.remove('hidden');
    renderPositions(evt.positions || []);
    addLog(`Position entered: ${(evt.positions || []).map(p => `${p.type} ${p.tradingsymbol}`).join(', ')}`);
  }

  if (t === 'pnl_update') {
    renderPositions(evt.positions || []);
    const total = evt.total_pnl || 0;
    pnlDisplay.textContent = `₹${total.toFixed(2)}`;
    pnlDisplay.className   = 'pnl-display ' + (total >= 0 ? 'pnl-green' : 'pnl-red');
  }

  if (t === 'exit') {
    addLog(`✓ Position exited: ${evt.reason}`);
    pnlCard.classList.add('hidden');
  }

  if (t === 'no_trade') {
    addLog('ℹ NO_TRADE decision — no position entered');
  }

  if (t === 'error') {
    addLog(`✗ Engine error: ${evt.message}`, true);
  }
});

socket.on('tick', tick => {
  if (tick.last_price != null) {
    lastTickByToken[tick.instrument_token] = tick.last_price;
    // Update LTP box (use any tick as price update)
    if (livePriceBox) livePriceBox.textContent = `₹${tick.last_price.toFixed(2)}`;
    // Feed chart
    if (candleSeries) {
      const ts = Math.floor(Date.now() / 1000);
      try {
        candleSeries.update({ time: ts, open: tick.last_price, high: tick.last_price,
                               low: tick.last_price, close: tick.last_price });
      } catch {}
    }
  }
});

/* ── Score Dashboard renderer ────────────────── */
const DIMENSION_LABELS = [
  ['technical',   'Technical Strength',   '25%'],
  ['fundamental', 'Fundamental Quality',  '25%'],
  ['sentiment',   'Sentiment & Momentum', '20%'],
  ['risk',        'Risk Profile',         '15%'],
  ['thesis',      'Thesis Conviction',    '15%'],
];

function scoreColorClass(score) {
  if (score >= 85) return 'score-ap';
  if (score >= 70) return 'score-a';
  if (score >= 55) return 'score-b';
  if (score >= 40) return 'score-c';
  if (score >= 25) return 'score-d';
  return 'score-f';
}

function renderScoreDashboard(data) {
  const ts = data.trade_score || {};
  const db = data.discovery_brief || {};
  const bd = ts.breakdown || {};

  scoreDashboard.classList.remove('hidden');
  $('scoreTicker').textContent  = data.ticker || '—';
  $('scoreCompany').textContent = db.company_name || '—';

  const score  = ts.score  || 0;
  const grade  = ts.grade  || '—';
  const signal = ts.signal || '—';

  $('scoreBig').textContent    = score;
  $('scoreBig').className      = 'score-big ' + scoreColorClass(score);
  $('scoreGrade').textContent  = grade;
  $('scoreSignal').textContent = signal;

  // Table
  const tbody = $('scoreTableBody');
  tbody.innerHTML = '';
  let composite = 0;
  for (const [key, label, weight] of DIMENSION_LABELS) {
    const info = bd[key] || {};
    const s = info.score || 0;
    const w = info.weighted || 0;
    composite += w;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${label}</td>
      <td><span class="${scoreColorClass(s)}">${s}/100</span></td>
      <td>${weight}</td>
      <td>
        <div class="score-bar-wrap">
          <div class="score-bar" style="width:${Math.min(w*4,100)}%"></div>
        </div>
        ${w.toFixed(1)}
      </td>
    `;
    tbody.appendChild(tr);
  }
  $('scoreTotal').innerHTML = `<strong>${score}/100</strong>`;

  // AI sentiment
  const sent   = data.ai_sentiment || '';
  const reason = data.ai_reason    || '';
  if (sent) {
    $('aiSentimentRow').classList.remove('hidden');
    const badge = $('aiSentimentBadge');
    badge.textContent = sent;
    badge.className   = 'badge badge-' + sent.toLowerCase();
    $('aiSentimentReason').textContent = reason;
  }

  // Chartink Intraday Buy Setup (ADX & Volume Filter)
  const adx = db.adx_volume_setup || (data.technical_ctx && data.technical_ctx.adx_volume_setup) || {};
  if (adxSetupCard && adx.status && adx.status !== 'UNKNOWN') {
    adxSetupCard.classList.remove('hidden');
    adxStatusBadge.textContent = adx.status;
    const badgeCls = adx.status === 'PASSED' ? 'badge-bullish' : (adx.status === 'PARTIAL' ? 'badge-neutral' : 'badge-bearish');
    adxStatusBadge.className = 'badge ' + badgeCls;

    const vals = adx.values || {};
    adxEmaStatus.textContent = adx.ema_alignment || (vals.ema8 ? `Above EMA 8, 34, 50` : '—');
    adxVolStatus.textContent = adx.volume_vs_10wma || (vals.volume_multiple ? `${vals.volume_multiple}x 10-WMA` : (vals.last_volume ? `${vals.last_volume}` : '—'));
    adxDiStatus.textContent  = (adx.plus_di != null) ? `${adx.plus_di}` : ((vals.plus_di != null) ? `${vals.plus_di}` : '—');
    adxPivotStatus.textContent = adx.pivot_status || (vals.pivot ? `Above Pivot (₹${vals.pivot})` : '—');
    adxSummaryNotes.textContent = adx.notes || adx.summary || '';
  } else if (adxSetupCard) {
    adxSetupCard.classList.add('hidden');
  }

  // Post-analysis buttons
  $('postAnalysisBtns').classList.remove('hidden');
  hasScoreData = true;
  applyViewMode(currentViewMode);
}

/* ── Kite-Style Option Chain State & Helpers ─── */
window._optChainStrikesN = 5;
window._optChainShowGreeks = false;
window._optChainBasketMode = false;
window._optChainBasketLegs = [];

window.switchOptionChainInstrument = function(sym) {
  const clean = (sym || '').trim().toUpperCase();
  if (!clean) return;
  window._currentTicker = clean;
  if ($('tickerInput')) $('tickerInput').value = clean;
  if ($('optCustomTickerInput') && $('optCustomTickerInput').value.trim().toUpperCase() !== clean) {
    $('optCustomTickerInput').value = '';
  }
  loadOptionChain(clean);
};

window.toggleOptionChainScope = function() {
  window._optChainStrikesN = window._optChainStrikesN === 5 ? 15 : 5;
  const btn = $('btnToggleChainScope');
  if (btn) btn.textContent = window._optChainStrikesN === 5 ? '📏 ATM ± 5' : '📏 ATM ± 15 (All)';
  if ($('optScopeBadge')) $('optScopeBadge').textContent = window._optChainStrikesN === 5 ? 'ATM ± 5' : 'ATM ± 15';
  refreshOptionChainLive();
};

window.toggleOptionChainGreeks = function() {
  window._optChainShowGreeks = !window._optChainShowGreeks;
  const btn = $('btnToggleGreeks');
  if (btn) {
    btn.textContent = `ƒ(x) Greeks: ${window._optChainShowGreeks ? 'ON' : 'OFF'}`;
    btn.style.borderColor = window._optChainShowGreeks ? '#38bdf8' : '#334155';
    btn.style.color = window._optChainShowGreeks ? '#38bdf8' : '#cbd5e1';
  }
  if (window._lastOptionChainData) renderOptionChain(window._lastOptionChainData);
};

window.toggleOptionChainBasket = function() {
  window._optChainBasketMode = !window._optChainBasketMode;
  const btn = $('btnToggleBasket');
  const bar = $('optBasketBar');
  if (btn) {
    btn.textContent = `🧺 Basket: ${window._optChainBasketMode ? 'ON' : 'OFF'}`;
    btn.style.borderColor = window._optChainBasketMode ? '#10b981' : '#334155';
    btn.style.color = window._optChainBasketMode ? '#10b981' : '#cbd5e1';
  }
  if (bar) bar.classList.toggle('hidden', !window._optChainBasketMode);
};

window.clearOptionChainBasket = function() {
  window._optChainBasketLegs = [];
  renderOptionChainBasketBar();
};

function renderOptionChainBasketBar() {
  const box = $('optBasketLegs');
  if (!box) return;
  if (!window._optChainBasketLegs.length) {
    box.innerHTML = 'Basket empty — click ▲ BUY or ▼ SELL on any strike to add legs.';
    return;
  }
  box.innerHTML = window._optChainBasketLegs.map((l, idx) =>
    `<span style="padding:3px 8px;border-radius:6px;background:${l.txnType === 'BUY' ? 'rgba(16,185,129,0.2)' : 'rgba(244,63,94,0.2)'};border:1px solid ${l.txnType === 'BUY' ? '#10b981' : '#f43f5e'};font-weight:700;">`
    + `${l.txnType} ${l.tradingsymbol || (l.ticker + ' ' + l.strike + ' ' + l.optType)} (${l.lots}L)`
    + ` <button type="button" onclick="window._optChainBasketLegs.splice(${idx},1);renderOptionChainBasketBar();" style="background:none;border:none;color:inherit;cursor:pointer;margin-left:4px;">✕</button></span>`
  ).join('');
}

window.executeOptionChainBasket = async function() {
  if (!window._optChainBasketLegs.length) { alert('Basket is empty.'); return; }
  const accId = $('manualOptAccount')?.value || 'primary';
  if (!confirm(`Execute ${window._optChainBasketLegs.length} basket leg(s) on account "${accId}"?`)) return;
  for (const leg of window._optChainBasketLegs) {
    await fetch('/api/place_option_order', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({
        ticker: leg.ticker,
        option_type: leg.optType,
        strike: leg.strike,
        tradingsymbol: leg.tradingsymbol,
        expiry: leg.expiry,
        transaction_type: leg.txnType,
        lots: leg.lots,
        account_id: accId,
      }),
    }).then(r => r.json()).then(d => {
      addLog(d.ok ? `✓ Basket leg ${leg.txnType} ${leg.tradingsymbol} placed` : `✗ Basket leg failed: ${d.error}`, !d.ok);
    }).catch(e => addLog(`✗ Basket error: ${e.message}`, true));
  }
  window._optChainBasketLegs = [];
  renderOptionChainBasketBar();
};

window.scrollToAtmRow = function() {
  const row = document.querySelector('#optionChainTableBody tr.row-atm');
  if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

/* ── Option Chain renderer (Kite-style Stock & Index) ─ */
function renderOptionChain(chainData) {
  if (!chainData || !optionChainCard) return;
  hasOptionData = true;

  // Metadata
  const sym = chainData.ticker || '—';
  window._currentTicker = chainData.ticker || window._currentTicker;
  const instSel = $('optInstrumentSelect');
  if (instSel && Array.from(instSel.options).some(o => o.value === sym)) {
    instSel.value = sym;
  }
  renderMarketRegimeBanner(chainData.market_regime, sym);
  const dteText = chainData.dte_days != null ? ` · DTE: ${chainData.dte_days}d` : '';
  $('optionChainMeta').textContent = `${sym} (${chainData.exchange || 'NFO'}) · Spot: ₹${chainData.spot_price != null ? Number(chainData.spot_price).toFixed(2) : '—'} · ATM: ₹${chainData.atm_strike}${dteText}`;
  $('optExpiryBadge').textContent = `Expiry: ${chainData.nearest_expiry || '—'}`;
  const expSel = $('optExpirySelect');
  if (expSel) {
    const exps = (chainData.available_expiries && chainData.available_expiries.length)
      ? chainData.available_expiries
      : (chainData.nearest_expiry ? [chainData.nearest_expiry] : []);
    expSel.innerHTML = exps.map((e, idx) =>
      `<option value="${e}" ${e === chainData.nearest_expiry ? 'selected' : ''}>Exp: ${e}${idx === 0 && chainData.dte_days != null ? ` (${chainData.dte_days}d)` : (idx === 0 ? ' (Current)' : '')}</option>`
    ).join('');
  }
  $('optStepBadge').textContent = `Step: ₹${chainData.strike_interval || '—'}`;
  $('optAtmBadge').textContent = `ATM: ₹${chainData.atm_strike || '—'}`;

  // PCR Chip
  const pcr = chainData.pcr;
  $('optPcrVal').textContent = (pcr != null && isFinite(pcr)) ? pcr.toFixed(2) : '—';
  const pcrBias = chainData.oi_bias || 'NEUTRAL';
  const pcrBadge = $('optPcrBias');
  pcrBadge.textContent = pcrBias;
  pcrBadge.className = 'badge ' + (pcrBias === 'BULLISH' ? 'badge-bullish' : (pcrBias === 'BEARISH' ? 'badge-bearish' : 'badge-neutral'));
  $('optPcrSub').textContent = `Weighted: ${(chainData.weighted_pcr != null && isFinite(chainData.weighted_pcr)) ? chainData.weighted_pcr.toFixed(2) : '—'}`;

  // Also update top Argon KPI PCR Card
  const kpiPcr = $('kpiPcrVal');
  if (kpiPcr && pcr != null && isFinite(pcr)) {
    kpiPcr.textContent = pcr.toFixed(2);
  }
  const kpiBias = $('kpiPcrBias');
  if (kpiBias) {
    kpiBias.textContent = (pcr >= 1.0 ? '↑ ' : '↓ ') + pcrBias;
    kpiBias.className = 'argon-trend ' + (pcrBias === 'BULLISH' ? 'text-success' : (pcrBias === 'BEARISH' ? 'text-danger' : 'text-warning'));
  }
  const kpiW = $('kpiWalls');
  if (kpiW) {
    kpiW.textContent = (chainData.support_strike && chainData.resistance_strike)
      ? `Floor ₹${chainData.support_strike} · Ceil ₹${chainData.resistance_strike}`
      : (pcr >= 1.0 ? 'Put Writing Dominant' : 'Call Writing Dominant');
  }

  // Resistance Wall (Ceiling)
  $('optResStrike').textContent = chainData.resistance_strike ? `₹${chainData.resistance_strike} CE` : '—';
  $('optResOi').textContent = chainData.resistance_oi ? `OI: ${Number(chainData.resistance_oi).toLocaleString()}` : 'OI: —';

  // Support Wall (Floor)
  $('optSupStrike').textContent = chainData.support_strike ? `₹${chainData.support_strike} PE` : '—';
  $('optSupOi').textContent = chainData.support_oi ? `OI: ${Number(chainData.support_oi).toLocaleString()}` : 'OI: —';

  // ATM Straddle Net Premium
  $('optNetPremium').textContent = chainData.net_premium != null ? `₹${Number(chainData.net_premium).toFixed(2)}` : '—';
  const ceP = chainData.ce_premium != null ? `₹${Number(chainData.ce_premium).toFixed(2)}` : '—';
  const peP = chainData.pe_premium != null ? `₹${Number(chainData.pe_premium).toFixed(2)}` : '—';
  $('optPremiumsSplit').textContent = `CE: ${ceP} | PE: ${peP}`;
  $('optRequiredMove').textContent = chainData.required_move_both != null ? `Net Breakeven Move: ±₹${Number(chainData.required_move_both).toFixed(1)} pts` : 'Net Breakeven Move: —';

  // Directional Odds Meter
  const upProb = chainData.upside_probability != null ? chainData.upside_probability : 0.5;
  const dnProb = chainData.downside_probability != null ? chainData.downside_probability : 0.5;
  $('optProbText').textContent = `▲ Upside ${(upProb * 100).toFixed(0)}% | ${(dnProb * 100).toFixed(0)}% Downside ▼`;
  $('optProbUpBar').style.width = `${(upProb * 100).toFixed(1)}%`;
  $('optProbDownBar').style.width = `${(dnProb * 100).toFixed(1)}%`;

  // Kite Bottom Indicators Bar (PCR, Max Pain, ATM IV, IV Percentile)
  if ($('optKitePcr')) $('optKitePcr').textContent = (pcr != null && isFinite(pcr)) ? pcr.toFixed(2) : '—';
  if ($('optKiteMaxPain')) $('optKiteMaxPain').textContent = chainData.max_pain != null ? `₹${chainData.max_pain}` : '—';
  if ($('optKiteAtmIv')) $('optKiteAtmIv').textContent = chainData.atm_iv != null ? `${chainData.atm_iv}%` : '—';
  if (typeof renderCircularRingsAndSummary === 'function') renderCircularRingsAndSummary(chainData);
  if ($('optKiteIvPct')) $('optKiteIvPct').textContent = chainData.iv_percentile != null ? `${chainData.iv_percentile}%` : '—';

  // Option Chain Table with Kite OI Bars, Greeks & Buy/Sell
  window._lastOptionChainData = chainData;
  const thead = $('optionChainTableHead');
  const tbody = $('optionChainTableBody');
  const showGreeks = !!window._optChainShowGreeks;
  const colSpan = showGreeks ? 17 : 7;

  if (thead) {
    if (showGreeks) {
      thead.innerHTML = `
        <tr class="chain-header-top">
          <th colspan="8" class="th-calls">CALLS (CE)</th>
          <th class="th-strike">STRIKE</th>
          <th colspan="8" class="th-puts">PUTS (PE)</th>
        </tr>
        <tr class="chain-header-sub">
          <th class="th-calls">OI</th>
          <th class="th-calls">Vol</th>
          <th class="th-calls">IV%</th>
          <th class="th-calls">Δ</th>
          <th class="th-calls">Θ</th>
          <th class="th-calls">Γ</th>
          <th class="th-calls">ν</th>
          <th class="th-calls" style="min-width:100px;">LTP / CE</th>
          <th class="th-strike">Strike</th>
          <th class="th-puts" style="min-width:100px;">LTP / PE</th>
          <th class="th-puts">ν</th>
          <th class="th-puts">Γ</th>
          <th class="th-puts">Θ</th>
          <th class="th-puts">Δ</th>
          <th class="th-puts">IV%</th>
          <th class="th-puts">Vol</th>
          <th class="th-puts">OI</th>
        </tr>`;
    } else {
      thead.innerHTML = `
        <tr class="chain-header-top">
          <th colspan="3" class="th-calls">CALLS (CE)</th>
          <th class="th-strike">STRIKE</th>
          <th colspan="3" class="th-puts">PUTS (PE)</th>
        </tr>
        <tr class="chain-header-sub">
          <th class="th-calls">OI</th>
          <th class="th-calls">Vol</th>
          <th class="th-calls" style="min-width:100px;">LTP / BUY CE</th>
          <th class="th-strike">Strike</th>
          <th class="th-puts" style="min-width:100px;">LTP / BUY PE</th>
          <th class="th-puts">Vol</th>
          <th class="th-puts">OI</th>
        </tr>`;
    }
  }

  // Preserve selected account when re-rendering option chain
  const accSel = $('manualOptAccount');
  if (accSel && window._accountList && window._accountList.length) {
    _syncManualOptAccountSelector(window._accountList);
  }

  if (chainData.rows && chainData.rows.length) {
    const maxOi = Math.max(1, ...chainData.rows.map(r => Math.max((r.ce && r.ce.oi) || 0, (r.pe && r.pe.oi) || 0)));
    tbody.innerHTML = chainData.rows.map(r => {
      const isAtm = r.is_atm;
      const isRes = r.is_resistance;
      const isSup = r.is_support;
      let rowCls = '';
      if (isAtm) rowCls = 'row-atm';
      else if (isRes) rowCls = 'row-res';
      else if (isSup) rowCls = 'row-sup';

      let strikeLabel = `${r.strike}`;
      if (isAtm) strikeLabel += ` <span class="strike-atm-badge">ATM</span>`;
      if (isRes) strikeLabel += ` <span class="wall-tag wall-tag-res">RES</span>`;
      if (isSup) strikeLabel += ` <span class="wall-tag wall-tag-sup">SUP</span>`;

      const ceRawOi = (r.ce && r.ce.oi) ? Number(r.ce.oi) : 0;
      const peRawOi = (r.pe && r.pe.oi) ? Number(r.pe.oi) : 0;
      const ceOiPct = Math.min(100, Math.round((ceRawOi / maxOi) * 100));
      const peOiPct = Math.min(100, Math.round((peRawOi / maxOi) * 100));

      const ceOi  = ceRawOi ? ceRawOi.toLocaleString() : '0';
      const ceVol = (r.ce && r.ce.volume)  ? Number(r.ce.volume).toLocaleString() : '0';
      const ceLtpNum = (r.ce && r.ce.ltp != null) ? Number(r.ce.ltp) : null;
      const ceSym = r.ce ? (r.ce.tradingsymbol || r.ce.symbol || '') : '';
      const ceLtpDisp = ceLtpNum != null ? `₹${ceLtpNum.toFixed(2)}` : '—';

      const peOi  = peRawOi ? peRawOi.toLocaleString() : '0';
      const peVol = (r.pe && r.pe.volume)  ? Number(r.pe.volume).toLocaleString() : '0';
      const peLtpNum = (r.pe && r.pe.ltp != null) ? Number(r.pe.ltp) : null;
      const peSym = r.pe ? (r.pe.tradingsymbol || r.pe.symbol || '') : '';
      const peLtpDisp = peLtpNum != null ? `₹${peLtpNum.toFixed(2)}` : '—';

      const expiry = chainData.nearest_expiry || '';
      const ticker = chainData.ticker || '';

      const ceBuyData  = `'${ticker}','CE',${r.strike},'${ceSym}','${expiry}','BUY'`;
      const ceSellData = `'${ticker}','CE',${r.strike},'${ceSym}','${expiry}','SELL'`;
      const peBuyData  = `'${ticker}','PE',${r.strike},'${peSym}','${expiry}','BUY'`;
      const peSellData = `'${ticker}','PE',${r.strike},'${peSym}','${expiry}','SELL'`;

      const ceBuyBtn  = `<button class="opt-buy-btn" onclick="openManualOptModal(${ceBuyData})">▲ BUY</button>`;
      const ceSellBtn = `<button class="opt-sell-btn" onclick="openManualOptModal(${ceSellData})">▼ SELL</button>`;
      const peBuyBtn  = `<button class="opt-buy-btn" onclick="openManualOptModal(${peBuyData})">▲ BUY</button>`;
      const peSellBtn = `<button class="opt-sell-btn" onclick="openManualOptModal(${peSellData})">▼ SELL</button>`;

      const ceOiCell = `<td style="background:linear-gradient(to left, rgba(244,63,94,0.22) ${ceOiPct}%, transparent ${ceOiPct}%);">${ceOi}</td>`;
      const peOiCell = `<td style="background:linear-gradient(to right, rgba(16,185,129,0.22) ${peOiPct}%, transparent ${peOiPct}%);">${peOi}</td>`;

      const gCe = r.ce || {};
      const gPe = r.pe || {};
      const ceGreeksCells = showGreeks ? `
        <td>${gCe.iv != null ? gCe.iv + '%' : '—'}</td>
        <td>${gCe.delta != null ? gCe.delta : '—'}</td>
        <td>${gCe.theta != null ? gCe.theta : '—'}</td>
        <td>${gCe.gamma != null ? gCe.gamma : '—'}</td>
        <td>${gCe.vega != null ? gCe.vega : '—'}</td>` : '';
      const peGreeksCells = showGreeks ? `
        <td>${gPe.vega != null ? gPe.vega : '—'}</td>
        <td>${gPe.gamma != null ? gPe.gamma : '—'}</td>
        <td>${gPe.theta != null ? gPe.theta : '—'}</td>
        <td>${gPe.delta != null ? gPe.delta : '—'}</td>
        <td>${gPe.iv != null ? gPe.iv + '%' : '—'}</td>` : '';

      return `
        <tr class="${rowCls}">
          ${ceOiCell}
          <td>${ceVol}</td>
          ${ceGreeksCells}
          <td style="padding:4px 6px;">
            <div style="color:#86efac;font-weight:700;font-size:13px;">${ceLtpDisp}</div>
            <div style="display:flex;gap:3px;margin-top:3px;">${ceBuyBtn}${ceSellBtn}</div>
          </td>
          <td class="th-strike">${strikeLabel}</td>
          <td style="padding:4px 6px;">
            <div style="color:#fca5a5;font-weight:700;font-size:13px;">${peLtpDisp}</div>
            <div style="display:flex;gap:3px;margin-top:3px;">${peBuyBtn}${peSellBtn}</div>
          </td>
          ${peGreeksCells}
          <td>${peVol}</td>
          ${peOiCell}
        </tr>
      `;
    }).join('');
  } else {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="text-center muted">No options data available</td></tr>`;
  }

  applyViewMode(currentViewMode);
}

function loadOptionChain(ticker) {
  if (!ticker) return;
  if (optionChainCard) optionChainCard.classList.remove('hidden');
  const tbody = $('optionChainTableBody');
  if (tbody && !hasOptionData) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center muted">Loading live Kite option chain...</td></tr>';
  }
  const sn = window._optChainStrikesN || 5;
  fetch(`/api/option_chain?ticker=${encodeURIComponent(ticker)}&strikes_n=${sn}&force=1`)
    .then(r => r.json())
    .then(d => {
      if (d.ok && d.option_chain) {
        renderOptionChain(d.option_chain);
      } else if (tbody && !hasOptionData) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-center muted">${d.error || 'Option chain unavailable'}</td></tr>`;
      }
    })
    .catch(() => {});
}

/* ── Manual Option Order Panel ───────────────────────────────── */
// Called from account pills render to populate account selector without losing selection
function _syncManualOptAccountSelector(accounts) {
  window._accountList = accounts || [];
  const sel = $('manualOptAccount');
  if (!sel || !accounts || !accounts.length) return;
  const prev = window._selectedManualOptAccount || sel.value;
  const opts = [];
  if (accounts.length > 1) {
    opts.push(`<option value="all">⚡ Both Accounts (${accounts.map(a => a.label || a.id).join(' + ')})</option>`);
  }
  accounts.forEach(a => {
    opts.push(`<option value="${a.id}">${a.label || a.id}</option>`);
  });
  sel.innerHTML = opts.join('');
  if (prev && (prev === 'all' || accounts.some(a => a.id === prev))) {
    sel.value = prev;
    window._selectedManualOptAccount = prev;
  } else {
    window._selectedManualOptAccount = sel.value;
  }
}

// Refresh option chain live data
function refreshOptionChainLive() {
  const sym = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || '').trim();
  if (!sym) { alert('No ticker selected. Run analysis first.'); return; }
  const exp = ($('optExpirySelect') && $('optExpirySelect').value) ? `&expiry=${encodeURIComponent($('optExpirySelect').value)}` : '';
  const sn = window._optChainStrikesN || 5;
  fetch(`/api/option_chain?ticker=${encodeURIComponent(sym)}&strikes_n=${sn}&force=1${exp}`)
    .then(r => r.json())
    .then(d => { if (d.ok && d.option_chain) renderOptionChain(d.option_chain); })
    .catch(() => {});
}

// Auto-refresh live option chain strikes every 15s when card is visible
setInterval(() => {
  const card = $('optionChainCard');
  if (card && !card.classList.contains('hidden') && window._currentTicker) {
    refreshOptionChainLive();
  }
}, 15000);

window.changeOptionChainExpiry = function(expiryStr) {
  const sym = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || '').trim();
  if (!sym || !expiryStr) return;
  const sn = window._optChainStrikesN || 5;
  fetch(`/api/option_chain?ticker=${encodeURIComponent(sym)}&expiry=${encodeURIComponent(expiryStr)}&strikes_n=${sn}&force=1`)
    .then(r => r.json())
    .then(d => { if (d.ok && d.option_chain) renderOptionChain(d.option_chain); })
    .catch(() => {});
};

// Pending order state
let _pendingManualOpt = null;

function openManualOptModal(ticker, optType, strike, tradingsymbol, expiry, txnType) {
  const lots    = parseInt($('manualOptLots')?.value || '1', 10);
  if (window._optChainBasketMode) {
    window._optChainBasketLegs.push({ ticker, optType, strike, tradingsymbol, expiry, txnType, lots });
    renderOptionChainBasketBar();
    return;
  }
  const accId   = $('manualOptAccount')?.value || 'primary';
  const accLabel = $('manualOptAccount')?.selectedOptions?.[0]?.text || accId;

  // Determine lot size from chain data
  let lotSize = 1;
  const chain = window._lastOptionChainData;
  if (chain && chain.lot_size) lotSize = chain.lot_size;
  else if (chain && chain.rows && chain.rows.length) {
    // try to find from first row
    const r0 = chain.rows[0];
    if (r0.ce && r0.ce.lot_size) lotSize = r0.ce.lot_size;
    else if (r0.pe && r0.pe.lot_size) lotSize = r0.pe.lot_size;
  }
  const qty = lots * lotSize;

  // Live LTP
  let ltpStr = '—';
  if (chain && chain.rows) {
    const row = chain.rows.find(r => r.strike == strike);
    if (row) {
      const side = optType === 'CE' ? row.ce : row.pe;
      if (side && side.ltp != null) ltpStr = `₹${Number(side.ltp).toFixed(2)}`;
    }
  }

  _pendingManualOpt = { ticker, optType, strike, tradingsymbol, expiry, txnType, lots, lotSize, qty, accId };

  const color = txnType === 'BUY' ? '#22c55e' : '#ef4444';
  const icon  = txnType === 'BUY' ? '▲' : '▼';
  const $title = $('manualOptModalTitle');
  const $body  = $('manualOptModalBody');
  const $confirmBtn = $('manualOptConfirmBtn');
  if ($title) { $title.textContent = `${icon} ${txnType} ${optType} — ${strike}`; $title.style.color = color; }
  if ($body) {
    $body.innerHTML = `
      <table style="width:100%;border-collapse:collapse;">
        <tr><td style="color:#64748b;padding:3px 0;">Symbol</td><td style="color:#f1f5f9;font-weight:700;">${tradingsymbol || `${ticker}${expiry}${strike}${optType}`}</td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Strike / Type</td><td style="color:#f1f5f9;font-weight:700;">₹${strike} ${optType}</td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Expiry</td><td style="color:#f1f5f9;">${expiry || '—'}</td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Live LTP</td><td style="color:#fbbf24;font-weight:700;">${ltpStr}</td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Lots × Lot Size</td><td style="color:#f1f5f9;">${lots} × ${lotSize} = <strong>${qty} qty</strong></td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Account</td><td style="color:#f1f5f9;">${accLabel}</td></tr>
        <tr><td style="color:#64748b;padding:3px 0;">Order Type</td><td style="font-weight:800;color:${color};">${txnType} @ MARKET</td></tr>
      </table>
    `;
  }
  if ($confirmBtn) {
    $confirmBtn.disabled = false;
    $confirmBtn.textContent = `${icon} Confirm ${txnType}`;
    $confirmBtn.style.background = color;
  }

  const modal = $('manualOptModal');
  if (modal) { modal.style.display = 'flex'; }
}

function closeManualOptModal() {
  const modal = $('manualOptModal');
  if (modal) modal.style.display = 'none';
  const $btn = $('manualOptConfirmBtn');
  if ($btn) { $btn.disabled = false; $btn.textContent = 'Confirm Order'; }
  _pendingManualOpt = null;
}

async function confirmManualOptOrder() {
  if (!_pendingManualOpt) return;
  const p = _pendingManualOpt;
  const $btn = $('manualOptConfirmBtn');
  if ($btn) { $btn.disabled = true; $btn.textContent = '⏳ Placing...'; }

  try {
    const payload = {
      ticker:          p.ticker,
      option_type:     p.optType,
      strike:          p.strike,
      tradingsymbol:   p.tradingsymbol,
      expiry:          p.expiry,
      transaction_type: p.txnType,
      lots:            p.lots,
      quantity:        p.qty,
      account_id:      p.accId,
    };
    const res = await fetch('/api/option/manual_order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(r => r.json());

    closeManualOptModal();
    if (res.ok) {
      const orderInfo = res.result || {};
      const dryTag = orderInfo.dry_run ? ' [DRY RUN]' : '';
      if (Array.isArray(res.results) && res.results.length > 1) {
        const lines = res.results.map(r => r.ok ? `✅ ${r.label}: ${r.order_id}` : `❌ ${r.label}: ${r.error}`).join('\n');
        alert(`✅ Multi-Account Order Placed${dryTag}\n${p.txnType} ${p.qty} × ${p.tradingsymbol || p.ticker + ' ' + p.strike + p.optType}\n\n${lines}`);
      } else {
        alert(`✅ Order Placed${dryTag}\n${p.txnType} ${p.qty} × ${p.tradingsymbol || p.ticker + ' ' + p.strike + p.optType}\nOrder ID: ${res.order_id || orderInfo.order_id || 'N/A'}`);
      }
    } else {
      alert(`❌ Order Failed\n${res.error || 'Unknown error'}`);
    }
  } catch (e) {
    closeManualOptModal();
    alert(`❌ Network Error\n${e.message}`);
  } finally {
    if ($btn) { $btn.disabled = false; $btn.textContent = 'Confirm Order'; }
  }
}

function renderPositions(positions) {
  if (!positions.length) { positionsTable.innerHTML = ''; return; }
  positionsTable.innerHTML = positions.map(p =>
    `<div style="display:flex;justify-content:space-between;margin-top:4px">
       <span>${p.type} ${p.tradingsymbol}</span>
       <span>Entry:₹${(p.entry_price||0).toFixed(2)} LTP:₹${(p.ltp||0).toFixed(2)}
             P&L:<span class="${(p.pnl||0)>=0?'pnl-green':'pnl-red'}">₹${(p.pnl||0).toFixed(2)}</span>
       </span>
     </div>`
  ).join('');
}

/* ── Query Parameter & Selectable Futures ────── */
function checkUrlQueryParam() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('request_token') || params.get('status') === 'success') {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  const urlTicker = params.get('ticker') || params.get('symbol') || params.get('q');
  if (urlTicker) {
    tickerInput.value = urlTicker.trim().toUpperCase();
    pollLtp();
    loadSpotChart();
    if (params.get('analyze') === '1' || params.get('analyze') === 'true') {
      setTimeout(() => {
        if (!btnAnalyze.disabled) btnAnalyze.click();
      }, 800);
    }
  }
}

function updateUrlQueryParam(symbol) {
  if (!symbol) return;
  const url = new URL(window.location);
  url.searchParams.set('ticker', symbol.toUpperCase());
  window.history.replaceState({}, '', url);
}

let activeDropdownIndex = -1;
let debounceTimer = null;

function fetchAndShowFutures(query = '') {
  fetch(`/api/futures_symbols?q=${encodeURIComponent(query)}`)
    .then(r => r.json())
    .then(d => {
      const syms = (d.ok && d.symbols) ? d.symbols : [];
      const contracts = (d.ok && d.contracts) ? d.contracts : [];
      if (!syms.length && !contracts.length) {
        tickerDropdown.innerHTML = '<div class="ticker-dropdown-item"><span class="muted">No matching futures or contracts</span></div>';
        tickerDropdown.classList.remove('hidden');
        return;
      }
      activeDropdownIndex = -1;
      const symHtml = syms.slice(0, 10).map((s, idx) => `
        <div class="ticker-dropdown-item" data-index="${idx}" data-symbol="${s.symbol}">
          <div>
            <span class="ticker-item-symbol">${s.symbol}</span>
            <span class="ticker-item-sub"> · Lot: ${s.lot_size || '—'}</span>
          </div>
          <span class="ticker-item-sub">${s.tradingsymbol || (s.expiry ? 'Exp: ' + s.expiry : '')}</span>
        </div>
      `).join('');
      const contractHtml = contracts.slice(0, 15).map((c, idx) => {
        const ltpStr = c.ltp != null ? `₹${Number(c.ltp).toFixed(2)}` : '—';
        const oiStr = c.oi != null ? `OI: ${Number(c.oi).toLocaleString('en-IN')}` : '';
        return `
        <div class="ticker-dropdown-item" data-index="${syms.length + idx}" data-symbol="${c.name}" data-contract="${c.tradingsymbol}" data-strike="${c.strike || ''}" data-opttype="${c.instrument_type || ''}">
          <div>
            <span class="ticker-item-symbol">${c.tradingsymbol}</span>
            <span class="ticker-item-sub"> · ${c.segment || c.exchange} · Lot: ${c.lot_size || '—'}</span>
          </div>
          <span class="ticker-item-sub" style="color:#10b981;font-weight:700;">${ltpStr}${oiStr ? ' · ' + oiStr : ''}</span>
        </div>`;
      }).join('');
      tickerDropdown.innerHTML = symHtml + contractHtml;
      tickerDropdown.classList.remove('hidden');

      tickerDropdown.querySelectorAll('.ticker-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
          const sym = item.getAttribute('data-symbol');
          const contract = item.getAttribute('data-contract');
          if (contract) {
            addLog(`📌 Contract stored for Quote/WS: ${contract}`);
            if (sym) selectTicker(sym);
            if (typeof loadOptionChain === 'function' && sym) loadOptionChain(sym);
          } else if (sym) {
            selectTicker(sym);
          }
        });
      });
    })
    .catch(() => {});
}

function selectTicker(symbol) {
  const sym = symbol.toUpperCase();
  tickerInput.value = sym;
  tickerDropdown.classList.add('hidden');
  updateUrlQueryParam(sym);

  // Immediately reflect selected stock in UI
  if (livePriceTicker) livePriceTicker.textContent = sym;
  if ($('chartTicker')) $('chartTicker').textContent = sym;
  $('scoreTicker').textContent = sym;
  $('scoreCompany').textContent = 'Selected — click Analyze to evaluate';

  // Persist ticker to server settings immediately so engine uses it
  fetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ ticker: sym }),
  }).catch(() => {});

  pollLtp();
  loadSpotChart();
  loadOptionChain(sym);
}

tickerInput.addEventListener('input', () => {
  clearTimeout(debounceTimer);
  const q = tickerInput.value.trim();
  if (q) updateUrlQueryParam(q);
  debounceTimer = setTimeout(() => fetchAndShowFutures(q), 120);
});

tickerInput.addEventListener('focus', () => {
  fetchAndShowFutures(tickerInput.value.trim());
});

tickerInput.addEventListener('keydown', e => {
  const items = tickerDropdown.querySelectorAll('.ticker-dropdown-item');
  if (tickerDropdown.classList.contains('hidden') || !items.length) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!btnAnalyze.disabled) btnAnalyze.click();
    }
    return;
  }

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    activeDropdownIndex = (activeDropdownIndex + 1) % items.length;
    highlightItem(items);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    activeDropdownIndex = (activeDropdownIndex - 1 + items.length) % items.length;
    highlightItem(items);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (activeDropdownIndex >= 0 && items[activeDropdownIndex]) {
      items[activeDropdownIndex].click();
    } else {
      tickerDropdown.classList.add('hidden');
      if (!btnAnalyze.disabled) btnAnalyze.click();
    }
  } else if (e.key === 'Escape') {
    tickerDropdown.classList.add('hidden');
  }
});

function highlightItem(items) {
  items.forEach((it, idx) => {
    it.classList.toggle('active', idx === activeDropdownIndex);
    if (idx === activeDropdownIndex) it.scrollIntoView({ block: 'nearest' });
  });
}

document.addEventListener('click', e => {
  if (!e.target.closest('#tickerSearchContainer')) {
    tickerDropdown.classList.add('hidden');
  }
});

// Quick select pills
document.querySelectorAll('.ticker-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    const sym = pill.getAttribute('data-symbol');
    if (sym) selectTicker(sym);
  });
});

/* ── Analyze button ──────────────────────────── */
btnAnalyze.addEventListener('click', () => {
  const ticker = tickerInput.value.trim().toUpperCase();
  if (!ticker) { alert('Enter a ticker symbol'); return; }
  updateUrlQueryParam(ticker);

  // Immediately reflect active ticker in scorecard header and chart
  $('scoreTicker').textContent = ticker;
  $('scoreCompany').textContent = 'Analyzing...';
  if ($('chartTicker')) $('chartTicker').textContent = ticker;
  if (livePriceTicker) livePriceTicker.textContent = ticker;

  // Persist ticker to settings immediately
  fetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ticker}),
  }).catch(() => {});

  // Fetch chart, LTP, and Kite Option Chain for this ticker immediately
  pollLtp();
  loadSpotChart();
  loadOptionChain(ticker);

  progressMsg.textContent = 'Phase 1: Discovery…';
  fetch('/api/analyze', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ticker}),
  }).then(r => r.json()).then(d => {
    if (!d.ok) addLog(`✗ Analyze error: ${d.error}`, true);
  });
});

/* ── Execute button ──────────────────────────── */
btnExecute.addEventListener('click', () => {
  if (!confirm('Execute a REAL futures trade based on the analysis? Make sure you have reviewed the report.')) return;
  const ticker = tickerInput.value.trim().toUpperCase();
  fetch('/api/execute', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ticker}),
  }).then(r => r.json()).then(d => {
    if (!d.ok) addLog(`✗ Execute error: ${d.error}`, true);
  });
});

/* ── Stop button ─────────────────────────────── */
btnStop.addEventListener('click', () => {
  btnStop.disabled = true;
  fetch('/api/stop', {method: 'POST'}).then(r => r.json()).then(d => {
    if (!d.ok) {
      addLog(`✗ Stop error: ${d.error}`, true);
      btnStop.disabled = false;
    } else {
      addLog(`■ ${d.message || 'Stop signal sent'}`);
    }
  }).catch(err => {
    btnStop.disabled = false;
  });
});

/* ── Login ───────────────────────────────────── */
btnLogin.addEventListener('click', () => {
  if (isLoggedIn) {
    if (!confirm('You are currently connected to Kite. Do you want to re-authenticate / login again?')) {
      return;
    }
  }
  addLog('Initiating Kite login...');
  fetch('/api/login', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({force: true})
  }).then(r => r.json()).then(d => {
    if (!d.ok) {
      addLog(`✗ Login error: ${d.error}`, true);
    } else if (d.login_url) {
      addLog(d.message || 'Redirecting to Kite login...');
      window.location.href = d.login_url;
    }
  }).catch(err => {
    addLog(`✗ Login request failed: ${err.message}`, true);
  });
});

// Auto-sync login status whenever user focuses or switches back to this window
window.addEventListener('focus', () => {
  if (!isLoggedIn) {
    fetch('/api/status').then(r => r.json()).then(d => {
      if (d.logged_in) {
        setLoggedIn(true, d.user_name);
        addLog(`✓ Kite login active ${d.user_name ? '(' + d.user_name + ')' : ''}`);
        loadSpotChart();
        loadReports();
      }
    }).catch(() => {});
  }
});

btnManualLogin.addEventListener('click', () => {
  const token_input = $('manualTokenInput').value.trim();
  if (!token_input) {
    addLog('✗ Please enter a request_token or redirect URL', true);
    return;
  }
  addLog('Submitting manual token...');
  btnManualLogin.disabled = true;
  fetch('/api/login/manual', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({token_input}),
  }).then(r => r.json()).then(d => {
    btnManualLogin.disabled = false;
    if (!d.ok) {
      addLog(`✗ Manual login failed: ${d.error}`, true);
    } else {
      addLog(`✓ ${d.message || 'Manual login successful'}`);
      setLoggedIn(true);
      $('manualTokenInput').value = '';
      loadSpotChart();
      loadReports();
    }
  }).catch(err => {
    btnManualLogin.disabled = false;
    addLog(`✗ Manual login request error: ${err.message}`, true);
  });
});

/* ── Manual override (guarded if removed) ────── */
if (btnLong) btnLong.addEventListener('click', () => {
  if (!confirm('Enter a LONG futures position manually (skips analysis)?')) return;
  fetch('/api/manual_trade', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({direction: 'LONG'}),
  }).then(r => r.json()).then(d => {
    if (!d.ok) addLog(`✗ Manual LONG error: ${d.error}`, true);
  });
});

if (btnShort) btnShort.addEventListener('click', () => {
  if (!confirm('Enter a SHORT futures position manually (skips analysis)?')) return;
  fetch('/api/manual_trade', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({direction: 'SHORT'}),
  }).then(r => r.json()).then(d => {
    if (!d.ok) addLog(`✗ Manual SHORT error: ${d.error}`, true);
  });
});

/* ── Mode toggle (button type) ───────────────── */
window.setTradingMode = function(live) {
  if (live && !confirm('Switch to LIVE mode? Real orders will be placed.')) {
    return;
  }
  fetch('/api/mode', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({live}),
  }).then(r => r.json()).then(d => {
    if (d.ok) {
      if (modeToggle) modeToggle.checked = live;
      if (modeLabel) modeLabel.textContent = live ? 'Live Orders' : 'Dry Run';
      if (modeTag) {
        modeTag.className  = 'mode-tag ' + (live ? 'mode-live' : 'mode-dry');
        modeTag.textContent = live ? 'LIVE' : 'DRY RUN';
      }
      const btnDry = $('btnModeDry');
      const btnLive = $('btnModeLive');
      if (btnDry) btnDry.className = `btn btn-sm ${!live ? 'btn-primary' : 'btn-secondary'}`;
      if (btnLive) btnLive.className = `btn btn-sm ${live ? 'btn-danger' : 'btn-secondary'}`;
    }
  });
};

if (modeToggle) modeToggle.addEventListener('change', () => {
  window.setTradingMode(modeToggle.checked);
});

/* ── Settings Panel Toggle / Close ───────────── */
const mainLayout = document.querySelector('.main-layout');
const settingsPanelEl = $('settingsPanel');
const btnTopSettings = $('btnTopSettings');
const btnCloseSettings = $('btnCloseSettings');
const settingsToggleBtn = $('settingsToggle');

function openSettingsPanel() {
  if (mainLayout) mainLayout.classList.remove('settings-closed');
}

function closeSettingsPanel() {
  if (mainLayout) mainLayout.classList.add('settings-closed');
}

function toggleSettingsPanel() {
  if (mainLayout) {
    if (mainLayout.classList.contains('settings-closed')) {
      openSettingsPanel();
    } else {
      closeSettingsPanel();
    }
  }
}

if (btnTopSettings) btnTopSettings.addEventListener('click', toggleSettingsPanel);
if (btnCloseSettings) btnCloseSettings.addEventListener('click', closeSettingsPanel);
if (settingsToggleBtn) settingsToggleBtn.addEventListener('click', toggleSettingsPanel);

/* ── Settings form ───────────────────────────── */
$('settingsForm').addEventListener('submit', e => {
  e.preventDefault();
  const formData = new FormData(e.target);
  const payload = {};
  for (const [k, v] of formData.entries()) {
    if (k === 'sl_enabled' || k === 'target_enabled' || k === 'time_exit_enabled') {
      payload[k] = true;
    } else {
      payload[k] = v;
    }
  }
  // checkboxes that are unchecked won't appear in FormData
  ['sl_enabled','target_enabled','time_exit_enabled'].forEach(f => {
    if (!(f in payload)) payload[f] = false;
  });
  fetch('/api/settings', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify(payload),
  }).then(r => r.json()).then(d => {
    if (d.ok) {
      $('settingsSaved').classList.remove('hidden');
      addLog('Settings saved successfully', 'info');
      // Automatically close settings panel once saved
      setTimeout(() => {
        $('settingsSaved').classList.add('hidden');
        closeSettingsPanel();
      }, 500);
    }
  });
});

// Show/hide provider sections
aiProviderSelect.addEventListener('change', () => {
  const isGemini = aiProviderSelect.value === 'gemini';
  $('geminiSection').classList.toggle('hidden', !isGemini);
  $('geminiModelGroup').classList.toggle('hidden', !isGemini);
  $('claudeSection').classList.toggle('hidden', isGemini);
});
// Initial state
aiProviderSelect.dispatchEvent(new Event('change'));

/* ── LTP poller ──────────────────────────────── */
function startLtpPoller() {
  if (ltpPollerId) return;
  ltpPollerId = setInterval(pollLtp, 1500);
  pollLtp();
}
function stopLtpPoller() {
  clearInterval(ltpPollerId);
  ltpPollerId = null;
}
function pollLtp() {
  const sym = (tickerInput.value || '').trim().toUpperCase() || 'RELIANCE';
  fetch(`/api/spot_ltp?ticker=${encodeURIComponent(sym)}`).then(r => r.json()).then(d => {
    if (d.ok) {
      if (livePriceBox) livePriceBox.textContent    = `₹${d.ltp.toFixed(2)}`;
      if (livePriceTicker) livePriceTicker.textContent = d.spot_symbol || d.ticker;

      // ── KPI Card 1: TOTAL SPOT / FUTURES ──────────────────────
      const kpiSpot = $('kpiSpotLtp');
      if (kpiSpot) kpiSpot.textContent = `₹${d.ltp.toFixed(2)}`;

      // Real % change from prev close
      const kpiTrend = $('kpiLtpTrend');
      const kpiSub   = $('kpiFutLtp');
      if (kpiTrend && d.change_pct != null) {
        const pct    = d.change_pct;
        const absChg = d.change_abs != null ? d.change_abs : 0;
        const isUp   = pct >= 0;
        const arrow  = isUp ? '↑' : '↓';
        const cls    = isUp ? 'argon-trend text-success' : 'argon-trend text-danger';
        kpiTrend.className   = cls;
        kpiTrend.textContent = `${arrow} ${Math.abs(pct).toFixed(2)}%`;
      }
      if (kpiSub) {
        kpiSub.textContent = `${d.spot_symbol || sym} Live`;
      }
    }
  }).catch(() => {});
}

/* ── Chart backfill ──────────────────────────── */
function loadSpotChart(symOverride) {
  const sym = (symOverride || (tickerInput ? tickerInput.value : '') || '').trim().toUpperCase() || 'RELIANCE';
  if ($('chartTicker')) $('chartTicker').textContent = sym;
  if (!candleSeries) return;
  fetch(`/api/spot_chart?ticker=${encodeURIComponent(sym)}`).then(r => r.json()).then(d => {
    if (d.ok && candleSeries) {
      if (d.candles && d.candles.length) {
        candleSeries.setData(d.candles);
      } else {
        candleSeries.setData([]);
      }
      if ($('chartTicker')) $('chartTicker').textContent = d.spot_symbol || d.ticker || sym;
    }
  }).catch(() => {});
}

/* ── Reports ─────────────────────────────────── */
function loadReports() {
  if (!reportsList) return;
  fetch('/api/reports').then(r => r.json()).then(d => {
    if (!reportsList) return;
    if (!d.ok || !d.reports.length) {
      reportsList.innerHTML = '<p class="muted">No reports yet — run an analysis first.</p>';
      return;
    }
    reportsList.innerHTML = d.reports.map(r => `
      <div class="report-item" onclick="openReport('${r.filename}', '${r.ticker}')">
        <span class="report-ticker">${r.ticker}</span>
        <span class="report-meta">${r.modified} · ${(r.size/1024).toFixed(1)} KB</span>
      </div>
    `).join('');
  }).catch(() => {});
}

function openReport(filename, ticker) {
  if (!reportViewer) return;
  fetch(`/api/reports/${encodeURIComponent(filename)}`)
    .then(r => r.text())
    .then(text => {
      if (reportViewerTitle) reportViewerTitle.textContent = `TRADE-ANALYSIS-${ticker}.md`;
      if (reportViewerContent) reportViewerContent.textContent = text;
      reportViewer.classList.remove('hidden');
      reportViewer.scrollIntoView({behavior: 'smooth'});
    });
}

if (btnCloseReport) btnCloseReport.addEventListener('click', () => reportViewer && reportViewer.classList.add('hidden'));
if (btnRefreshRpts) btnRefreshRpts.addEventListener('click', loadReports);

/* ═══════════════════════════════════════════════
   DUAL SCANNER — UI Logic
═══════════════════════════════════════════════ */

// ── DOM refs ───────────────────────────────────
const btnScannerStart   = $('btnScannerStart');
const btnScannerStop    = $('btnScannerStop');
const scannerDot        = $('scannerDot');
const scannerStatusLbl  = $('scannerStatus');
const scannerSymCount   = $('scannerSymCount');
const scannerSignalsCard = $('scannerSignalsCard');
const scannerSignalsTbody = $('scannerSignalsTbody');
const scannerSignalCount  = $('scannerSignalCount');
const btnClearSignals   = $('btnClearSignals');
const btnQuickStartEF   = $('btnQuickStartEF');
const btnVoiceToggle    = $('btnVoiceToggle');
const scannerAllFnoChk  = $('scannerAllFno');
const scannerCustomSymDiv = $('scannerCustomSymDiv');

// Toggle custom symbol input visibility
if (scannerAllFnoChk) {
  scannerAllFnoChk.addEventListener('change', () => {
    scannerCustomSymDiv.classList.toggle('hidden', scannerAllFnoChk.checked);
  });
}

// Popup refs
const popupOverlay      = $('scannerPopupOverlay');
const popupEl           = $('scannerPopup');
const popupHeader       = $('scannerPopupHeader');
const popupTitle        = $('scannerPopupTitle');
const popupQueueBadge   = $('scannerPopupQueueBadge');
const popSymbol         = $('popSymbol');
const popFutures        = $('popFutures');
const popExpiry         = $('popExpiry');
const popTime           = $('popTime');
const popSpot           = $('popSpot');
const popFutLtp         = $('popFutLtp');
const popAtmBlock       = $('popAtmBlock');
const popAtmTitle       = $('popAtmTitle');
const popAtmSym         = $('popAtmSym');
const popAtmStrike      = $('popAtmStrike');
const popAtmExpiry      = $('popAtmExpiry');
const popAtmLtp         = $('popAtmLtp');
const popAtmLot         = $('popAtmLot');
const popConditions     = $('popConditions');
const popConditionsList = $('popConditionsList');
const popBtnTrade       = $('popBtnTrade');
const popBtnDetails     = $('popBtnDetails');
const popBtnDismiss     = $('popBtnDismiss');
const popBtnCloseIcon   = $('popBtnCloseIcon');
const popTradeConfirm   = $('popTradeConfirm');
const popTradeDetails   = $('popTradeDetails');
const popBtnConfirmOrder = $('popBtnConfirmOrder');
const popBtnCancelConfirm = $('popBtnCancelConfirm');
const popTradeModeBadge = $('popTradeModeBadge');
const popOrderLots      = $('popOrderLots');
const popOrderQtyVal    = $('popOrderQtyVal');
const popOrderFeedback  = $('popOrderFeedback');
const popOrderProduct   = $('popOrderProduct');
const popDetailedValues = $('popDetailedValues');

// ── State ──────────────────────────────────────
let _scannerRunning = false;
let _scannerSignals = [];   // all signals this session
let _popupQueue     = [];   // queued signals to show
let _currentPopupSig = null;

// ── Scanner status helpers ─────────────────────
function setScannerRunning(running, symCount, allFno) {
  _scannerRunning = running;
  if (running) {
    scannerDot.style.background = '#22c55e';
    const label = allFno
      ? `Running — All FNO (${symCount || '~90+'} symbols)`
      : `Running — ${symCount || '?'} symbol${symCount !== 1 ? 's' : ''}`;
    scannerStatusLbl.textContent = label;
    if (scannerSymCount) scannerSymCount.textContent = '';
    btnScannerStart.textContent = '🔄 Update Scanner';
    btnScannerStart.disabled = false;
    btnScannerStop.disabled  = false;
    scannerSignalsCard.classList.remove('hidden');
    const kpiScan = $('kpiScannerVal');
    if (kpiScan) kpiScan.textContent = 'SCANNING';
  } else {
    scannerDot.style.background = '#6b7280';
    scannerStatusLbl.textContent = 'Stopped';
    if (scannerSymCount) scannerSymCount.textContent = '';
    btnScannerStart.textContent = '▶ Start Scanner';
    btnScannerStart.disabled = false;
    btnScannerStop.disabled  = true;
    const kpiScan = $('kpiScannerVal');
    if (kpiScan) kpiScan.textContent = 'STOPPED';
  }
}

// ── Start / Stop buttons ───────────────────────
btnScannerStart.addEventListener('click', () => {
  const allFno    = scannerAllFnoChk ? scannerAllFnoChk.checked : true;
  const enabledA  = $('scannerToggleA') ? $('scannerToggleA').checked : false;
  const enabledB  = $('scannerToggleB') ? $('scannerToggleB').checked : false;
  const enabledC  = $('scannerToggleC') ? $('scannerToggleC').checked : false;
  const enabledD  = $('scannerToggleD') ? $('scannerToggleD').checked : false;
  const enabledE  = $('scannerToggleE') ? $('scannerToggleE').checked : true;
  const enabledF  = $('scannerToggleF') ? $('scannerToggleF').checked : false;
  const enabledG  = $('scannerToggleG') ? $('scannerToggleG').checked : true;

  let payload = { enabled_a: enabledA, enabled_b: enabledB, enabled_c: enabledC, enabled_d: enabledD, enabled_e: enabledE, enabled_f: enabledF, enabled_g: enabledG };
  if (allFno) {
    payload.all_fno = true;
  } else {
    const symbols = ($('scannerSymbols') ? $('scannerSymbols').value || '' : '')
      .split(',').map(s => s.trim()).filter(Boolean);
    payload.symbols = symbols;
  }

  fetch('/api/scanner/start', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  })
    .then(r => r.json())
    .then(d => {
      if (!d.ok) { addLog('Scanner start failed: ' + d.error, 'error'); return; }
      setScannerRunning(true, null, d.all_fno);
      scannerSignalsCard.classList.remove('hidden');
      const modeLabel = d.all_fno ? 'All FNO universe' : 'custom symbols';
      addLog(`[scanner] Scanner started / updated — scanning ${modeLabel}`, 'info');
      refreshSustainedBreakoutDashboard();
      refreshGtiDashboard();
    });
});

// Dedicated Quick Start E & F Button (Always clickable!)
if (btnQuickStartEF) {
  btnQuickStartEF.addEventListener('click', () => {
    if ($('scannerToggleE')) $('scannerToggleE').checked = true;
    if ($('scannerToggleF')) $('scannerToggleF').checked = true;
    if ($('scannerToggleG')) $('scannerToggleG').checked = true;
    if (scannerAllFnoChk) scannerAllFnoChk.checked = true;
    if (scannerCustomSymDiv) scannerCustomSymDiv.classList.add('hidden');

    btnQuickStartEF.disabled = true;
    btnQuickStartEF.textContent = '⏳ Starting E, F & G...';

    const payload = {
      all_fno: true,
      enabled_a: $('scannerToggleA') ? $('scannerToggleA').checked : false,
      enabled_b: $('scannerToggleB') ? $('scannerToggleB').checked : false,
      enabled_c: $('scannerToggleC') ? $('scannerToggleC').checked : false,
      enabled_d: $('scannerToggleD') ? $('scannerToggleD').checked : false,
      enabled_e: true,
      enabled_f: true,
      enabled_g: true,
    };

    fetch('/api/scanner/start', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    })
      .then(r => r.json())
      .then(d => {
        btnQuickStartEF.disabled = false;
        btnQuickStartEF.textContent = '⚡ Start Dual Scanner (E & F)';
        if (!d.ok) { addLog('Scanner start failed: ' + d.error, 'error'); return; }
        setScannerRunning(true, null, true);
        scannerSignalsCard.classList.remove('hidden');
        addLog(`[scanner] ⚡ Dual Scanner started with Strategy E & F on All FNO Universe!`, 'info');
        refreshSustainedBreakoutDashboard();
      })
      .catch(() => {
        btnQuickStartEF.disabled = false;
        btnQuickStartEF.textContent = '⚡ Start Dual Scanner (E & F)';
      });
  });
}

btnScannerStop.addEventListener('click', () => {
  fetch('/api/scanner/stop', { method: 'POST' })
    .then(r => r.json())
    .then(d => {
      if (!d.ok) { addLog('Scanner stop failed: ' + d.error, 'error'); return; }
      setScannerRunning(false);
      addLog('[scanner] Scanner stopped', 'info');
    });
});

// ── Clear signals ──────────────────────────────
btnClearSignals.addEventListener('click', () => {
  _scannerSignals = [];
  scannerSignalsTbody.innerHTML =
    '<tr><td colspan="8" class="text-center muted">Cleared — scanner still running...</td></tr>';
  scannerSignalCount.textContent = '0 signals';
  fetch('/api/scanner/clear', { method: 'POST' }).catch(() => {});
});

// ── Alert audio chime (Web Audio API) ─────────
function _playAlertSound(isBull) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isBull ? 880 : 440, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(isBull ? 1320 : 330, ctx.currentTime + 0.28);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.28);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
  } catch (e) {}
}

// ── Voice Alert Announcement (Web Speech API) ──────────────────
let _voiceEnabled = true;
let _voices = [];
function _loadVoices() {
  if ('speechSynthesis' in window) {
    _voices = window.speechSynthesis.getVoices();
  }
}
if ('speechSynthesis' in window) {
  _loadVoices();
  window.speechSynthesis.onvoiceschanged = _loadVoices;
}

if (btnVoiceToggle) {
  btnVoiceToggle.addEventListener('click', () => {
    _voiceEnabled = !_voiceEnabled;
    btnVoiceToggle.textContent = _voiceEnabled ? '🔊 Voice: ON' : '🔇 Voice: OFF';
    btnVoiceToggle.className = 'btn btn-sm ' + (_voiceEnabled ? 'btn-secondary' : 'btn-danger');
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      if (_voiceEnabled) {
        const testUtter = new SpeechSynthesisUtterance('Voice alerts enabled');
        testUtter.rate = 1.05;
        setTimeout(() => window.speechSynthesis.speak(testUtter), 40);
      }
    }
  });
}

let _lastSpokenSigKey = '';
let _lastSpokenSigAt = 0;

function speakSignal(sig) {
  if (!_voiceEnabled || !('speechSynthesis' in window) || !sig) return;
  try {
    // Deduplicate rapid double-calls (e.g. socket.on + _showPopup within 2s)
    const sigKey = `${sig.id || ''}_${sig.symbol || ''}_${sig.direction || ''}`;
    const nowMs = Date.now();
    if (sigKey === _lastSpokenSigKey && (nowMs - _lastSpokenSigAt) < 2500) {
      return;
    }
    _lastSpokenSigKey = sigKey;
    _lastSpokenSigAt = nowMs;

    const isBull = sig.direction === 'BULLISH' || sig.direction === 'BUY_CALL' || sig.direction === 'LONG';
    const sym = sig.symbol || 'Stock';
    const action = isBull ? 'Confirmed Buy' : 'Confirmed Sell';
    const stratName = sig.strategy_id === 'E' ? 'Smart Money' : (sig.strategy_id === 'F' ? 'Breakout' : (sig.strategy_id === 'G' ? 'G T I' : (sig.strategy_name || '')));

    const text = `${action} ${sym}! ${stratName}`;
    const utterance = new SpeechSynthesisUtterance(text);

    if (_voices.length === 0) _loadVoices();
    const voices = _voices || [];

    if (isBull) {
      // Distinct Female / bright voice for BUY
      const femaleVoice = voices.find(v => /female|zira|samantha|karen|victoria|google.*female/i.test(v.name))
                       || voices.find(v => /en[-_]US|en[-_]GB/i.test(v.lang))
                       || voices[0];
      if (femaleVoice) utterance.voice = femaleVoice;
      utterance.pitch = 1.25;
      utterance.rate = 1.05;
    } else {
      // Distinct Male / deeper voice for SELL
      const maleVoice = voices.find(v => /male|david|george|alex|daniel|google.*male/i.test(v.name))
                     || voices.slice().reverse().find(v => /en[-_]US|en[-_]GB/i.test(v.lang))
                     || voices[1] || voices[0];
      if (maleVoice) utterance.voice = maleVoice;
      utterance.pitch = 0.75;
      utterance.rate = 0.98;
    }

    // Avoid Chrome SpeechSynthesis drop bug when cancel() and speak() run in same tick
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
      setTimeout(() => {
        try { window.speechSynthesis.speak(utterance); } catch (e) {}
      }, 60);
    } else {
      window.speechSynthesis.speak(utterance);
    }
  } catch (err) {
    console.warn('[speech] voice synthesis error:', err);
  }
}

// ── Socket events ──────────────────────────────
socket.on('scanner_signal', sig => {
  _scannerSignals.push(sig);
  _renderSignalRow(sig);
  _playAlertSound(sig.direction === 'BULLISH');
  speakSignal(sig);
  _queuePopup(sig);
  addLog(`[scanner] 🔔 ${sig.direction} signal: ${sig.symbol} (${sig.strategy_name})`, 'info');
});

socket.on('scanner_signal_reversed', data => {
  const sym = data.symbol;
  const oldDir = data.old_direction;
  const stratId = data.strategy_id;

  // Clear reversed rows from the signals table
  const rows = scannerSignalsTbody.querySelectorAll(`tr[data-symbol="${sym}"]`);
  rows.forEach(r => {
    if (oldDir === 'ALL' || r.dataset.dir === oldDir) {
      if (!stratId || r.dataset.stratId === stratId) {
        r.remove();
      }
    }
  });

  // Filter out reversed signals from memory
  _scannerSignals = _scannerSignals.filter(s => {
    const mSym = s.symbol === sym;
    const mDir = (oldDir === 'ALL' || s.direction === oldDir);
    const mStrat = (!stratId || s.strategy_id === stratId);
    return !(mSym && mDir && mStrat);
  });

  if (scannerSignalCount) {
    scannerSignalCount.textContent = `${_scannerSignals.length} signal${_scannerSignals.length !== 1 ? 's' : ''}`;
  }
  addLog(`[scanner] 🔄 Signal reversed for ${sym} (${oldDir} → ${data.new_direction}). Cleared from active list.`, 'info');
});

socket.on('scanner_status', d => {
  setScannerRunning(d.running, d.symbol_count, d.all_fno);
});

// ── Signal table renderer ──────────────────────
function _fmtTime(ts) {
  const fmtOpts = { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' };
  if (!ts || ts === 'None' || ts === 'null' || ts === 'undefined') {
    return new Date().toLocaleTimeString('en-IN', fmtOpts);
  }
  try {
    let parsedInput = ts;
    if (typeof ts === 'number') {
      parsedInput = ts < 1e12 ? ts * 1000 : ts;
    } else if (typeof ts === 'string') {
      const trimmed = ts.trim();
      if (/^\d{9,10}(\.\d+)?$/.test(trimmed)) {
        parsedInput = Number(trimmed) * 1000;
      } else if (/^\d{12,13}$/.test(trimmed)) {
        parsedInput = Number(trimmed);
      } else if (trimmed.length === 10 || trimmed.includes('00:00:00')) {
        return new Date().toLocaleTimeString('en-IN', fmtOpts);
      }
    }
    const d = new Date(parsedInput);
    if (isNaN(d.getTime())) {
      return new Date().toLocaleTimeString('en-IN', fmtOpts);
    }
    // Guard against pure midnight timestamp (e.g. from daily candle date 00:00:00)
    if (d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0) {
      return new Date().toLocaleTimeString('en-IN', fmtOpts);
    }
    return d.toLocaleTimeString('en-IN', fmtOpts);
  }
  catch {
    return new Date().toLocaleTimeString('en-IN', fmtOpts);
  }
}

function _renderSignalRow(sig) {
  const isBull = sig.direction === 'BULLISH';
  const rowCls = isBull ? 'scanner-row-bull' : 'scanner-row-bear';
  const dirCls = isBull ? 'scanner-dir-bull' : 'scanner-dir-bear';
  const dirIcon = isBull ? '▲ BULLISH' : '▼ BEARISH';
  const stratCls = sig.strategy_id === 'A' ? 'scanner-strategy-a' : (sig.strategy_id === 'B' ? 'scanner-strategy-b' : (sig.strategy_id === 'C' ? 'scanner-strategy-c' : (sig.strategy_id === 'D' ? 'scanner-strategy-d' : (sig.strategy_id === 'F' ? 'scanner-strategy-f' : 'scanner-strategy-e'))));
  const stratLabel = `<span class="badge ${stratCls}">${sig.strategy_id}: ${sig.strategy_name}</span>`;
  const atmLabel = sig.atm_option
    ? `<span class="scanner-atm-tag">${sig.atm_option.option_type} ${sig.atm_option.strike} @ ₹${sig.atm_option.ltp ?? '—'}</span>`
    : '<span class="muted small">—</span>';
  const viewBtn = `<div style="display:inline-flex;align-items:center;gap:4px;"><button class="btn btn-secondary btn-sm" onclick="showPopupForSig('${sig.id}')">View</button><button class="btn btn-sm btn-info" onclick="openSignal5mChart('${sig.id}')" title="Open 5-Minute Chart" style="background:#0284c7;border-color:#0284c7;color:#fff;font-weight:700;padding:2px 8px;font-size:11px;">📊 5m</button></div>`;

  // 1. Reversal clearing: if this symbol has an active row with opposite direction, remove it!
  const rowsForSym = scannerSignalsTbody.querySelectorAll(`tr[data-symbol="${sig.symbol}"]`);
  rowsForSym.forEach(r => {
    if (r.dataset.dir && r.dataset.dir !== sig.direction) {
      r.remove();
    }
  });
  _scannerSignals = _scannerSignals.filter(s => !(s.symbol === sig.symbol && s.direction !== sig.direction));

  // 2. In-table deduplication: if this symbol & strategy is already displayed in same direction, update in-place
  const dedupKey = `${sig.strategy_id}_${sig.symbol}`;
  const existingRow = scannerSignalsTbody.querySelector(`tr[data-sym-strat="${dedupKey}"]`);
  if (existingRow && existingRow.dataset.dir === sig.direction) {
    const spotCell = existingRow.children[5];
    if (spotCell) spotCell.textContent = `₹${sig.spot_price ? sig.spot_price.toFixed(2) : '—'}`;
    const timeCell = existingRow.children[0];
    if (timeCell) timeCell.textContent = _fmtTime(sig.timestamp);
    if (sig.atm_option) {
      const atmCell = existingRow.children[6];
      if (atmCell) atmCell.innerHTML = `<span class="scanner-atm-tag">${sig.atm_option.option_type} ${sig.atm_option.strike} @ ₹${sig.atm_option.ltp ?? '—'}</span>`;
    }
    return;
  }
  if (existingRow) {
    existingRow.remove();
  }

  // Remove empty placeholder row
  const placeholder = scannerSignalsTbody.querySelector('td[colspan]');
  if (placeholder) placeholder.closest('tr').remove();

  const tr = document.createElement('tr');
  tr.className = rowCls;
  tr.dataset.sigId = sig.id;
  tr.dataset.symStrat = dedupKey;
  tr.dataset.symbol = sig.symbol;
  tr.dataset.dir = sig.direction;
  tr.dataset.stratId = sig.strategy_id;
  tr.innerHTML = `
    <td class="muted small">${_fmtTime(sig.timestamp)}</td>
    <td>${stratLabel}</td>
    <td class="${dirCls}">${dirIcon}</td>
    <td><strong>${sig.symbol}</strong></td>
    <td class="muted small">${sig.futures_symbol || '—'}</td>
    <td>₹${sig.spot_price ? sig.spot_price.toFixed(2) : '—'}</td>
    <td>${atmLabel}</td>
    <td>${viewBtn}</td>
  `;
  // Prepend newest on top
  scannerSignalsTbody.insertBefore(tr, scannerSignalsTbody.firstChild);
  if (scannerSignalCount) {
    scannerSignalCount.textContent = `${_scannerSignals.length} signal${_scannerSignals.length !== 1 ? 's' : ''}`;
  }

  // If futures_symbol or atm_option is missing, resolve asynchronously
  if (!sig.atm_option || !sig.futures_symbol) {
    const optType = isBull ? 'CE' : 'PE';
    fetch(`/api/scanner/resolve_atm?symbol=${encodeURIComponent(sig.symbol)}&option_type=${optType}&spot_price=${sig.spot_price || ''}`)
      .then(r => r.json())
      .then(d => {
        if (d.ok && d.atm_option) {
          sig.atm_option = d.atm_option;
          if (d.atm_option.futures_symbol) sig.futures_symbol = d.atm_option.futures_symbol;
          if (d.atm_option.expiry) sig.expiry = d.atm_option.expiry;
          const row = document.querySelector(`tr[data-sig-id="${sig.id}"]`);
          if (row) {
            const futCell = row.children[4];
            if (futCell && (futCell.textContent.trim() === '—' || !futCell.textContent.trim()) && sig.futures_symbol) {
              futCell.textContent = sig.futures_symbol;
            }
            const atmCell = row.children[6];
            if (atmCell) {
              atmCell.innerHTML = `<span class="scanner-atm-tag">${d.atm_option.option_type} ${d.atm_option.strike} @ ₹${d.atm_option.ltp ?? '—'}</span>`;
            }
          }
        }
      })
      .catch(() => {});
  }
}

// Dynamic real-time signals synchronization
async function syncLiveSignals() {
  if (!_scannerRunning) return;
  try {
    const res = await fetch('/api/scanner/signals');
    const data = await res.json();
    if (!data.ok || !data.signals) return;

    const activeMap = new Map();
    data.signals.forEach(s => activeMap.set(`${s.strategy_id}_${s.symbol}`, s));

    // Remove rows that no longer exist or were reversed
    const rows = scannerSignalsTbody.querySelectorAll('tr[data-sym-strat]');
    rows.forEach(r => {
      const key = r.dataset.symStrat;
      if (!activeMap.has(key)) {
        r.remove();
      }
    });

    data.signals.forEach(sig => {
      _renderSignalRow(sig);
    });

    _scannerSignals = data.signals;
    if (scannerSignalCount) {
      scannerSignalCount.textContent = `${_scannerSignals.length} signal${_scannerSignals.length !== 1 ? 's' : ''}`;
    }
    const kpiCount = $('kpiSignalsCount');
    if (kpiCount) {
      kpiCount.textContent = _scannerSignals.length > 0 ? `${_scannerSignals.length} Signals Active` : 'All FNO Universe';
    }
  } catch (e) {}
}
setInterval(syncLiveSignals, 5000);

// Allow table view button to reopen popup
window.showPopupForSig = function(sigId) {
  const sig = _scannerSignals.find(s => s.id === sigId);
  if (sig) _showPopup(sig);
};

// ── Popup queue ────────────────────────────────
function _queuePopup(sig) {
  if (!_currentPopupSig) {
    _showPopup(sig);
  } else {
    _popupQueue.push(sig);
    const q = _popupQueue.length;
    popupQueueBadge.textContent = `+${q} queued`;
    popupQueueBadge.classList.remove('hidden');
  }
}

function _nextPopup() {
  if (_popupQueue.length === 0) {
    _currentPopupSig = null;
    popupOverlay.classList.add('hidden');
    popupQueueBadge.classList.add('hidden');
    return;
  }
  const next = _popupQueue.shift();
  if (_popupQueue.length === 0) popupQueueBadge.classList.add('hidden');
  else { popupQueueBadge.textContent = `+${_popupQueue.length} queued`; }
  _showPopup(next);
}

// ── Render popup ───────────────────────────────
function _showPopup(sig) {
  _currentPopupSig = sig;
  window._currentPopupSig = sig;
  const isBull = sig.direction === 'BULLISH';

  // Header style
  popupHeader.className = 'scanner-popup-header ' + (isBull ? 'bullish-header' : 'bearish-header');
  if (sig.strategy_id === 'E') {
    popupTitle.textContent = isBull
      ? '🟢 BOTTOM ACCUMULATION DETECTED — BUY FUTURES'
      : '🔴 TOP DISTRIBUTION DETECTED — SELL FUTURES';
  } else if (sig.strategy_id === 'D') {
    const act = (sig.action || (isBull ? 'BUY' : 'SELL'));
    popupTitle.textContent = isBull
      ? `🟢 BULLISH SIGNAL — ${act}`
      : `🔴 BEARISH SIGNAL — ${act}`;
  } else {
    popupTitle.textContent = isBull
      ? '🟢 BULLISH FUTURES SETUP DETECTED'
      : '🔴 FULLY BEARISH FUTURES SETUP DETECTED';
  }
  popupTitle.style.color = '#ffffff';

  // Meta
  popSymbol.textContent   = sig.symbol || '—';
  popFutures.textContent  = (sig.futures_symbol && sig.futures_symbol !== sig.symbol) ? sig.futures_symbol : (sig.atm_option && sig.atm_option.futures_symbol ? sig.atm_option.futures_symbol : (sig.futures_symbol || '—'));
  popExpiry.textContent   = sig.expiry || (sig.atm_option && sig.atm_option.expiry ? sig.atm_option.expiry : '—');
  popTime.textContent     = _fmtTime(sig.timestamp);
  popSpot.textContent     = sig.spot_price ? `₹${Number(sig.spot_price).toFixed(2)}` : '—';
  popFutLtp.textContent   = sig.futures_price ? `₹${Number(sig.futures_price).toFixed(2)}` : (sig.spot_price ? `₹${Number(sig.spot_price).toFixed(2)}` : '—');

  // ATM block
  function _renderAtm(atm) {
    if (!atm || typeof atm !== 'object') return;
    popAtmTitle.textContent = isBull ? 'BUY ATM CALL (CE)' : 'BUY ATM PUT (PE)';
    popAtmSym.textContent    = atm.symbol || atm.tradingsymbol || '—';
    const strikeNum = (typeof atm.strike === 'number') ? atm.strike : (typeof atm.strike === 'string' && !isNaN(Number(atm.strike)) ? Number(atm.strike) : null);
    popAtmStrike.textContent = strikeNum != null ? `₹${strikeNum}` : '—';
    popAtmExpiry.textContent = atm.expiry || '—';
    const ltpNum = (typeof atm.ltp === 'number') ? atm.ltp : (typeof atm.ltp === 'string' && !isNaN(Number(atm.ltp)) ? Number(atm.ltp) : null);
    popAtmLtp.textContent    = ltpNum != null ? `₹${ltpNum.toFixed(2)}` : '—';
    popAtmLot.textContent    = atm.lot_size || '—';
    popAtmBlock.className    = 'popup-atm-card mt-12 ' + (isBull ? 'bull-atm' : 'bear-atm');
    popAtmBlock.classList.remove('hidden');

    // Update futures and expiry in popup if they were missing or duplicated
    if (atm.futures_symbol && (!popFutures.textContent || popFutures.textContent.trim() === '—' || popFutures.textContent.trim() === sig.symbol)) {
      popFutures.textContent = atm.futures_symbol;
      sig.futures_symbol = atm.futures_symbol;
    }
    if (atm.expiry && (!popExpiry.textContent || popExpiry.textContent.trim() === '—')) {
      popExpiry.textContent = atm.expiry;
      sig.expiry = atm.expiry;
    }

    // Update row in live signals table
    const row = document.querySelector(`tr[data-sig-id="${sig.id}"]`);
    if (row) {
      const futCell = row.children[4];
      if (futCell && (futCell.textContent.trim() === '—' || !futCell.textContent.trim() || futCell.textContent.trim() === sig.symbol) && sig.futures_symbol) {
        futCell.textContent = sig.futures_symbol;
      }
      const atmCell = row.children[6];
      if (atmCell) {
        const dStrike = strikeNum != null ? strikeNum : (atm.strike || '—');
        const dLtp = ltpNum != null ? ltpNum.toFixed(2) : (atm.ltp ?? '—');
        atmCell.innerHTML = `<span class="scanner-atm-tag">${atm.option_type || (isBull ? 'CE' : 'PE')} ${dStrike} @ ₹${dLtp}</span>`;
      }
    }
  }

  const hasValidAtmObj = sig.atm_option && typeof sig.atm_option === 'object' && (typeof sig.atm_option.strike === 'number' || (typeof sig.atm_option.strike === 'string' && !isNaN(Number(sig.atm_option.strike))));

  if (hasValidAtmObj) {
    _renderAtm(sig.atm_option);
  } else {
    popAtmBlock.classList.add('hidden');
    // Attempt dynamic resolution on-the-fly
    const optType = isBull ? 'CE' : 'PE';
    fetch(`/api/scanner/resolve_atm?symbol=${encodeURIComponent(sig.symbol)}&option_type=${optType}&spot_price=${sig.spot_price || ''}`)
      .then(r => r.json())
      .then(d => {
        if (d.ok && d.atm_option) {
          sig.atm_option = d.atm_option;
          _renderAtm(d.atm_option);
        }
      })
      .catch(() => {});
  }

  // Trade button label
  popBtnTrade.textContent = isBull ? '🟢 BUY ATM CE' : '🔴 BUY ATM PE';
  popBtnTrade.className = isBull ? 'btn btn-primary btn-trade-main' : 'btn btn-danger btn-trade-main';

  // Render conditions summary cleanly (avoids blank "Conditions" label)
  let condItems = [];
  if (sig.conditions && Object.keys(sig.conditions).length > 0) {
    condItems = Object.entries(sig.conditions).map(([k, v]) => {
      const cls = v ? 'cond-pass' : 'cond-fail';
      const icon = v ? '✓' : '✗';
      const label = k.replace(/_/g, ' ').replace(/^[a-z]\d+\s/i, '');
      return `<span class="cond-pill ${cls}">${icon} ${label}</span>`;
    });
  } else if (sig.values && sig.values.reasons_for && sig.values.reasons_for.length > 0) {
    condItems = sig.values.reasons_for.map(r => `<span class="cond-pill cond-pass">✓ ${r}</span>`);
    if (sig.values.reasons_against && sig.values.reasons_against.length > 0) {
      sig.values.reasons_against.forEach(r => condItems.push(`<span class="cond-pill cond-fail">✗ ${r}</span>`));
    }
  } else if (sig.category || sig.signal_name) {
    condItems.push(`<span class="cond-pill cond-pass">✓ ${sig.category || sig.signal_name}</span>`);
    if (sig.score) condItems.push(`<span class="cond-pill cond-pass">★ Confluence: ${sig.score}/100</span>`);
  }

  if (condItems.length > 0) {
    popConditionsList.innerHTML = condItems.join('');
    popConditions.classList.remove('hidden');
  } else {
    popConditions.classList.add('hidden');
  }

  if (popDetailedValues) {
    popDetailedValues.classList.add('hidden');
    popDetailedValues.innerHTML = '';
  }
  if (popBtnDetails) {
    popBtnDetails.textContent = 'VIEW DETAILS';
  }

  popTradeConfirm.classList.add('hidden');

  popupOverlay.classList.remove('hidden');
  speakSignal(sig);
}

// ── Popup action buttons ───────────────────────
function updateOrderQtyDisplay() {
  const sig = _currentPopupSig;
  const atm = sig ? sig.atm_option : null;
  const lotSize = (atm && atm.lot_size) ? atm.lot_size : 1;
  const lots = parseInt(popOrderLots ? popOrderLots.value : 1, 10) || 1;
  if (popOrderQtyVal) {
    popOrderQtyVal.textContent = (lots * lotSize) + (atm && atm.lot_size ? ` (${lots} lot${lots > 1 ? 's' : ''})` : '');
  }
}

if (popOrderLots) {
  popOrderLots.addEventListener('input', updateOrderQtyDisplay);
}

function renderConfirmDetails(sig, atm, isBull) {
  const prod = popOrderProduct ? popOrderProduct.value : 'MIS';
  let html = `<strong>Underlying:</strong> ${sig.symbol}<br>`;
  html += `<strong>Option Type:</strong> ${isBull ? 'CE (Call)' : 'PE (Put)'}<br>`;
  if (atm && atm.symbol) {
    html += `<strong>Contract:</strong> ${atm.symbol}<br>`;
    html += `<strong>Strike:</strong> ₹${atm.strike}<br>`;
    html += `<strong>Expiry:</strong> ${atm.expiry}<br>`;
    html += `<strong>LTP:</strong> ${atm.ltp != null ? '₹' + (atm.ltp.toFixed ? atm.ltp.toFixed(2) : atm.ltp) : '—'}<br>`;
    html += `<strong>Lot Size:</strong> ${atm.lot_size || '—'}<br>`;
    html += `<strong>Spot at Signal:</strong> ₹${sig.spot_price ? sig.spot_price.toFixed(2) : '—'}<br>`;
    html += `<br><em class="muted small">Product: <strong>${prod}</strong> (${prod === 'MIS' ? 'Intraday' : 'Normal'}). Click Execute to place.</em>`;
  } else {
    html += `<br><em style="color:#ef4444;">Could not resolve ATM option contract for this symbol.</em>`;
  }
  popTradeDetails.innerHTML = html;
}

if (popOrderProduct) {
  popOrderProduct.addEventListener('change', () => {
    if (_currentPopupSig) {
      renderConfirmDetails(_currentPopupSig, _currentPopupSig.atm_option, _currentPopupSig.direction === 'BULLISH');
    }
  });
}

popBtnTrade.addEventListener('click', async () => {
  const sig = _currentPopupSig;
  if (!sig) return;
  const isBull = sig.direction === 'BULLISH';
  let atm = sig.atm_option;

  // Update mode badge
  const isLive = modeToggle && modeToggle.checked;
  if (popTradeModeBadge) {
    popTradeModeBadge.className = 'mode-tag ' + (isLive ? 'mode-live' : 'mode-dry');
    popTradeModeBadge.textContent = isLive ? '⚡ LIVE ORDER' : 'DRY RUN';
  }

  if (popOrderLots) popOrderLots.value = '1';
  if (popOrderFeedback) {
    popOrderFeedback.classList.add('hidden');
    popOrderFeedback.textContent = '';
  }

  // Populate multi-account checkboxes
  const accBox = $('popAccountCheckboxes');
  if (accBox) {
    const accs = window._kiteAccounts || [{ id: 'primary', label: 'Primary Kite', logged_in: true, lot_multiplier: 1 }];
    accBox.innerHTML = accs.map(a => {
      const dis = a.logged_in ? '' : 'disabled';
      const chk = a.logged_in ? 'checked' : '';
      const modeTag = a.dry_run ? 'SIM' : 'LIVE';
      const statusTxt = a.logged_in ? `${a.user_name || a.label} (${a.lot_multiplier || 1}x, ${modeTag})` : `${a.label} (Login Needed)`;
      return `<label style="display:inline-flex;align-items:center;gap:5px;cursor:${a.logged_in ? 'pointer' : 'not-allowed'};opacity:${a.logged_in ? 1 : 0.6};">
        <input type="checkbox" class="pop-acc-chk" value="${a.id}" ${chk} ${dis} />
        <span><strong>${statusTxt}</strong></span>
      </label>`;
    }).join('');
  }

  popTradeConfirm.classList.remove('hidden');
  popBtnTrade.classList.add('hidden');

  // If ATM option was not resolved earlier, resolve it now with loading state
  if (!atm) {
    popTradeDetails.innerHTML = `<strong>Underlying:</strong> ${sig.symbol}<br><strong>Option Type:</strong> ${isBull ? 'CE (Call)' : 'PE (Put)'}<br><br><em>⏳ Resolving ATM option contract...</em>`;
    if (popBtnConfirmOrder) {
      popBtnConfirmOrder.disabled = true;
      popBtnConfirmOrder.textContent = 'Resolving Contract...';
    }
    const optType = isBull ? 'CE' : 'PE';
    try {
      const res = await fetch(`/api/scanner/resolve_atm?symbol=${encodeURIComponent(sig.symbol)}&option_type=${optType}&spot_price=${sig.spot_price || ''}`);
      const data = await res.json();
      if (data.ok && data.atm_option) {
        atm = data.atm_option;
        sig.atm_option = atm;
        // update ATM block on popup
        popAtmSym.textContent    = atm.symbol || '—';
        popAtmStrike.textContent = atm.strike ? `₹${atm.strike}` : '—';
        popAtmExpiry.textContent = atm.expiry || '—';
        popAtmLtp.textContent    = atm.ltp != null ? `₹${atm.ltp.toFixed ? atm.ltp.toFixed(2) : atm.ltp}` : '—';
        popAtmLot.textContent    = atm.lot_size || '—';
        popAtmBlock.classList.remove('hidden');
        if (popExpiry && popExpiry.textContent === '—') {
          popExpiry.textContent = atm.expiry || '—';
        }
      }
    } catch (e) {}
  }

  renderConfirmDetails(sig, atm, isBull);
  updateOrderQtyDisplay();

  if (atm && atm.symbol) {
    if (popBtnConfirmOrder) {
      popBtnConfirmOrder.disabled = false;
      popBtnConfirmOrder.textContent = '🚀 Execute Order';
    }
  } else {
    if (popBtnConfirmOrder) {
      popBtnConfirmOrder.disabled = true;
      popBtnConfirmOrder.textContent = 'Unavailable';
    }
  }
});

popBtnDetails.addEventListener('click', () => {
  const sig = _currentPopupSig;
  if (!sig || !popDetailedValues) return;

  const isHidden = popDetailedValues.classList.contains('hidden');
  if (isHidden) {
    const v = sig.values || {};
    let html = '';

    if (sig.strategy_id === 'E') {
      const b = v.breakdown || {};
      const sma = v.sma_data || {};
      const obv = v.obv_data || {};
      const vol = v.vol_data || {};
      const z = v.zone_data || {};
      const fut = v.futures_data || {};
      html += `<div style="font-weight:700;margin-bottom:6px;color:#facc15;">🏦 Strategy E: Smart Money Confluence (${v.score || 0}/100) — ${v.category || '—'}</div>`;
      html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">`;
      html += `<div><strong>Score:</strong> <span style="font-weight:700;color:${v.score >= 80 ? '#22c55e' : (v.score >= 65 ? '#facc15' : '#ef4444')}">${v.score} / 100 (${v.category || '—'})</span></div>`;
      html += `<div><strong>Signal:</strong> <strong>${v.signal_name || 'WAIT'}</strong></div>`;
      html += `<div><strong>SMA Structure (${b.sma_structure || 0}/15):</strong> 50: ₹${sma.sma50 || '—'} | 100: ₹${sma.sma100 || '—'} | 200: ₹${sma.sma200 || '—'}</div>`;
      html += `<div><strong>OBV Flow (${b.obv_accumulation || 0}/15):</strong> Trend: ${obv.obv_trend || '—'} | Div: ${obv.divergence || 'NONE'}</div>`;
      html += `<div><strong>Vol Expansion (${b.volume_expansion || 0}/10):</strong> 5-bar ratio: ${vol.expansion_ratio || 1}x</div>`;
      html += `<div><strong>Supply/Demand (${b.zone_confluence || 0}/15):</strong> Demand: ₹${z.demand_level || '—'} | Supply: ₹${z.supply_level || '—'}</div>`;
      html += `<div><strong>Futures Confirmation (${b.equity_futures || 0}/15):</strong> Basis: ₹${fut.basis || 0} (${fut.vwap_alignment || 'NEUTRAL'})</div>`;
      html += `<div><strong>Supertrend (${b.supertrend || 0}/10):</strong> ${v.supertrend?.trend || '—'} (₹${v.supertrend?.val || '—'})</div>`;
      html += `<div><strong>Order Flow & OI (${b.order_flow_oi || 0}/20):</strong> ${fut.buildup || '—'} (${fut.order_flow_status || 'UNAVAILABLE'})</div>`;
      html += `<div><strong>Target & Risk:</strong> Entry: ₹${v.entry_price || '—'} | SL: ₹${v.sl || '—'} | T1: ₹${v.t1 || '—'} | T2: ₹${v.t2 || '—'} (${v.risk_reward || '—'})</div>`;
      html += `</div>`;
    } else if (sig.strategy_id === 'D') {
      html += `<div style="font-weight:700;margin-bottom:6px;color:#38bdf8;">📊 Strategy D: EMA 50/150/200 Trend & Reversal (Swing)</div>`;
      html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">`;
      html += `<div><strong>Trend:</strong> <span style="font-weight:700;color:${sig.direction === 'BULLISH' ? '#22c55e' : '#ef4444'}">${v.trend_desc || (sig.direction === 'BULLISH' ? 'ABOVE 50/150/200 EMA' : 'BELOW 50/150/200 EMA')}</span></div>`;
      html += `<div><strong>Signal Action:</strong> <strong style="color:${sig.direction === 'BULLISH' ? '#22c55e' : '#ef4444'}">${v.action || (sig.direction === 'BULLISH' ? 'BUY' : 'SELL')}</strong></div>`;
      html += `<div><strong>Signal Type:</strong> <span class="badge" style="background:rgba(2,132,199,0.2);color:#38bdf8;">${v.signal_type || 'ENTRY'}</span></div>`;
      html += `<div><strong>Last Close:</strong> ₹${v.close != null ? v.close.toFixed(2) : '—'}</div>`;
      html += `<div><strong>50 EMA:</strong> ₹${v.ema50 != null ? v.ema50.toFixed(2) : '—'}</div>`;
      html += `<div><strong>150 EMA:</strong> ₹${v.ema150 != null ? v.ema150.toFixed(2) : '—'}</div>`;
      html += `<div><strong>200 EMA:</strong> ₹${v.ema200 != null ? v.ema200.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Prev Day High:</strong> ₹${v.prev_high != null ? v.prev_high.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Prev Day Low:</strong> ₹${v.prev_low != null ? v.prev_low.toFixed(2) : '—'}</div>`;
      html += `<div><strong>State Transition:</strong> ${v.prev_state || 'NEUTRAL'} ➔ <strong>${v.curr_state || sig.direction}</strong></div>`;
      html += `</div>`;
      if (sig.direction === 'BULLISH') {
        html += `<div style="margin-top:6px;color:#22c55e;font-size:11px;font-weight:600;">✓ Price (${v.close?.toFixed(2)}) > 50/150/200 EMA + Sustained above Prev Day High (${v.prev_high?.toFixed(2)})</div>`;
      } else {
        html += `<div style="margin-top:6px;color:#ef4444;font-size:11px;font-weight:600;">✓ Price (${v.close?.toFixed(2)}) < 50/150/200 EMA + Sustained below Prev Day Low (${v.prev_low?.toFixed(2)})</div>`;
      }
    } else if (sig.strategy_id === 'C') {
      html += `<div style="font-weight:700;margin-bottom:6px;color:#a78bfa;">📊 Strategy C: Trend + Supertrend Sustained Setup</div>`;
      html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">`;
      html += `<div><strong>15m Close:</strong> ₹${v.close != null ? v.close.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Current Open:</strong> ₹${v.open != null ? v.open.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Supertrend (${v.supertrend_period || 7}, ${v.supertrend_mult || 3}):</strong> ₹${v.supertrend != null ? v.supertrend.toFixed(2) : '—'} <span style="font-weight:700;color:${v.supertrend_trend === 'UP' ? '#22c55e' : '#ef4444'}">(${v.supertrend_trend || '—'})</span></div>`;
      html += `<div><strong>Sustained Trend:</strong> ${v.sustained_candles != null ? v.sustained_candles + ' candle(s)' : '—'} (min: ${v.min_sustain_candles || 1})</div>`;
      html += `<div><strong>EMA 20:</strong> ₹${v.ema20 != null ? v.ema20.toFixed(2) : '—'}</div>`;
      html += `<div><strong>EMA 50:</strong> ₹${v.ema50 != null ? v.ema50.toFixed(2) : '—'}</div>`;
      html += `<div><strong>EMA 100:</strong> ₹${v.ema100 != null ? v.ema100.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Signal Ref Price:</strong> ₹${v.ref_price != null ? v.ref_price.toFixed(2) : '—'} (${v.confirm_level || 'high'})</div>`;
      html += `</div>`;
      if (sig.direction === 'BULLISH') {
        html += `<div style="margin-top:6px;color:#22c55e;font-size:11px;font-weight:600;">✓ Price (${v.close?.toFixed(2)}) > EMAs + Supertrend BUY sustained (${v.sustained_candles}c) + Open (${v.open?.toFixed(2)}) > Signal Candle (${v.ref_price?.toFixed(2)})</div>`;
      } else {
        html += `<div style="margin-top:6px;color:#ef4444;font-size:11px;font-weight:600;">✓ Price (${v.close?.toFixed(2)}) < EMAs + Supertrend SELL sustained (${v.sustained_candles}c) + Open (${v.open?.toFixed(2)}) < Signal Candle (${v.ref_price?.toFixed(2)})</div>`;
      }
    } else if (sig.strategy_id === 'A') {
      html += `<div style="font-weight:700;margin-bottom:6px;color:#22c55e;">📊 Strategy A: Volume & Breakout Calculations</div>`;
      html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">`;
      html += `<div><strong>Spot Price:</strong> ₹${v.spot_price != null ? v.spot_price.toFixed(2) : (sig.spot_price != null ? sig.spot_price.toFixed(2) : '—')}</div>`;
      html += `<div><strong>Today Open:</strong> ₹${v.today_open != null ? v.today_open.toFixed(2) : '—'}</div>`;
      html += `<div><strong>5m Volume:</strong> ${v.vol_5m ? v.vol_5m.toLocaleString() : '—'}</div>`;
      html += `<div><strong>Avg 5m Vol:</strong> ${v.vol_avg ? Math.round(v.vol_avg).toLocaleString() : '—'}</div>`;
      html += `<div><strong>Rel Vol Ratio:</strong> ${v.rel_vol != null ? v.rel_vol.toFixed(2) + 'x' : '—'}</div>`;
      html += `<div><strong>Today Range:</strong> ₹${v.today_range != null ? v.today_range.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Avg Day Range (ADR):</strong> ₹${v.adr != null ? v.adr.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Range Expansion:</strong> ${v.range_pct != null ? v.range_pct.toFixed(2) + '%' : '—'}</div>`;
      html += `<div><strong>Gap:</strong> ${v.gap_pts != null ? (v.gap_pts >= 0 ? '+' : '') + v.gap_pts.toFixed(2) + ' pts' : '—'}</div>`;
      html += `<div><strong>Pivot R1:</strong> ₹${v.r1 != null ? v.r1.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Pivot:</strong> ₹${v.pivot != null ? v.pivot.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Pivot S1:</strong> ₹${v.s1 != null ? v.s1.toFixed(2) : '—'}</div>`;
      html += `</div>`;
    } else if (sig.strategy_id === 'B') {
      html += `<div style="font-weight:700;margin-bottom:6px;color:#ef4444;">📊 Strategy B: Trend & Indicator Calculations</div>`;
      html += `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;font-size:11px;">`;
      html += `<div><strong>Daily Volume:</strong> ${v.daily_volume ? v.daily_volume.toLocaleString() : '—'}</div>`;
      html += `<div><strong>Daily Close:</strong> ₹${v.daily_close != null ? v.daily_close.toFixed(2) : '—'}</div>`;
      html += `<div><strong>Daily Supertrend:</strong> ₹${v.st_daily != null ? v.st_daily.toFixed(2) : '—'} (${v.st_daily_trend || '—'})</div>`;
      html += `<div><strong>15m Supertrend:</strong> ₹${v.st_15m != null ? v.st_15m.toFixed(2) : '—'} (${v.st_15m_trend || '—'})</div>`;
      html += `<div><strong>+DI:</strong> ${v.plus_di != null ? v.plus_di.toFixed(2) : '—'} (Threshold: ${v.c7_threshold != null ? v.c7_threshold : 24})</div>`;
      html += `<div><strong>-DI:</strong> ${v.minus_di != null ? v.minus_di.toFixed(2) : '—'}</div>`;
      html += `<div><strong>5m Supertrend:</strong> ₹${v.st_5m != null ? v.st_5m.toFixed(2) : '—'} (${v.st_5m_trend || '—'})</div>`;
      html += `</div>`;
    } else {
      html += `<pre style="margin:0;font-size:11px;">${JSON.stringify(v, null, 2)}</pre>`;
    }

    popDetailedValues.innerHTML = html;
    popDetailedValues.classList.remove('hidden');
    popBtnDetails.textContent = 'HIDE DETAILS';
  } else {
    popDetailedValues.classList.add('hidden');
    popBtnDetails.textContent = 'VIEW DETAILS';
  }
});

popBtnDismiss.addEventListener('click', () => {
  popBtnTrade.classList.remove('hidden');
  _nextPopup();
});

popBtnConfirmOrder.addEventListener('click', async () => {
  const sig = _currentPopupSig;
  if (!sig) return;
  let atm = sig.atm_option;

  // On-demand resolution fallback
  if (!atm) {
    const optType = sig.direction === 'BULLISH' ? 'CE' : 'PE';
    try {
      const res = await fetch(`/api/scanner/resolve_atm?symbol=${encodeURIComponent(sig.symbol)}&option_type=${optType}&spot_price=${sig.spot_price || ''}`);
      const data = await res.json();
      if (data.ok && data.atm_option) {
        atm = data.atm_option;
        sig.atm_option = atm;
      }
    } catch (e) {}
  }

  if (!atm || !atm.symbol) {
    addLog(`[scanner] ATM contract not available for ${sig.symbol}. Cannot execute order.`, 'error');
    if (popOrderFeedback) {
      popOrderFeedback.className = 'cond-pill cond-fail';
      popOrderFeedback.classList.remove('hidden');
      popOrderFeedback.textContent = '✗ ATM contract could not be resolved.';
    }
    return;
  }

  const lots = parseInt(popOrderLots ? popOrderLots.value : 1, 10) || 1;
  const lotSize = atm.lot_size || 1;
  const quantity = lots * lotSize;
  const product = (popOrderProduct ? popOrderProduct.value : 'MIS').toUpperCase();
  const checkedAccs = Array.from(document.querySelectorAll('.pop-acc-chk:checked')).map(el => el.value);
  const accountIds = checkedAccs.length > 0 ? checkedAccs : ['primary'];

  popBtnConfirmOrder.disabled = true;
  popBtnConfirmOrder.textContent = '⏳ Executing Order...';

  try {
    const res = await fetch('/api/scanner/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tradingsymbol: atm.symbol,
        exchange: 'NFO',
        transaction_type: 'BUY',
        quantity: quantity,
        product: product,
        account_ids: accountIds,
        use_multiplier: true,
      }),
    });
    
    let data;
    const resText = await res.text();
    try {
      data = JSON.parse(resText);
    } catch (e) {
      if (!res.ok) {
        throw new Error(`Server returned error HTTP ${res.status}`);
      }
      throw new Error(`Invalid response from server`);
    }

    if (data.ok) {
      const results = data.results || [{ ok: true, label: 'Primary', result: data.result, protection: data.protection }];
      const summaryParts = results.map(item => {
        if (!item.ok) return `✗ ${item.label}: ${item.error}`;
        const r = item.result || {};
        const tag = r.dry_run ? 'DRY' : 'LIVE';
        return `✓ ${item.label} [${tag} ${r.order_id || 'SIM'}]`;
      });
      const prot = data.protection || {};
      const protText = prot.mtm_sl_enabled
        ? ` | 🛡️ Armed: MTM SL ₹-${prot.max_loss || 2500}${prot.trailing_sl_enabled ? ` + Trail @ ₹${prot.trailing_activation || 1500}` : ''}`
        : '';
      if (popOrderFeedback) {
        popOrderFeedback.className = 'cond-pill cond-pass';
        popOrderFeedback.classList.remove('hidden');
        popOrderFeedback.textContent = summaryParts.join(' · ') + protText;
      }
      addLog(`[scanner] Order punched (${summaryParts.join(' · ')})${protText}`, 'info');
      if (typeof window.refreshGuardianStatus === 'function') window.refreshGuardianStatus();
      if (typeof window.refreshAccountsList === 'function') window.refreshAccountsList();

      setTimeout(() => {
        popTradeConfirm.classList.add('hidden');
        popBtnTrade.classList.remove('hidden');
        _nextPopup();
      }, 1500);
    } else {
      if (popOrderFeedback) {
        popOrderFeedback.className = 'cond-pill cond-fail';
        popOrderFeedback.classList.remove('hidden');
        popOrderFeedback.textContent = `✗ Order failed: ${data.error || 'Unknown error'}`;
      }
      addLog(`[scanner] Order failed for ${atm.symbol}: ${data.error}`, 'error');
      popBtnConfirmOrder.disabled = false;
      popBtnConfirmOrder.textContent = '🚀 Execute Order';
    }
  } catch (err) {
    if (popOrderFeedback) {
      popOrderFeedback.className = 'cond-pill cond-fail';
      popOrderFeedback.classList.remove('hidden');
      popOrderFeedback.textContent = `✗ Network/server error: ${err.message || err}`;
    }
    addLog(`[scanner] Order network error: ${err.message || err}`, 'error');
    popBtnConfirmOrder.disabled = false;
    popBtnConfirmOrder.textContent = '🚀 Execute Order';
  }
});

popBtnCancelConfirm.addEventListener('click', () => {
  popTradeConfirm.classList.add('hidden');
  popBtnTrade.classList.remove('hidden');
});

// Close on backdrop click or close (X) button
if (popBtnCloseIcon) {
  popBtnCloseIcon.addEventListener('click', () => {
    popBtnTrade.classList.remove('hidden');
    _nextPopup();
  });
}
popupOverlay.addEventListener('click', e => {
  if (e.target === popupOverlay) {
    popBtnTrade.classList.remove('hidden');
    _nextPopup();
  }
});

// ── 5-Minute Signal Candlestick Chart Modal ───────────────────
let signalModalChart = null;
let signalCandleSeries = null;
let signalPriceLines = [];
let _activeSignalForChart = null;

function closeSignal5mChartModal() {
  const overlay = $('signalChartModalOverlay');
  if (overlay) overlay.classList.add('hidden');
}
window.closeSignal5mChartModal = closeSignal5mChartModal;

function focusDashboardChart() {
  closeSignal5mChartModal();
  const sig = _activeSignalForChart || window._currentPopupSig;
  if (!sig) return;
  const sym = sig.symbol || '';
  if (tickerInput) {
    tickerInput.value = sym;
  }
  loadSpotChart(sym);
  const chartEl = $('chart');
  if (chartEl) {
    chartEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}
window.focusDashboardChart = focusDashboardChart;

async function openSignal5mChart(sigIdOrObj) {
  let sig = null;
  if (!sigIdOrObj && window._currentPopupSig) {
    sig = window._currentPopupSig;
  } else if (typeof sigIdOrObj === 'object') {
    sig = sigIdOrObj;
  } else if (typeof sigIdOrObj === 'string') {
    sig = _scannerSignals.find(s => s.id === sigIdOrObj) || (_currentPopupSig && _currentPopupSig.id === sigIdOrObj ? _currentPopupSig : null);
  }
  if (!sig && (_currentPopupSig || window._currentPopupSig)) sig = _currentPopupSig || window._currentPopupSig;
  if (!sig) return;

  _activeSignalForChart = sig;
  const sym = (sig.symbol || 'NIFTY').toUpperCase();
  const isBull = sig.direction === 'BULLISH' || (sig.signal && sig.signal.direction === 'BULLISH');
  const spot = sig.spot_price != null ? Number(sig.spot_price).toFixed(2) : '—';
  const timeStr = _fmtTime(sig.timestamp);
  const atmSym = (sig.atm_option && (sig.atm_option.symbol || sig.atm_option.tradingsymbol)) || '—';

  // Populate Header & Metas
  const scModalSymbol = $('scModalSymbol');
  if (scModalSymbol) scModalSymbol.textContent = sym;
  const scModalSpot = $('scModalSpot');
  if (scModalSpot) scModalSpot.textContent = `₹${spot}`;
  const scModalTime = $('scModalTime');
  if (scModalTime) scModalTime.textContent = timeStr;
  const scModalContract = $('scModalContract');
  if (scModalContract) scModalContract.textContent = atmSym;

  const scModalBadge = $('scModalBadge');
  if (scModalBadge) {
    scModalBadge.textContent = isBull ? '▲ BUY CALL (BULLISH)' : '▼ BUY PUT (BEARISH)';
    scModalBadge.className = 'badge ' + (isBull ? 'badge-success' : 'badge-danger');
  }

  // TradingView Link (NSE Indian Market format)
  const scModalTvLink = $('scModalTvLink');
  if (scModalTvLink) {
    const tvSym = (sym === 'NIFTY') ? 'NIFTY' : (sym === 'BANKNIFTY' ? 'BANKNIFTY' : (sym === 'FINNIFTY' ? 'FINNIFTY' : sym));
    scModalTvLink.href = `https://in.tradingview.com/chart/?symbol=NSE:${encodeURIComponent(tvSym)}`;
  }

  // Extract Entry, SL, Target
  const v = sig.values || {};
  const ep = sig.entry_price != null ? Number(sig.entry_price) : (sig.spot_price != null ? Number(sig.spot_price) : null);
  const sl = v.structure_sl != null ? Number(v.structure_sl) : (sig.structure_stop_loss != null ? Number(sig.structure_stop_loss) : null);
  const t1 = v.target1 != null ? Number(v.target1) : (sig.target1 != null ? Number(sig.target1) : null);
  const t2 = v.target2 != null ? Number(v.target2) : (sig.target2 != null ? Number(sig.target2) : null);

  const scModalEntry = $('scModalEntry');
  if (scModalEntry) scModalEntry.textContent = ep ? `₹${ep.toFixed(2)}` : '—';
  const scModalSl = $('scModalSl');
  if (scModalSl) scModalSl.textContent = sl ? `₹${sl.toFixed(2)}` : '—';
  const scModalTgt1 = $('scModalTgt1');
  if (scModalTgt1) scModalTgt1.textContent = t1 ? `₹${t1.toFixed(2)}` : '—';
  const scModalTgt2 = $('scModalTgt2');
  if (scModalTgt2) scModalTgt2.textContent = t2 ? `₹${t2.toFixed(2)}` : '—';

  // Show Modal Overlay
  const overlay = $('signalChartModalOverlay');
  if (overlay) overlay.classList.remove('hidden');

  const loadingEl = $('scModalLoading');
  if (loadingEl) loadingEl.style.display = 'flex';

  // Initialize or resize LightweightChart
  const container = $('signalChartCanvas');
  if (!signalModalChart && container) {
    signalModalChart = LightweightCharts.createChart(container, {
      layout: { background: { color: '#0f172a' }, textColor: '#94a3b8' },
      grid: { vertLines: { color: '#1e293b' }, horzLines: { color: '#1e293b' } },
      timeScale: { timeVisible: true, secondsVisible: false },
      rightPriceScale: { borderColor: '#334155' },
    });
    signalCandleSeries = signalModalChart.addCandlestickSeries({
      upColor: '#10b981', downColor: '#f43f5e',
      borderUpColor: '#10b981', borderDownColor: '#f43f5e',
      wickUpColor: '#10b981', wickDownColor: '#f43f5e',
    });
    window.addEventListener('resize', () => {
      if (signalModalChart && container) {
        signalModalChart.applyOptions({ width: container.offsetWidth, height: container.offsetHeight });
      }
    });
  }

  // Adjust dimensions
  if (signalModalChart && container) {
    setTimeout(() => {
      signalModalChart.applyOptions({ width: container.offsetWidth, height: container.offsetHeight });
    }, 50);
  }

  // Clear previous price lines
  if (signalCandleSeries && signalPriceLines.length) {
    signalPriceLines.forEach(pl => {
      try { signalCandleSeries.removePriceLine(pl); } catch (e) {}
    });
    signalPriceLines = [];
  }

  try {
    const res = await fetch(`/api/spot_chart?ticker=${encodeURIComponent(sym)}`);
    const d = await res.json();
    if (d.ok && d.candles && d.candles.length && signalCandleSeries) {
      signalCandleSeries.setData(d.candles);

      // Add Price Lines
      if (ep != null) {
        const plEntry = signalCandleSeries.createPriceLine({
          price: ep,
          color: '#38bdf8',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'ENTRY',
        });
        signalPriceLines.push(plEntry);
      }
      if (sl != null) {
        const plSl = signalCandleSeries.createPriceLine({
          price: sl,
          color: '#f43f5e',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'STOP LOSS',
        });
        signalPriceLines.push(plSl);
      }
      if (t2 != null) {
        const plTgt = signalCandleSeries.createPriceLine({
          price: t2,
          color: '#10b981',
          lineWidth: 2,
          lineStyle: LightweightCharts.LineStyle.Solid,
          axisLabelVisible: true,
          title: 'TARGET 2 (1:2)',
        });
        signalPriceLines.push(plTgt);
      }

      // Add Signal Marker on nearest candle
      const lastCandle = d.candles[d.candles.length - 1];
      let markerTime = lastCandle.time;
      const chartTsSrc = sig.candle_time || sig.timestamp;
      if (chartTsSrc) {
        let parsedMs = NaN;
        if (typeof chartTsSrc === 'number') {
          parsedMs = chartTsSrc < 1e12 ? chartTsSrc * 1000 : chartTsSrc;
        } else {
          parsedMs = new Date(chartTsSrc).getTime();
        }
        const parsedT = Math.floor(parsedMs / 1000);
        if (!isNaN(parsedT)) {
          let closest = d.candles[0];
          let minDiff = Infinity;
          for (const c of d.candles) {
            const diff = Math.abs(c.time - parsedT);
            if (diff < minDiff) { minDiff = diff; closest = c; }
          }
          if (closest) markerTime = closest.time;
        }
      }

      signalCandleSeries.setMarkers([
        {
          time: markerTime,
          position: isBull ? 'belowBar' : 'aboveBar',
          color: isBull ? '#10b981' : '#f43f5e',
          shape: isBull ? 'arrowUp' : 'arrowDown',
          text: isBull ? '▲ CONFIRMED BUY' : '▼ CONFIRMED SELL',
        }
      ]);

      if (signalModalChart) {
        signalModalChart.timeScale().fitContent();
      }
    }
  } catch (err) {
    console.warn('[scanner] Failed to load 5m spot candles:', err);
  } finally {
    if (loadingEl) loadingEl.style.display = 'none';
  }
}
window.openSignal5mChart = openSignal5mChart;

// ── Restore scanner state on reload ───────────────────
fetch('/api/scanner/status').then(r => r.json()).then(d => {
  if (d.running) {
    setScannerRunning(true, d.symbol_count, d.all_fno);
    scannerSignalsCard.classList.remove('hidden');
    // Sync checkbox state
    if (scannerAllFnoChk) scannerAllFnoChk.checked = !!d.all_fno;
    if (scannerCustomSymDiv) scannerCustomSymDiv.classList.toggle('hidden', !!d.all_fno);
  }
  if (d.signal_count > 0) {
    fetch('/api/scanner/signals').then(r => r.json()).then(sd => {
      (sd.signals || []).forEach(sig => {
        _scannerSignals.push(sig);
        _renderSignalRow(sig);
      });
    });
  }
}).catch(() => {});

/* ── Restore state from server ───────────────── */
function restoreState() {
  fetch('/api/status').then(r => r.json()).then(d => {
    setLoggedIn(d.logged_in, d.user_name);
    setRunning(d.running);
    checkUrlQueryParam();
  });
  fetch('/api/last_analysis').then(r => r.json()).then(d => {
    if (d.universe) {
      if ($('chartTicker')) $('chartTicker').textContent = d.universe.ticker || '';
      if (livePriceTicker) livePriceTicker.textContent = d.universe.futures_tradingsymbol || '';
    }
    if (d.analysis) {
      renderScoreDashboard(d.analysis.result || d.analysis);
    }
    if (d.option_chain) {
      renderOptionChain(d.option_chain);
    } else if (d.analysis && d.analysis.option_chain) {
      renderOptionChain(d.analysis.option_chain);
    }
  });
}

restoreState();
loadReports();

// ── Strategy D Backtest Modal Handlers ──────────────────
const btnScannerBacktest    = $('btnScannerBacktest');
const backtestModalOverlay  = $('backtestModalOverlay');
const btnCloseBacktestModal = $('btnCloseBacktestModal');
const btnRunBacktest        = $('btnRunBacktest');

if (btnScannerBacktest && backtestModalOverlay) {
  btnScannerBacktest.addEventListener('click', () => {
    backtestModalOverlay.classList.remove('hidden');
  });
}

if (btnCloseBacktestModal && backtestModalOverlay) {
  btnCloseBacktestModal.addEventListener('click', () => {
    backtestModalOverlay.classList.add('hidden');
  });
  backtestModalOverlay.addEventListener('click', e => {
    if (e.target === backtestModalOverlay) backtestModalOverlay.classList.add('hidden');
  });
}

if (btnRunBacktest) {
  btnRunBacktest.addEventListener('click', async () => {
    const days = parseInt($('btLookbackDays') ? $('btLookbackDays').value : 180, 10);
    const requireBreakout = $('btRequireBreakout') ? $('btRequireBreakout').checked : true;
    const universe = $('btUniverse') ? $('btUniverse').value : 'ALL_FNO';

    btnRunBacktest.disabled = true;
    btnRunBacktest.textContent = '⏳ Simulating Trades...';
    $('btTradesTbody').innerHTML = '<tr><td colspan="10" class="text-center muted" style="padding:24px;">Analyzing historical daily candles and calculating 50/150/200 EMAs for F&O universe...</td></tr>';

    try {
      const res = await fetch('/api/scanner/backtest', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          days: days,
          symbols: universe,
          require_breakout: requireBreakout,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        addLog('Backtest error: ' + (data.error || 'Unknown error'), 'error');
        $('btTradesTbody').innerHTML = `<tr><td colspan="10" class="text-center" style="color:#ef4444;padding:20px;">Backtest failed: ${data.error || 'Unknown error'}</td></tr>`;
        return;
      }

      const m = data.metrics || {};
      $('btStatTotalTrades').textContent = m.total_trades || 0;
      $('btStatWinRate').textContent = (m.win_rate_pct != null ? m.win_rate_pct + '%' : '—');
      $('btStatProfitFactor').textContent = m.profit_factor != null ? m.profit_factor : '—';
      $('btStatTotalReturn').textContent = (m.total_return_pct != null ? (m.total_return_pct >= 0 ? '+' : '') + m.total_return_pct + '%' : '—');
      $('btStatTotalReturn').style.color = (m.total_return_pct >= 0 ? '#22c55e' : '#ef4444');
      $('btStatMaxDd').textContent = m.max_drawdown_pct != null ? m.max_drawdown_pct + '%' : '—';
      $('btStatSymbols').textContent = m.total_symbols_scanned || '—';

      const trades = data.trades || [];
      if (trades.length === 0) {
        $('btTradesTbody').innerHTML = '<tr><td colspan="10" class="text-center muted" style="padding:20px;">No trades generated for the selected parameters.</td></tr>';
      } else {
        $('btTradesTbody').innerHTML = trades.map(t => {
          const isWin = t.pnl_pts > 0;
          const pnlColor = isWin ? '#22c55e' : '#ef4444';
          const dirColor = t.direction === 'LONG' ? '#22c55e' : '#ef4444';
          return `
            <tr>
              <td>${t.exit_date}</td>
              <td><strong>${t.symbol}</strong></td>
              <td class="muted small">${t.futures_symbol || '—'}</td>
              <td style="color:${dirColor};font-weight:700;">${t.direction}</td>
              <td><span class="badge" style="background:rgba(2,132,199,0.2);color:#38bdf8;">${t.signal_type || 'ENTRY'}</span></td>
              <td>₹${t.entry_price?.toFixed(2)}</td>
              <td>₹${t.exit_price?.toFixed(2)}</td>
              <td style="color:${pnlColor};font-weight:700;">${t.pnl_pct >= 0 ? '+' : ''}${t.pnl_pct?.toFixed(2)}%</td>
              <td style="color:${pnlColor};">₹${t.pnl_pts?.toFixed(2)}</td>
              <td><span class="muted small">${t.exit_reason || '—'}</span></td>
            </tr>
          `;
        }).join('');
      }
      addLog(`[scanner] Backtest complete: ${m.total_trades} trades, ${m.win_rate_pct}% win rate across ${m.total_symbols_scanned} F&O symbols`, 'info');
    } catch (err) {
      addLog('Backtest request failed: ' + err, 'error');
      $('btTradesTbody').innerHTML = `<tr><td colspan="10" class="text-center" style="color:#ef4444;padding:20px;">Request failed: ${err}</td></tr>`;
    } finally {
      btnRunBacktest.disabled = false;
      btnRunBacktest.textContent = '🚀 Run Backtest';
    }
  });
}

// ── Smart Money Dashboard Interactions (Section 10) ────
let _currentSmTab = 'bottom_accumulation';
let _smDataCache = null;

const smTabAcc   = $('smTabAcc');
const smTabDist  = $('smTabDist');
const smTabConf  = $('smTabConf');
const smTabWatch = $('smTabWatch');
const smTableTbody = $('smTableTbody');
const smSectionDesc = $('smSectionDesc');

function _updateSmTabButtons(activeTab) {
  _currentSmTab = activeTab;
  const tabs = [
    { el: smTabAcc, tab: 'bottom_accumulation', desc: 'Institutional accumulation setups near demand zones with rising OBV, positive volume delta, and futures long buildup.' },
    { el: smTabDist, tab: 'top_distribution', desc: 'Institutional distribution setups near supply zones with falling OBV, selling volume expansion, and futures short buildup.' },
    { el: smTabConf, tab: 'confirmed', desc: 'High-confluence (Score ≥ 80) confirmed BUY & SELL futures signals passing all mandatory confirmation filters.' },
    { el: smTabWatch, tab: 'watchlist', desc: 'Stocks approaching demand/supply zones or showing developing volume/OBV structure awaiting full confirmation.' },
  ];
  tabs.forEach(t => {
    if (!t.el) return;
    if (t.tab === activeTab) {
      t.el.className = 'btn btn-sm btn-primary';
      t.el.style.background = '#eab308';
      t.el.style.borderColor = '#ca8a04';
      t.el.style.color = '#000';
      t.el.style.fontWeight = '700';
      if (smSectionDesc) smSectionDesc.textContent = t.desc;
    } else {
      t.el.className = 'btn btn-sm btn-secondary';
      t.el.style.background = '';
      t.el.style.borderColor = '';
      t.el.style.color = '';
      t.el.style.fontWeight = 'normal';
    }
  });
  _renderSmTable();
}

if (smTabAcc) smTabAcc.addEventListener('click', () => _updateSmTabButtons('bottom_accumulation'));
if (smTabDist) smTabDist.addEventListener('click', () => _updateSmTabButtons('top_distribution'));
if (smTabConf) smTabConf.addEventListener('click', () => _updateSmTabButtons('confirmed'));
if (smTabWatch) smTabWatch.addEventListener('click', () => _updateSmTabButtons('watchlist'));

function _renderSmTable() {
  if (!smTableTbody || !_smDataCache) return;
  const list = _smDataCache[_currentSmTab] || [];
  if (list.length === 0) {
    smTableTbody.innerHTML = `<tr><td colspan="11" class="text-center muted" style="padding:18px;">No candidates currently in ${_currentSmTab.replace(/_/g, ' ')}...</td></tr>`;
    return;
  }

  smTableTbody.innerHTML = list.map(item => {
    const isBull = item.direction === 'BULLISH' || (item.category && item.category.includes('ACCUMULATION'));
    const dirColor = isBull ? '#22c55e' : (item.direction === 'BEARISH' || (item.category && item.category.includes('DISTRIBUTION')) ? '#ef4444' : '#facc15');
    const scoreColor = item.score >= 80 ? '#22c55e' : (item.score >= 65 ? '#facc15' : '#9ca3af');
    const distDemand = item.dist_demand_pct != null ? `${item.dist_demand_pct > 0 ? '+' : ''}${item.dist_demand_pct}% to Demand` : '—';
    const distSupply = item.dist_supply_pct != null ? `${item.dist_supply_pct > 0 ? '+' : ''}${item.dist_supply_pct}% to Supply` : '—';
    const zoneDist = isBull ? distDemand : distSupply;

    return `
      <tr>
        <td><strong>${item.symbol}</strong></td>
        <td class="muted small">${item.futures_symbol || '—'}</td>
        <td>₹${item.spot_price != null ? Number(item.spot_price).toFixed(2) : '—'}</td>
        <td><strong style="color:${scoreColor};font-size:12px;">${item.score}/100</strong></td>
        <td><span class="badge" style="background:${isBull ? 'rgba(34,197,94,0.18)' : 'rgba(239,68,68,0.18)'};color:${dirColor};">${item.category}</span></td>
        <td class="muted small">${zoneDist}</td>
        <td><span class="muted small">${item.obv_trend || '—'}</span></td>
        <td>${item.vol_expansion != null ? item.vol_expansion + 'x' : '—'}</td>
        <td><span class="badge" style="background:rgba(234,179,8,0.18);color:#facc15;">${item.buildup || '—'}</span></td>
        <td><span style="color:${item.supertrend === 'UP' ? '#22c55e' : '#ef4444'};font-weight:700;">${item.supertrend || '—'}</span></td>
        <td><span class="muted small">${item.order_flow || '—'}</span></td>
      </tr>
    `;
  }).join('');
}

async function refreshSmartMoneyDashboard() {
  try {
    const res = await fetch('/api/scanner/smart_money');
    const data = await res.json();
    if (data.ok && data.smart_money) {
      _smDataCache = data.smart_money;
      _renderSmTable();
    }
  } catch (e) {}
}

setInterval(refreshSmartMoneyDashboard, 15000);
setTimeout(refreshSmartMoneyDashboard, 2000);

let currentFScenario = '';
let currentFSymbol = 'NIFTY';

window.setFStrategyScenario = function(sc) {
  currentFScenario = sc;
  refreshSustainedBreakoutDashboard();
};

async function refreshSustainedBreakoutDashboard() {
  try {
    const sel = $('fPanelSymbolSelect');
    if (sel && sel.value) currentFSymbol = sel.value;
    let url = `/api/scanner/sustained_breakout?symbol=${encodeURIComponent(currentFSymbol)}`;
    if (currentFScenario) url += `&scenario=${encodeURIComponent(currentFScenario)}`;

    const res = await fetch(url);
    const d = await res.json();
    if (!d.ok || !d.data) return;

    const p1 = d.data.market_trend || {};
    const p2 = d.data.derivatives || {};
    const p3 = d.data.trading_signal || {};

    // Panel 1: Market Trend
    const fPanelSpotPrice = $('fPanelSpotPrice');
    if (fPanelSpotPrice) fPanelSpotPrice.textContent = `${p1.symbol || currentFSymbol}: ₹${p1.spot_price != null ? Number(p1.spot_price).toFixed(2) : '—'}`;
    const fPanelEmaVal = $('fPanelEmaVal');
    if (fPanelEmaVal) fPanelEmaVal.textContent = `${p1.ema10 ?? '—'} / ${p1.ema21 ?? '—'} / ${p1.ema50 ?? '—'}`;
    const fPanelEmaStatus = $('fPanelEmaStatus');
    if (fPanelEmaStatus) {
      const e10 = Number(p1.ema10);
      const e21 = Number(p1.ema21);
      const e50 = Number(p1.ema50);
      const isBull = p1.stacked_bull || p1.ema_trend === 'BULLISH' || (e10 && e21 && e50 && e10 > e21 && e21 > e50);
      const isBear = p1.stacked_bear || p1.ema_trend === 'BEARISH' || (e10 && e21 && e50 && e10 < e21 && e21 < e50);

      if (isBull) {
        fPanelEmaStatus.textContent = 'BULLISH (10>21>50)';
        fPanelEmaStatus.className = 'f-badge f-badge-bull';
      } else if (isBear) {
        fPanelEmaStatus.textContent = 'BEARISH (10<21<50)';
        fPanelEmaStatus.className = 'f-badge f-badge-bear';
      } else {
        fPanelEmaStatus.textContent = 'MIXED / CONSOLIDATION';
        fPanelEmaStatus.className = 'f-badge f-badge-neutral';
      }
    }
    const fPanelSupertrend = $('fPanelSupertrend');
    if (fPanelSupertrend) {
      const stTrend = p1.supertrend_trend || '—';
      const isUp = stTrend === 'UP';
      const stVal = p1.supertrend != null ? Number(p1.supertrend).toFixed(2) : '—';
      fPanelSupertrend.textContent = `${stVal} (${stTrend})`;
      fPanelSupertrend.className = 'f-badge ' + (isUp ? 'f-badge-bull' : (stTrend === 'DOWN' ? 'f-badge-bear' : 'f-badge-neutral'));
    }
    const fPanelAvwap = $('fPanelAvwap');
    if (fPanelAvwap) {
      const avVal = p1.avwap != null ? `₹${Number(p1.avwap).toFixed(2)}` : '—';
      fPanelAvwap.textContent = `${avVal} (${p1.price_vs_avwap || '—'})`;
    }
    const fPanelRange = $('fPanelRange');
    if (fPanelRange) {
      const rVal = p1.resistance != null ? `₹${Number(p1.resistance).toFixed(2)}` : '—';
      const sVal = p1.support != null ? `₹${Number(p1.support).toFixed(2)}` : '—';
      fPanelRange.textContent = `R: ${rVal} | S: ${sVal}`;
    }
    const fPanelVolume = $('fPanelVolume');
    if (fPanelVolume) {
      if (!p1.volume_valid) {
        fPanelVolume.textContent = 'Volume Not Available';
        fPanelVolume.className = 'f-badge f-badge-warn';
      } else {
        const ratio = p1.volume_ratio != null ? `${Number(p1.volume_ratio).toFixed(2)}x` : '—';
        const isExp = p1.volume_ratio >= 1.5;
        fPanelVolume.textContent = `${ratio} (${isExp ? 'Expansion' : 'Normal'})`;
        fPanelVolume.className = 'f-badge ' + (isExp ? 'f-badge-bull' : 'f-badge-neutral');
      }
    }

    // Panel 2: Derivatives Confirmation
    const fPanelFuturesLtp = $('fPanelFuturesLtp');
    if (fPanelFuturesLtp) fPanelFuturesLtp.textContent = `FUT: ₹${p2.futures_price != null ? Number(p2.futures_price).toFixed(2) : '—'}`;
    const fPanelFutSym = $('fPanelFutSym');
    if (fPanelFutSym) fPanelFutSym.textContent = p2.futures_symbol || '—';
    const fPanelBuildup = $('fPanelBuildup');
    if (fPanelBuildup) {
      const bu = p2.buildup || 'NEUTRAL';
      fPanelBuildup.textContent = bu.replace(/_/g, ' ');
      const isLongB = bu === 'LONG_BUILDUP';
      const isShortB = bu === 'SHORT_BUILDUP';
      fPanelBuildup.className = 'f-badge ' + (isLongB ? 'f-badge-bull' : (isShortB ? 'f-badge-bear' : 'f-badge-neutral'));
    }
    const fPanelOi = $('fPanelOi');
    if (fPanelOi) {
      const oiStr = p2.current_oi != null ? Number(p2.current_oi).toLocaleString('en-IN') : '—';
      const chgStr = p2.oi_change_pct != null ? ` (${p2.oi_change_pct > 0 ? '+' : ''}${p2.oi_change_pct}%)` : '';
      fPanelOi.textContent = `${oiStr}${chgStr}`;
    }
    const fPanelOptionsOi = $('fPanelOptionsOi');
    if (fPanelOptionsOi) {
      const cStr = p2.call_oi != null ? Number(p2.call_oi).toLocaleString('en-IN') : '—';
      const pStr = p2.put_oi != null ? Number(p2.put_oi).toLocaleString('en-IN') : '—';
      fPanelOptionsOi.textContent = `C: ${cStr} | P: ${pStr}`;
    }
    const fPanelPcr = $('fPanelPcr');
    if (fPanelPcr) {
      const biasLabel = (p2.market_bias || 'BALANCED').replace(/_/g, ' ');
      fPanelPcr.textContent = `PCR ${p2.pcr ?? '—'} • ${biasLabel}`;
      const isBullBias = p2.market_bias === 'BULLISH_WRITING';
      const isBearBias = p2.market_bias === 'BEARISH_WRITING';
      fPanelPcr.className = 'f-badge ' + (isBullBias ? 'f-badge-bull' : (isBearBias ? 'f-badge-bear' : 'f-badge-neutral'));
    }
    const fPanelDataValid = $('fPanelDataValid');
    if (fPanelDataValid) {
      const isValid = !!p2.oi_valid;
      fPanelDataValid.textContent = isValid ? '✅ F&O Verified' : '⚠️ Missing / Inactive';
      fPanelDataValid.className = 'f-badge ' + (isValid ? 'f-badge-bull' : 'f-badge-warn');
    }

    // Panel 3: Trading Signal & Targets
    const score = p3.confidence_score ?? 0;
    const fPanelSignalScore = $('fPanelSignalScore');
    if (fPanelSignalScore) {
      fPanelSignalScore.textContent = `Score: ${score} / 100`;
      fPanelSignalScore.className = 'f-panel-pill ' + (score >= 75 ? 'f-pill-green' : 'f-pill-score');
    }
    const fPanelSignalBadge = $('fPanelSignalBadge');
    if (fPanelSignalBadge) {
      const dir = p3.direction || 'WAIT';
      const isLong = dir === 'LONG';
      const isShort = dir === 'SHORT';
      fPanelSignalBadge.textContent = isLong ? '▲ LONG (BUY)' : (isShort ? '▼ SHORT (SELL)' : 'WAIT / NO TRADE');
      fPanelSignalBadge.className = isLong ? 'f-signal-badge-long' : (isShort ? 'f-signal-badge-short' : 'f-signal-badge-wait');
    }
    const fPanelSetupStatus = $('fPanelSetupStatus');
    if (fPanelSetupStatus) fPanelSetupStatus.textContent = p3.setup_status || 'Awaiting Setup';
    const fPanelEntry = $('fPanelEntry');
    if (fPanelEntry) fPanelEntry.textContent = p3.entry_price != null ? `₹${Number(p3.entry_price).toFixed(2)}` : '—';
    const fPanelSl = $('fPanelSl');
    if (fPanelSl) fPanelSl.textContent = p3.stop_loss != null ? `₹${Number(p3.stop_loss).toFixed(2)}` : '—';
    const fPanelTargets = $('fPanelTargets');
    if (fPanelTargets) {
      const t1 = p3.target1 != null ? `₹${Number(p3.target1).toFixed(2)}` : '—';
      const t2 = p3.target2 != null ? `₹${Number(p3.target2).toFixed(2)}` : '—';
      fPanelTargets.textContent = `${t1} / ${t2}`;
    }
    const fPanelRr = $('fPanelRr');
    if (fPanelRr) fPanelRr.textContent = p3.risk_reward || '1:1.5';

    const fPanelReasonsFor = $('fPanelReasonsFor');
    if (fPanelReasonsFor) {
      const list = p3.reasons_for || [];
      fPanelReasonsFor.innerHTML = list.map(r => `<div>✔ ${r}</div>`).join('');
    }
    const fPanelReasonsAgainst = $('fPanelReasonsAgainst');
    if (fPanelReasonsAgainst) {
      const list = p3.reasons_against || [];
      fPanelReasonsAgainst.innerHTML = list.map(r => `<div>✖ ${r}</div>`).join('');
    }

    // ── Update Top KPI Cards Dynamically ──
    const kpiSent = $('kpiSentiment');
    if (kpiSent) {
      const isLong = p3.direction === 'LONG';
      const isShort = p3.direction === 'SHORT';

      if (isLong) {
        kpiSent.textContent = `BULLISH (${score})`;
        kpiSent.style.color = '#2dce89';
      } else if (isShort) {
        kpiSent.textContent = `BEARISH (${score})`;
        kpiSent.style.color = '#f5365c';
      } else if (score >= 65 && p1.price_vs_avwap === 'ABOVE') {
        kpiSent.textContent = `BULLISH BIAS (${score})`;
        kpiSent.style.color = '#2dce89';
      } else if (score <= 35 || p1.price_vs_avwap === 'BELOW') {
        kpiSent.textContent = `BEARISH BIAS (${score})`;
        kpiSent.style.color = '#f5365c';
      } else if (score > 0) {
        kpiSent.textContent = `NEUTRAL (${score})`;
        kpiSent.style.color = '#fb6340';
      } else if (p1.spot_price != null) {
        kpiSent.textContent = 'NEUTRAL';
        kpiSent.style.color = '#fb6340';
      }
    }

    const kpiVwap = $('kpiVwapStatus');
    if (kpiVwap) {
      const isBelow = p1.price_vs_avwap === 'BELOW';
      const isAbove = p1.price_vs_avwap === 'ABOVE';
      kpiVwap.textContent = isBelow ? '↓ Below AVWAP' : (isAbove ? '↑ Above AVWAP' : 'Intraday VWAP');
      kpiVwap.className = 'argon-trend ' + (isAbove ? 'text-success' : (isBelow ? 'text-danger' : 'text-warning'));
    }

    const kpiAvwap = $('kpiAvwapVal');
    if (kpiAvwap) {
      if (p1.avwap != null) {
        kpiAvwap.textContent = `AVWAP ₹${Number(p1.avwap).toFixed(2)}`;
      } else if (p1.spot_price != null) {
        kpiAvwap.textContent = `Spot ₹${Number(p1.spot_price).toFixed(2)}`;
      }
    }

    if (p2.pcr != null) {
      const kpiPcr = $('kpiPcrVal');
      if (kpiPcr) kpiPcr.textContent = Number(p2.pcr).toFixed(2);
      const kpiBias = $('kpiPcrBias');
      if (kpiBias) {
        const isBullPcr = p2.pcr >= 1.1;
        const isBearPcr = p2.pcr <= 0.9;
        kpiBias.textContent = isBullPcr ? '↑ Bullish' : (isBearPcr ? '↓ Bearish' : '→ Neutral');
        kpiBias.className = 'argon-trend ' + (isBullPcr ? 'text-success' : (isBearPcr ? 'text-danger' : 'text-warning'));
      }
      const kpiW = $('kpiWalls');
      if (kpiW) {
        kpiW.textContent = p2.market_bias ? p2.market_bias.replace(/_/g, ' ') : (p2.pcr >= 1.0 ? 'Put Writing Dominant' : 'Call Writing Dominant');
      }
    }

    // ── Card 4: LAST SIGNAL (replace static SCANNING) ──────────────
    const kpiScanVal   = $('kpiScannerVal');
    const kpiStratLine = $('kpiActiveStrategies');
    const kpiSigCount  = $('kpiSignalsCount');
    const signalDir    = p3.direction || 'NO TRADE';
    const signalScore  = p3.confidence_score != null ? p3.confidence_score : (p3.score != null ? p3.score : score);
    const isLongSig    = signalDir === 'LONG';
    const isShortSig   = signalDir === 'SHORT';
    const isNoTrade    = !isLongSig && !isShortSig;

    if (kpiScanVal) {
      if (isLongSig) {
        kpiScanVal.textContent  = '▲ LONG';
        kpiScanVal.style.color  = '#2dce89';
      } else if (isShortSig) {
        kpiScanVal.textContent  = '▼ SHORT';
        kpiScanVal.style.color  = '#f5365c';
      } else {
        kpiScanVal.textContent  = 'NO TRADE';
        kpiScanVal.style.color  = '#fb6340';
      }
    }
    if (kpiStratLine) {
      const sym   = p1.symbol || currentFSymbol || 'NIFTY';
      const scoreLabel = `Score: ${signalScore}/100`;
      kpiStratLine.textContent  = `${scoreLabel} • ${sym}`;
      kpiStratLine.className    = 'argon-trend ' + (isLongSig ? 'text-success' : (isShortSig ? 'text-danger' : 'text-warning'));
    }
    if (kpiSigCount) {
      const setup = p3.setup_status || 'Awaiting Setup';
      const totalSigs = _scannerSignals.length;
      kpiSigCount.textContent = totalSigs > 0 ? `${totalSigs} Signals Active` : setup;
    }
  } catch (e) {}
}

setInterval(refreshSustainedBreakoutDashboard, 3000);
setTimeout(refreshSustainedBreakoutDashboard, 1000);

// ── Strategy G: GTI Smart Money Trader ──────────────────────────────────────
let currentGtiSymbol = 'NIFTY';
let currentGtiScenario = '';

window.setGtiStrategyScenario = function(sc) {
  currentGtiScenario = (sc === 'dynamic' ? '' : sc);
  refreshGtiDashboard();
};

window.onGtiSymbolChanged = function() {
  const sel = $('gtiSymbolSelect');
  if (sel && sel.value) {
    currentGtiSymbol = sel.value;
  }
  currentGtiScenario = '';
  refreshGtiDashboard();
};

async function refreshGtiDashboard() {
  try {
    const sel = $('gtiSymbolSelect');
    if (sel && sel.value) {
      if (currentGtiSymbol !== sel.value) {
        currentGtiSymbol = sel.value;
        currentGtiScenario = '';
      }
    }
    let url = `/api/scanner/gti?symbol=${encodeURIComponent(currentGtiSymbol)}`;
    if (currentGtiScenario) url += `&scenario=${encodeURIComponent(currentGtiScenario)}`;

    const res = await fetch(url);
    const d = await res.json();
    if (!d.ok || !d.data) return;

    const data = d.data;
    const gtiStatus = data.gti_status || (data.current_candle_color ? data : {});
    const signal = data.signal || (data.direction ? data : {});
    const opt = data.suggested_option || {};
    const tail = data.candles_tail || data.classified_candles_tail || [];

    // Panel 1: Candle Engine
    const gtiSpotPrice = $('gtiSpotPrice');
    if (gtiSpotPrice) {
      const sp = gtiStatus.spot_price != null ? Number(gtiStatus.spot_price).toFixed(2) : '—';
      gtiSpotPrice.textContent = `${gtiStatus.symbol || currentGtiSymbol}: ₹${sp}`;
    }

    const gtiCurrentCandleBadge = $('gtiCurrentCandleBadge');
    if (gtiCurrentCandleBadge) {
      const color = gtiStatus.current_candle_color || 'NORMAL';
      if (color === 'YELLOW') {
        gtiCurrentCandleBadge.textContent = '🟡 YELLOW (Accumulation)';
        gtiCurrentCandleBadge.className = 'f-badge gti-badge-yellow';
      } else if (color === 'BLUE') {
        gtiCurrentCandleBadge.textContent = '🔵 BLUE (Bullish Momentum)';
        gtiCurrentCandleBadge.className = 'f-badge gti-badge-blue';
      } else if (color === 'BLACK') {
        gtiCurrentCandleBadge.textContent = '⚫ BLACK (Bearish Momentum)';
        gtiCurrentCandleBadge.className = 'f-badge gti-badge-black';
      } else if (color === 'GREEN') {
        gtiCurrentCandleBadge.textContent = '🟢 GREEN (Standard Bullish)';
        gtiCurrentCandleBadge.className = 'f-badge f-badge-bull';
      } else {
        gtiCurrentCandleBadge.textContent = '🔴 RED (Standard Bearish)';
        gtiCurrentCandleBadge.className = 'f-badge f-badge-bear';
      }
    }

    const gtiYellowStatus = $('gtiYellowStatus');
    if (gtiYellowStatus) {
      if (gtiStatus.has_recent_yellow) {
        gtiYellowStatus.innerHTML = '<span style="color:#d97706;font-weight:700;">🟡 Yellow Candle Found (Smart Money Base Active)</span>';
      } else {
        gtiYellowStatus.textContent = 'Awaiting Yellow Accumulation Candle';
      }
    }

    const gtiYellowLevels = $('gtiYellowLevels');
    if (gtiYellowLevels) {
      const yh = gtiStatus.yellow_candle_high != null ? `H: ₹${Number(gtiStatus.yellow_candle_high).toFixed(2)}` : 'H: —';
      const yl = gtiStatus.yellow_candle_low != null ? `L: ₹${Number(gtiStatus.yellow_candle_low).toFixed(2)}` : 'L: —';
      gtiYellowLevels.textContent = `${yh} | ${yl}`;
    }

    const gtiVolRatio = $('gtiVolRatio');
    if (gtiVolRatio) {
      const vr = gtiStatus.vol_ratio != null ? `${Number(gtiStatus.vol_ratio).toFixed(2)}x` : '—';
      const isSpike = (gtiStatus.vol_ratio || 0) >= 1.45;
      gtiVolRatio.textContent = `${vr} ${isSpike ? '(Volume Spike Verified)' : '(Normal Volume)'}`;
      gtiVolRatio.className = 'f-badge ' + (isSpike ? 'f-badge-bull' : 'f-badge-neutral');
    }

    const gtiAtrVal = $('gtiAtrVal');
    if (gtiAtrVal) {
      const atr = gtiStatus.atr != null ? Number(gtiStatus.atr).toFixed(2) : '—';
      gtiAtrVal.textContent = `ATR: ${atr} pts`;
    }

    // Mini candle stream tail
    const gtiCandlesTail = $('gtiCandlesTail');
    if (gtiCandlesTail && tail && tail.length > 0) {
      gtiCandlesTail.innerHTML = tail.map(c => {
        let bg = '#94a3b8';
        let dot = '⚪';
        if (c.color === 'YELLOW') { bg = '#fef08a'; dot = '🟡'; }
        else if (c.color === 'BLUE') { bg = '#dbeafe'; dot = '🔵'; }
        else if (c.color === 'BLACK') { bg = '#1e293b;color:#f8fafc'; dot = '⚫'; }
        else if (c.color === 'GREEN') { bg = '#dcfce7'; dot = '🟢'; }
        else if (c.color === 'RED') { bg = '#fee2e2'; dot = '🔴'; }
        return `<span style="font-size:10px;padding:2px 6px;border-radius:4px;background:${bg};font-weight:700;display:inline-flex;align-items:center;gap:2px;" title="${c.label || ''}">${dot} ${c.color}</span>`;
      }).join('');
    }

    // Panel 2: Signal & Option Suggestion
    const gtiSignalBadge = $('gtiSignalBadge');
    if (gtiSignalBadge) {
      const dir = signal.direction || 'WAIT';
      if (dir === 'BUY_CALL') {
        gtiSignalBadge.textContent = '🔵 BUY CALL (CONFIRMED)';
        gtiSignalBadge.className = 'f-badge gti-signal-call';
      } else if (dir === 'BUY_PUT') {
        gtiSignalBadge.textContent = '⚫ BUY PUT (CONFIRMED)';
        gtiSignalBadge.className = 'f-badge gti-signal-put';
      } else if (dir === 'ACCUMULATION') {
        gtiSignalBadge.textContent = '🟡 SMART MONEY ACCUMULATION';
        gtiSignalBadge.className = 'f-badge gti-signal-acc';
      } else {
        gtiSignalBadge.textContent = 'WAIT / NO TRADE';
        gtiSignalBadge.className = 'f-badge f-signal-badge-wait';
      }
    }

    const gtiSignalDesc = $('gtiSignalDesc');
    if (gtiSignalDesc) {
      gtiSignalDesc.textContent = signal.signal_status || 'Awaiting setup';
    }

    const gtiSignalConf = $('gtiSignalConf');
    if (gtiSignalConf) {
      const conf = signal.confidence || 'LOW';
      gtiSignalConf.textContent = `CONFIDENCE: ${conf}`;
      if (conf === 'HIGH') gtiSignalConf.className = 'gti-conf-high';
      else if (conf === 'MEDIUM') gtiSignalConf.className = 'gti-conf-med';
      else gtiSignalConf.className = 'gti-conf-low';
    }

    const gtiOptSymbol = $('gtiOptSymbol');
    if (gtiOptSymbol) {
      gtiOptSymbol.textContent = opt.tradingsymbol || (opt.atm_strike ? `${currentGtiSymbol} ${opt.atm_strike} CE/PE` : '—');
    }

    const isConfirmed = (signal.direction === 'BUY_CALL' || signal.direction === 'BUY_PUT');

    const gtiOptLtp = $('gtiOptLtp');
    if (gtiOptLtp) {
      if (opt.estimated_ltp != null) {
        const suffix = isConfirmed ? '' : ' (Est. ATM)';
        gtiOptLtp.textContent = `₹${Number(opt.estimated_ltp).toFixed(2)}${suffix}`;
      } else {
        gtiOptLtp.textContent = '₹—';
      }
    }

    const gtiOptGreeks = $('gtiOptGreeks');
    if (gtiOptGreeks) {
      const dVal = opt.delta != null ? opt.delta : (isConfirmed ? '—' : '±0.50');
      const ivVal = opt.iv != null ? `${opt.iv}%` : '14.5%';
      gtiOptGreeks.textContent = `Δ: ${dVal} | IV: ${ivVal}`;
    }

    const gtiOptSl = $('gtiOptSl');
    if (gtiOptSl) {
      if (opt.option_stop_loss != null) {
        gtiOptSl.textContent = `₹${Number(opt.option_stop_loss).toFixed(2)} (-22% SL)`;
      } else {
        gtiOptSl.textContent = '—';
      }
    }

    const gtiOptTarget = $('gtiOptTarget');
    if (gtiOptTarget) {
      if (opt.option_target != null) {
        gtiOptTarget.textContent = `₹${Number(opt.option_target).toFixed(2)} (1:2 R:R)`;
      } else {
        gtiOptTarget.textContent = '—';
      }
    }

    // Panel 3: Risk & Filters
    const gtiSpotLevels = $('gtiSpotLevels');
    if (gtiSpotLevels) {
      if (signal.direction === 'BUY_CALL' || signal.direction === 'BUY_PUT') {
        const ep = signal.entry_price != null ? `Entry: ₹${Number(signal.entry_price).toFixed(2)}` : 'Entry: —';
        const sl = signal.structure_stop_loss != null ? `SL: ₹${Number(signal.structure_stop_loss).toFixed(2)}` : 'SL: —';
        const t2 = signal.target2 != null ? `Tgt: ₹${Number(signal.target2).toFixed(2)}` : 'Tgt: —';
        gtiSpotLevels.textContent = `${ep} | ${sl} | ${t2}`;
      } else if (signal.direction === 'ACCUMULATION') {
        const yh = gtiStatus.yellow_candle_high != null ? Number(gtiStatus.yellow_candle_high).toFixed(2) : (signal.entry_price != null ? Number(signal.entry_price).toFixed(2) : null);
        const yl = gtiStatus.yellow_candle_low != null ? Number(gtiStatus.yellow_candle_low).toFixed(2) : (signal.structure_stop_loss != null ? Number(signal.structure_stop_loss).toFixed(2) : null);
        if (yh && yl) {
          gtiSpotLevels.textContent = `Bull: >₹${yh} | Bear: <₹${yl} (SL Opposite | 1:2 R:R)`;
        } else {
          const ep = signal.entry_price != null ? `Ref H: ₹${Number(signal.entry_price).toFixed(2)}` : '—';
          const sl = signal.structure_stop_loss != null ? `Ref L: ₹${Number(signal.structure_stop_loss).toFixed(2)}` : '—';
          gtiSpotLevels.textContent = `Range: ${sl} - ${ep} (1:2 R:R Planned)`;
        }
      } else {
        const ep = signal.entry_price != null ? `Ref H: ₹${Number(signal.entry_price).toFixed(2)}` : '—';
        const sl = signal.structure_stop_loss != null ? `Ref L: ₹${Number(signal.structure_stop_loss).toFixed(2)}` : '—';
        gtiSpotLevels.textContent = `Range: ${sl} - ${ep} (1:2 R:R Planned)`;
      }
    }

    const gtiFilterBadge = $('gtiFilterBadge');
    if (gtiFilterBadge) {
      const isFiltered = !!gtiStatus.filter_active;
      gtiFilterBadge.textContent = isFiltered ? 'FILTER PAUSED' : 'ALL FILTERS PASS';
      gtiFilterBadge.className = 'f-panel-pill ' + (isFiltered ? 'f-pill-score' : 'f-pill-green');
    }

    const gtiTimeFilterStatus = $('gtiTimeFilterStatus');
    if (gtiTimeFilterStatus) {
      const isOpen = !!gtiStatus.time_window_open;
      gtiTimeFilterStatus.textContent = gtiStatus.time_window_status || (isOpen ? 'Trading Window Open' : 'Closed');
      gtiTimeFilterStatus.className = 'f-value ' + (isOpen ? 'gti-filter-pass' : 'gti-filter-paused');
    }

    const gtiAtrVolFilterStatus = $('gtiAtrVolFilterStatus');
    if (gtiAtrVolFilterStatus) {
      const reasons = gtiStatus.filter_reasons || [];
      const hasVolFilter = reasons.some(r => r.toLowerCase().includes('volume'));
      const hasAtrFilter = reasons.some(r => r.toLowerCase().includes('volatility') || r.toLowerCase().includes('atr'));
      if (hasAtrFilter) {
        gtiAtrVolFilterStatus.textContent = 'Paused (Low Volatility Filter Active)';
        gtiAtrVolFilterStatus.className = 'f-value gti-filter-paused';
      } else if (hasVolFilter) {
        gtiAtrVolFilterStatus.textContent = 'Paused (Low Volume < 50% 20-MA)';
        gtiAtrVolFilterStatus.className = 'f-value gti-filter-paused';
      } else {
        const atr = gtiStatus.atr != null ? Number(gtiStatus.atr).toFixed(1) : '—';
        const vr = gtiStatus.vol_ratio != null ? `${Number(gtiStatus.vol_ratio).toFixed(2)}x` : '1.0x';
        gtiAtrVolFilterStatus.textContent = `Approved (ATR: ${atr} pts | Vol: ${vr})`;
        gtiAtrVolFilterStatus.className = 'f-value gti-filter-pass';
      }
    }

    const gtiAdxFilterStatus = $('gtiAdxFilterStatus');
    if (gtiAdxFilterStatus) {
      const mStatus = gtiStatus.market_status || 'NORMAL';
      const adxNum = gtiStatus.adx != null ? gtiStatus.adx : '—';
      gtiAdxFilterStatus.textContent = `${mStatus} (ADX: ${adxNum})`;
      gtiAdxFilterStatus.className = 'f-value ' + (mStatus === 'SIDEWAYS' ? 'gti-filter-paused' : 'gti-filter-pass');
    }

    const gtiFilterReasonsBox = $('gtiFilterReasonsBox');
    if (gtiFilterReasonsBox) {
      const reasons = gtiStatus.filter_reasons || [];
      if (reasons.length > 0) {
        gtiFilterReasonsBox.innerHTML = reasons.map(r => `<div>⚠️ ${r}</div>`).join('');
      } else {
        gtiFilterReasonsBox.innerHTML = '';
      }
    }
  } catch (e) {}
}

setInterval(refreshGtiDashboard, 3000);
setTimeout(refreshGtiDashboard, 1200);

// ── Page-load Bootstrap ─────────────────────────────────────────────────────
// If the server already knows we're logged in (from token.json restore),
// immediately activate all pollers without waiting for a SocketIO event.
(function bootstrapOnLoad() {
  if (window.SERVER_LOGGED_IN === true) {
    // Trigger full login state: starts LTP poller, enables buttons, etc.
    setLoggedIn(true, window.SERVER_USER_NAME || '');
    // Also kick off chart and reports
    setTimeout(() => {
      loadSpotChart();
      loadReports();
    }, 500);
  } else {
    // Not logged in via server — do a quick /api/status check on load
    fetch('/api/status').then(r => r.json()).then(d => {
      if (d.logged_in) {
        setLoggedIn(true, d.user_name || '');
        setTimeout(() => { loadSpotChart(); loadReports(); }, 500);
      }
    }).catch(() => {});
  }
})();

// ── Live Kite Positions & MTM Risk Guardian ──────────────────────────────────
function renderGuardianState(st) {
  if (!st) return;
  const cfg = st.config || {};
  const positions = st.positions || [];
  const closedPositions = st.closed_positions || [];

  const fundsEl = $('guardianAvailableFunds');
  if (fundsEl) {
    const fVal = st.available_funds != null ? Number(st.available_funds) : (st.combined && st.combined.available_funds != null ? Number(st.combined.available_funds) : null);
    fundsEl.textContent = fVal != null ? `₹${fVal.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}` : '—';
  }
  if ($('gdLastCheckTime')) {
    $('gdLastCheckTime').textContent = new Date().toLocaleTimeString('en-IN', { hour12: true });
  }
  if ($('gdRiskStatusText')) {
    $('gdRiskStatusText').textContent = st.trailing_active ? 'Trailing SL Locked' : ((st.positions && st.positions.length) ? 'Protecting Active' : 'All systems normal');
    $('gdRiskStatusText').style.color = st.trailing_active ? '#10b981' : '#38bdf8';
  }
  if ($('gdHeroSpotTicker')) {
    $('gdHeroSpotTicker').textContent = 'LIVE SPOT · NIFTY 50';
  }
  if ($('gdHeroSpotLtp')) {
    if (st.nifty_spot != null && isFinite(Number(st.nifty_spot))) {
      $('gdHeroSpotLtp').textContent = `₹${Number(st.nifty_spot).toFixed(2)}`;
    } else if (st.nifty_fut != null && isFinite(Number(st.nifty_fut))) {
      $('gdHeroSpotLtp').textContent = `₹${Number(st.nifty_fut).toFixed(2)}`;
    }
  }
  if ($('gdHeroSpotSub')) {
    if (st.nifty_fut != null && isFinite(Number(st.nifty_fut))) {
      $('gdHeroSpotSub').textContent = `FUT: ₹${Number(st.nifty_fut).toFixed(2)} · NSE / BSE`;
    } else {
      $('gdHeroSpotSub').textContent = 'NSE / BSE';
    }
  }

  const mtmEl = $('guardianCurrentMtm');
  if (mtmEl) {
    const m = Number(st.current_mtm || 0);
    mtmEl.textContent = `${m >= 0 ? '+' : ''}₹${m.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
    mtmEl.style.color = m > 0 ? '#059669' : (m < 0 ? '#dc2626' : '#0f172a');
  }

  const dayEl = $('guardianDayPnl');
  if (dayEl) {
    const dPnl = Number(st.day_total_pnl || 0);
    dayEl.textContent = `${dPnl >= 0 ? '+' : ''}₹${dPnl.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
    dayEl.style.color = dPnl > 0 ? '#059669' : (dPnl < 0 ? '#dc2626' : '#0f172a');
  }

  const peakEl = $('guardianPeakMtm');
  if (peakEl) {
    const pk = Number(st.peak_mtm || 0);
    peakEl.textContent = `₹${pk.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
  }

  const slEl = $('guardianActiveSl');
  if (slEl) {
    if (st.trailing_active && st.trailing_sl_level != null) {
      const tsl = Number(st.trailing_sl_level);
      slEl.textContent = `TRAIL: ${tsl >= 0 ? '+' : ''}₹${tsl.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
      slEl.style.color = '#0284c7';
    } else if (cfg.mtm_sl_enabled) {
      slEl.textContent = `-₹${Number(cfg.max_loss || 4000).toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
      slEl.style.color = '#dc2626';
    } else {
      slEl.textContent = 'SL OFF';
      slEl.style.color = '#64748b';
    }
  }

  const badgeEl = $('guardianStatusBadge');
  if (badgeEl) {
    if (st.trailing_active) {
      badgeEl.textContent = '🔒 TRAILING SL ACTIVE';
      badgeEl.className = 'badge badge-info';
    } else if (positions.length > 0) {
      badgeEl.textContent = `🛡️ PROTECTING ${positions.length} POSITION${positions.length > 1 ? 'S' : ''}`;
      badgeEl.className = 'badge badge-success';
    } else if (st.running) {
      badgeEl.textContent = '🛡️ ARMED & MONITORING';
      badgeEl.className = 'badge badge-success';
    } else {
      badgeEl.textContent = 'PAUSED (LOGIN REQUIRED)';
      badgeEl.className = 'badge badge-neutral';
    }
  }

  const tbody = $('guardianPositionsTbody');
  if (tbody) {
    if (positions.length === 0 && closedPositions.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="muted" style="text-align:center;padding:12px;">No open or closed positions detected in Kite today. Monitoring continuously...</td></tr>';
    } else {
      const openRows = positions.map(p => {
        const pnl = Number(p.pnl || 0);
        const pct = Number(p.pnl_pct || 0);
        const pnlColor = pnl >= 0 ? '#059669' : '#dc2626';
        const sideBadge = p.side === 'LONG'
          ? '<span class="badge badge-success" style="font-size:10px;">LONG</span>'
          : '<span class="badge badge-danger" style="font-size:10px;">SHORT</span>';
        const simTag = p.simulated ? ' <span class="badge badge-neutral" style="font-size:9px;">SIM</span>' : '';
        const accTag = p.account_label ? ` <span class="badge badge-info" style="font-size:9px;">${p.account_label}</span>` : '';
        const slTxt = p.sl_price != null ? `₹${Number(p.sl_price).toFixed(2)}` : '—';
        const safeKey = encodeURIComponent(p.key || '');
        const safeSym = encodeURIComponent(p.tradingsymbol || '');
        const accId = encodeURIComponent(p.account_id || currentGuardianAccountId || 'primary');
        return `<tr>
          <td><strong>${p.tradingsymbol}</strong>${accTag}${simTag}</td>
          <td>${sideBadge}</td>
          <td><strong>${p.quantity}</strong></td>
          <td>₹${Number(p.average_price || 0).toFixed(2)}</td>
          <td>₹${Number(p.last_price || 0).toFixed(2)}</td>
          <td style="font-weight:800;color:${pnlColor};">${pnl >= 0 ? '+' : ''}₹${pnl.toFixed(2)}</td>
          <td style="font-weight:700;color:${pnlColor};">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</td>
          <td style="color:#dc2626;font-weight:700;">${slTxt}</td>
          <td><button type="button" class="btn btn-danger btn-sm" onclick="guardianExitPosition('${safeKey}', '${safeSym}', '${accId}')" style="padding:2px 8px;font-size:11px;font-weight:700;">Exit</button></td>
        </tr>`;
      });

      const closedRows = closedPositions.map(p => {
        const pnl = Number(p.pnl || 0);
        const pct = Number(p.pnl_pct || 0);
        const pnlColor = pnl >= 0 ? '#059669' : '#dc2626';
        const simTag = p.simulated ? ' <span class="badge badge-neutral" style="font-size:9px;">SIM</span>' : '';
        const accTag = p.account_label ? ` <span class="badge badge-info" style="font-size:9px;">${p.account_label}</span>` : '';
        const tradedTxt = p.traded_qty ? `0 (${p.traded_qty})` : '0';
        const liveLtpTxt = `₹${Number(p.last_price || 0).toFixed(2)}`;
        const exitSub = p.exit_price != null && Number(p.exit_price) > 0
          ? `<div style="font-size:10px;color:#64748b;">Exit: ₹${Number(p.exit_price).toFixed(2)}</div>`
          : '';
        return `<tr style="opacity:0.85;background:#f8fafc;">
          <td><strong>${p.tradingsymbol}</strong>${accTag}${simTag}</td>
          <td><span class="badge badge-neutral" style="font-size:10px;background:#e2e8f0;color:#475569;">CLOSED (${p.prev_side || 'FLAT'})</span></td>
          <td>${tradedTxt}</td>
          <td>₹${Number(p.average_price || 0).toFixed(2)}</td>
          <td><strong>${liveLtpTxt}</strong>${exitSub}</td>
          <td style="font-weight:800;color:${pnlColor};">${pnl >= 0 ? '+' : ''}₹${pnl.toFixed(2)}</td>
          <td style="font-weight:700;color:${pnlColor};">${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%</td>
          <td class="muted">—</td>
          <td><span class="badge badge-neutral" style="font-size:10px;color:#475569;">SQUARED OFF</span></td>
        </tr>`;
      });

      tbody.innerHTML = openRows.concat(closedRows).join('');
    }
  }

  const evBox = $('guardianEventsBox');
  if (evBox && st.events && st.events.length) {
    evBox.innerHTML = st.events.slice(0, 4).map(ev =>
      `<span style="background:#f8fafc;border:1px solid #e2e8f0;padding:2px 8px;border-radius:4px;"><strong>[${ev.time}]</strong> ${ev.message}</span>`
    ).join('');
  }

  // Render Individual Per-Account MTM & SL Cards
  const cardsEl = $('guardianPerAccountCards');
  const accList = st.accounts || window._kiteAccounts || [];
  if (cardsEl && Array.isArray(accList)) {
    const loggedMap = {};
    (st.accounts || []).forEach(a => { loggedMap[a.account_id] = a; });
    const cfgAccs = (window._kiteAccounts && window._kiteAccounts.length > 0) ? window._kiteAccounts : (st.accounts || []);
    cardsEl.innerHTML = cfgAccs.map(a => {
      const aid = a.id || a.account_id;
      const live = loggedMap[aid] || a;
      const isLogged = !!live.logged_in;
      const isSel = currentGuardianAccountId === aid;
      const m = Number(live.current_mtm || 0);
      const dPnl = Number(live.day_total_pnl || 0);
      const pk = Number(live.peak_mtm || 0);
      const lCfg = live.config || a;
      let slStr = 'SL OFF';
      let slCol = '#64748b';
      if (live.trailing_active && live.trailing_sl_level != null) {
        const tsl = Number(live.trailing_sl_level);
        slStr = `TRAIL ${tsl >= 0 ? '+' : ''}₹${tsl.toFixed(0)}`;
        slCol = '#0284c7';
      } else if (lCfg.mtm_sl_enabled !== false) {
        slStr = `-₹${Number(lCfg.max_loss || 2500).toFixed(0)}`;
        slCol = '#dc2626';
      }
      const mCol = m > 0 ? '#059669' : (m < 0 ? '#dc2626' : '#0f172a');
      const dCol = dPnl > 0 ? '#059669' : (dPnl < 0 ? '#dc2626' : '#0f172a');
      const borderCol = isSel ? '#0284c7' : '#e2e8f0';
      const bgCol = isSel ? '#f0f9ff' : '#ffffff';
      return `<div onclick="selectGuardianAccount('${aid}')" style="cursor:pointer;padding:10px 12px;border-radius:8px;border:2px solid ${borderCol};background:${bgCol};display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <strong style="font-size:12px;color:#0f172a;">${isLogged ? '🟢' : '⚪'} ${live.user_name || a.label || aid}</strong>
          <div style="display:flex;align-items:center;gap:4px;">
            <span class="badge ${a.dry_run ? 'badge-neutral' : (isMarketOpenIST() ? 'badge-success live-blink-badge' : 'mkt-closed-badge')}" style="font-size:9px;">${a.dry_run ? 'SIM' : (isMarketOpenIST() ? 'LIVE' : 'CLOSED')}</span>
            ${isLogged ? `<button type="button" class="btn btn-danger btn-sm" onclick="event.stopPropagation(); guardianExitAccount('${aid}')" style="padding:1px 6px;font-size:10px;font-weight:700;">Exit All</button>` : ''}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;font-size:11px;">
          <div><div style="font-size:9px;color:#64748b;font-weight:700;">FUNDS</div><strong style="color:#38bdf8;">${live.available_funds != null ? '₹' + Number(live.available_funds).toLocaleString('en-IN',{maximumFractionDigits:0}) : '—'}</strong></div>
          <div><div style="font-size:9px;color:#64748b;font-weight:700;">OPEN MTM</div><strong style="color:${mCol};">${m >= 0 ? '+' : ''}₹${m.toFixed(0)}</strong></div>
          <div><div style="font-size:9px;color:#64748b;font-weight:700;">DAY P&amp;L</div><strong style="color:${dCol};">${dPnl >= 0 ? '+' : ''}₹${dPnl.toFixed(0)}</strong></div>
          <div><div style="font-size:9px;color:#64748b;font-weight:700;">PEAK</div><strong style="color:#059669;">₹${pk.toFixed(0)}</strong></div>
          <div><div style="font-size:9px;color:#64748b;font-weight:700;">ACTIVE SL</div><strong style="color:${slCol};">${slStr}</strong></div>
        </div>
      </div>`;
    }).join('');
  }
}

let currentGuardianAccountId = 'all';
let _lastSyncedSlAccountId = null;
window._kiteAccounts = [];

function syncGuardianInputsFromState(st) {
  const targetAccId = currentGuardianAccountId === 'all' ? 'primary' : currentGuardianAccountId;
  const accObj = (st && st.accounts || []).find(a => a.account_id === targetAccId)
              || (window._kiteAccounts || []).find(a => a.id === targetAccId);
  const cfg = (accObj && accObj.config) || accObj || (st && st.config) || {};
  const lblEl = $('gdEditingAccountLabel');
  if (lblEl) {
    lblEl.textContent = `SL Rules: ${(accObj && (accObj.user_name || accObj.label)) || targetAccId}`;
  }
  const activeId = document.activeElement ? document.activeElement.id : '';
  const slIds = ['gdMtmSlEnabled', 'gdMaxLoss', 'gdTrailEnabled', 'gdTrailAct', 'gdTrailGap', 'gdPerPosEnabled', 'gdPerPosPct', 'gdTargetEnabled', 'gdTargetProfit', 'gdRunnerTargetEnabled', 'gdPartialBookEnabled', 'gdWickFilterEnabled'];
  if (_lastSyncedSlAccountId === targetAccId && (window._guardianInputsDirty || slIds.includes(activeId))) return;
  if (_lastSyncedSlAccountId !== targetAccId) window._guardianInputsDirty = false;
  _lastSyncedSlAccountId = targetAccId;

  if ($('gdMtmSlEnabled') && cfg.mtm_sl_enabled !== undefined) $('gdMtmSlEnabled').checked = !!cfg.mtm_sl_enabled;
  if ($('gdMaxLoss') && cfg.max_loss !== undefined) $('gdMaxLoss').value = cfg.max_loss;
  if ($('gdTrailEnabled') && cfg.trailing_sl_enabled !== undefined) $('gdTrailEnabled').checked = !!cfg.trailing_sl_enabled;
  if ($('gdTrailAct') && cfg.trailing_activation !== undefined) $('gdTrailAct').value = cfg.trailing_activation;
  if ($('gdTrailGap') && cfg.trailing_gap !== undefined) $('gdTrailGap').value = cfg.trailing_gap;
  if ($('gdPerPosEnabled') && cfg.per_pos_sl_enabled !== undefined) $('gdPerPosEnabled').checked = !!cfg.per_pos_sl_enabled;
  if ($('gdPerPosPct') && cfg.per_pos_sl_pct !== undefined) $('gdPerPosPct').value = cfg.per_pos_sl_pct;
  if ($('gdTargetEnabled') && cfg.target_enabled !== undefined) $('gdTargetEnabled').checked = !!cfg.target_enabled;
  if ($('gdTargetProfit') && cfg.target_profit !== undefined) $('gdTargetProfit').value = cfg.target_profit;
  if ($('gdRunnerTargetEnabled') && cfg.runner_target_enabled !== undefined) $('gdRunnerTargetEnabled').checked = !!cfg.runner_target_enabled;
  if ($('gdPartialBookEnabled') && cfg.partial_book_enabled !== undefined) $('gdPartialBookEnabled').checked = !!cfg.partial_book_enabled;
  if ($('gdWickFilterEnabled') && cfg.wick_filter_enabled !== undefined) $('gdWickFilterEnabled').checked = !!cfg.wick_filter_enabled;
}

let _lastAccountPillsSig = '';
function renderAccountPills() {
  const pillsEl = $('guardianAccountPills');
  if (!pillsEl) return;
  const accs = window._kiteAccounts || [];
  const sig = currentGuardianAccountId + '|' + accs.map(a => `${a.id}:${a.logged_in}:${Math.round(a.current_mtm || 0)}:${a.user_name || a.label}`).join(',');
  if (sig === _lastAccountPillsSig) return;
  _lastAccountPillsSig = sig;
  const allCls = currentGuardianAccountId === 'all' ? 'btn-primary' : 'btn-secondary';
  let html = `<button type="button" class="btn btn-sm ${allCls}" onclick="selectGuardianAccount('all')" style="font-size:11px;padding:3px 10px;font-weight:700;">All Accounts (Combined)</button>`;

  accs.forEach(a => {
    const activeCls = currentGuardianAccountId === a.id ? 'btn-primary' : 'btn-secondary';
    const dot = a.logged_in ? '🟢' : '⚪';
    const nameTxt = a.user_name || a.label || a.id;
    const mtm = Number(a.current_mtm || 0);
    const mtmBadge = a.logged_in ? ` (${mtm >= 0 ? '+' : ''}₹${mtm.toFixed(0)})` : '';
    html += `<span style="display:inline-flex;align-items:center;gap:3px;">
      <button type="button" class="btn btn-sm ${activeCls}" onclick="selectGuardianAccount('${a.id}')" style="font-size:11px;padding:3px 9px;font-weight:600;">${dot} ${nameTxt}${mtmBadge}</button>`;
    if (!a.logged_in) {
      html += `<button type="button" class="btn btn-sm btn-secondary" onclick="loginKiteAccount('${a.id}', true)" style="font-size:10px;padding:2px 6px;color:#0284c7;font-weight:700;" title="Open in Microsoft Edge (InPrivate)">Edge Login</button>`;
      html += `<button type="button" class="btn btn-sm btn-secondary" onclick="manualLoginKiteAccount('${a.id}')" style="font-size:10px;padding:2px 6px;" title="Paste Request Token or Redirect URL">Token</button>`;
    }
    if (a.id !== 'primary') {
      html += `<button type="button" class="btn btn-sm btn-secondary" onclick="deleteKiteAccount('${a.id}')" style="font-size:10px;padding:2px 5px;color:#dc2626;" title="Remove Account">✕</button>`;
    }
    html += `</span>`;
  });
  pillsEl.innerHTML = html;
}

window.selectGuardianAccount = function(accId) {
  currentGuardianAccountId = accId || 'all';
  _lastSyncedSlAccountId = null;
  renderAccountPills();
  refreshGuardianStatus();
};

async function refreshAccountsList() {
  try {
    const res = await fetch('/api/accounts');
    const d = await res.json();
    if (d.ok && Array.isArray(d.accounts)) {
      window._kiteAccounts = d.accounts;
      renderAccountPills();
      // Sync manual option order account selector
      const loggedInAccs = d.accounts.filter(a => a.logged_in).map(a => ({
        id: a.id, label: a.user_name || a.label || a.id
      }));
      _syncManualOptAccountSelector(loggedInAccs.length ? loggedInAccs : d.accounts.map(a => ({
        id: a.id, label: a.user_name || a.label || a.id
      })));
    }
  } catch (e) {}
}
window.refreshAccountsList = refreshAccountsList;

window.openAddAccountModal = function() {
  const ov = $('addAccountModalOverlay');
  if (ov) ov.classList.remove('hidden');
  const fb = $('newAccFeedback');
  if (fb) { fb.classList.add('hidden'); fb.textContent = ''; }
};

window.closeAddAccountModal = function() {
  const ov = $('addAccountModalOverlay');
  if (ov) ov.classList.add('hidden');
};

window.saveNewKiteAccount = async function() {
  const payload = {
    label: ($('newAccLabel') ? $('newAccLabel').value : '').trim() || 'Account 2',
    api_key: ($('newAccApiKey') ? $('newAccApiKey').value : '').trim(),
    api_secret: ($('newAccApiSecret') ? $('newAccApiSecret').value : '').trim(),
    lot_multiplier: parseInt($('newAccLotMult') ? $('newAccLotMult').value : '1', 10) || 1,
    max_loss: parseFloat($('newAccMaxLoss') ? $('newAccMaxLoss').value : '2500') || 2500,
    dry_run: !!($('newAccDryRun') && $('newAccDryRun').checked),
  };
  const fb = $('newAccFeedback');
  try {
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await res.json();
    if (d.ok) {
      if (fb) {
        fb.className = 'cond-pill cond-pass';
        fb.classList.remove('hidden');
        fb.textContent = `✓ Saved ${d.account.label}! Click "Login" next to it to connect Kite.`;
      }
      await refreshAccountsList();
      setTimeout(() => { closeAddAccountModal(); }, 1000);
    } else if (fb) {
      fb.className = 'cond-pill cond-fail';
      fb.classList.remove('hidden');
      fb.textContent = `✗ ${d.error || 'Failed to save account'}`;
    }
  } catch (e) {}
};

window.loginKiteAccount = async function(accId, preferEdge = true) {
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accId, force: true, incognito: accId !== 'primary', prefer_edge: preferEdge }),
    });
    const d = await res.json();
    if (d.ok && d.login_url) {
      if (d.launched_incognito) {
        addLog(`[auth] Opened ${d.launched_browser || 'Incognito'} Kite login for [${accId}]. Complete login there!`, 'info');
      } else {
        window.open(d.login_url, '_blank');
      }
    } else {
      window.alert(`Login error for ${accId}: ${d.error || 'Unknown error'}`);
      addLog(`[auth] Login error for [${accId}]: ${d.error || 'Unknown error'}`, 'error');
    }
  } catch (e) {
    window.alert(`Login request failed for ${accId}: ${e.message || e}`);
  }
};

window.manualLoginKiteAccount = async function(accId) {
  const raw = window.prompt(`Paste Kite redirect URL, request_token, or access_token for [${accId}]:`);
  if (!raw) return;
  try {
    const res = await fetch('/api/login/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accId, token_input: raw }),
    });
    const d = await res.json();
    if (d.ok) {
      addLog(`✓ [${accId}] connected as ${d.user_name}`, 'info');
      refreshAccountsList();
      refreshGuardianStatus();
    } else {
      window.alert(`Token login failed for ${accId}:\n${d.error}`);
      addLog(`✗ [${accId}] manual login failed: ${d.error}`, 'error');
    }
  } catch (e) {}
};

window.guardianExitAccount = async function(accId) {
  try {
    const res = await fetch('/api/guardian/exit_all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: accId }),
    });
    const d = await res.json();
    if (d.ok) {
      addLog(`[guardian] 🚨 Squared off ${d.exited || 0} position(s) for [${accId}]`, 'warn');
      refreshGuardianStatus();
    }
  } catch (e) {}
};

window.deleteKiteAccount = async function(accId) {
  if (!window.confirm(`Remove Kite account [${accId}]?`)) return;
  try {
    const res = await fetch(`/api/accounts/${encodeURIComponent(accId)}`, { method: 'DELETE' });
    const d = await res.json();
    if (d.ok) {
      if (currentGuardianAccountId === accId) currentGuardianAccountId = 'all';
      refreshAccountsList();
      refreshGuardianStatus();
    }
  } catch (e) {}
};

async function refreshGuardianStatus() {
  try {
    const res = await fetch(`/api/guardian/status?account_id=${encodeURIComponent(currentGuardianAccountId)}`);
    const d = await res.json();
    if (d.ok) {
      renderGuardianState(d);
      syncGuardianInputsFromState(d);
    }
  } catch (e) {}
}
window.refreshGuardianStatus = refreshGuardianStatus;

window.saveGuardianConfig = async function() {
  window._guardianInputsDirty = false;
  const payload = {
    account_id: currentGuardianAccountId === 'all' ? 'primary' : currentGuardianAccountId,
    mtm_sl_enabled: !!($('gdMtmSlEnabled') && $('gdMtmSlEnabled').checked),
    max_loss: parseFloat($('gdMaxLoss') ? $('gdMaxLoss').value : 4000) || 4000,
    trailing_sl_enabled: !!($('gdTrailEnabled') && $('gdTrailEnabled').checked),
    trailing_activation: parseFloat($('gdTrailAct') ? $('gdTrailAct').value : 1500) || 1500,
    trailing_gap: parseFloat($('gdTrailGap') ? $('gdTrailGap').value : 750) || 750,
    per_pos_sl_enabled: !!($('gdPerPosEnabled') && $('gdPerPosEnabled').checked),
    per_pos_sl_pct: parseFloat($('gdPerPosPct') ? $('gdPerPosPct').value : 25) || 25,
    target_enabled: !!($('gdTargetEnabled') && $('gdTargetEnabled').checked),
    target_profit: parseFloat($('gdTargetProfit') ? $('gdTargetProfit').value : 8000) || 8000,
    runner_target_enabled: !!($('gdRunnerTargetEnabled') && $('gdRunnerTargetEnabled').checked),
    partial_book_enabled: !!($('gdPartialBookEnabled') && $('gdPartialBookEnabled').checked),
    wick_filter_enabled: !!($('gdWickFilterEnabled') && $('gdWickFilterEnabled').checked),
  };
  try {
    const res = await fetch('/api/guardian/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const d = await res.json();
    if (d.ok) {
      renderGuardianState(d);
      const msgEl = $('gdSaveMsg');
      if (msgEl) {
        msgEl.textContent = '✓ Risk rules armed!';
        setTimeout(() => { msgEl.textContent = ''; }, 3000);
      }
      addLog(`[guardian] Risk rules updated (${payload.account_id}): MTM SL ₹-${payload.max_loss}, Trail @ ₹${payload.trailing_activation} (gap ₹${payload.trailing_gap}), Pos SL ${payload.per_pos_sl_pct}%`, 'info');
    }
  } catch (e) {}
};

window.guardianExitPosition = async function(encKey, encSym, encAccId) {
  const key = decodeURIComponent(encKey || '');
  const sym = decodeURIComponent(encSym || '');
  const accId = decodeURIComponent(encAccId || 'primary');
  try {
    const res = await fetch('/api/guardian/exit_position', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: key, tradingsymbol: sym, account_id: accId }),
    });
    const d = await res.json();
    if (d.ok) {
      addLog(`[guardian] Manual exit executed for ${sym} (${accId})`, 'warn');
      refreshGuardianStatus();
    } else {
      addLog(`[guardian] Exit failed for ${sym}: ${d.error || 'Error'}`, 'error');
    }
  } catch (e) {}
};

window.guardianExitAll = async function() {
  try {
    const res = await fetch('/api/guardian/exit_all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: currentGuardianAccountId }),
    });
    const d = await res.json();
    if (d.ok) {
      addLog(`[guardian] 🚨 Emergency Square-Off All executed (${d.exited || 0} positions closed)`, 'warn');
      refreshGuardianStatus();
    }
  } catch (e) {}
};

if (typeof socket !== 'undefined' && socket) {
  socket.on('guardian_update', (st) => {
    if (currentGuardianAccountId === 'all' || !st.account_id || st.account_id === currentGuardianAccountId) {
      refreshGuardianStatus();
    }
  });
  socket.on('guardian_alert', (al) => {
    if (al && al.reason) {
      addLog(`🚨 [GUARDIAN ALERT${al.account_id ? ' - ' + al.account_id : ''}] ${al.reason}`, 'warn');
    }
    refreshGuardianStatus();
  });
  socket.on('login_status', (d) => {
    if (d && d.status === 'success') {
      refreshAccountsList();
      refreshGuardianStatus();
    }
  });
}

setInterval(refreshAccountsList, 5000);
setTimeout(refreshAccountsList, 600);
setInterval(refreshGuardianStatus, 2500);
setTimeout(refreshGuardianStatus, 800);
setTimeout(() => {
  if (!hasOptionData) {
    const t = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || 'NIFTY').trim();
    if (t) loadOptionChain(t);
  }
}, 900);


// ── Profile Menu & Stock Theme Switcher ──────────────────────────────────────
(function initDashboardThemes() {
  const THEME_KEY = 'tradeai_theme';

  function applyTheme(themeId) {
    const id = themeId || 'violet';
    document.documentElement.setAttribute('data-theme', id);
    try { localStorage.setItem(THEME_KEY, id); } catch (e) {}
    document.querySelectorAll('.theme-swatch-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themeId === id);
    });
  }

  window.setDashboardTheme = function(themeId) {
    if (themeId !== 'light-argon') {
      try { localStorage.setItem('stockedge_last_dark_theme', themeId); } catch (e) {}
    }
    applyTheme(themeId);
    const nightBtn = $('btnViewModeNight');
    const dayBtn = $('btnViewModeDay');
    if (nightBtn) nightBtn.classList.toggle('active', themeId !== 'light-argon');
    if (dayBtn) dayBtn.classList.toggle('active', themeId === 'light-argon');
  };

  window.setViewLightNight = function(mode) {
    if (mode === 'day') {
      window.setDashboardTheme('light-argon');
    } else {
      let lastDark = 'violet';
      try { lastDark = localStorage.getItem('stockedge_last_dark_theme') || 'violet'; } catch (e) {}
      if (lastDark === 'light-argon') lastDark = 'violet';
      window.setDashboardTheme(lastDark);
    }
  };

  const saved = (function () {
    try { return localStorage.getItem(THEME_KEY) || 'violet'; } catch (e) { return 'violet'; }
  })();
  window.setDashboardTheme(saved);

  const btnProfile = $('btnProfileMenu');
  const menu = $('profileThemeMenu');
  if (btnProfile && menu) {
    btnProfile.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('hidden');
      const uEl = $('userAvatarName');
      const mEl = $('profileMenuUser');
      if (uEl && mEl) mEl.textContent = uEl.textContent;
    });
    document.addEventListener('click', (e) => {
      if (!menu.classList.contains('hidden') && !e.target.closest('#profileMenuWrap')) {
        menu.classList.add('hidden');
      }
    });
  }
})();


// ── Bell Order Trigger Notifications ─────────────────────────────────────────
window._bellNotifications = [];
window._bellUnread = 0;

window.pushBellNotification = function(title, detail, tone = 'info') {
  const ts = new Date().toLocaleTimeString('en-IN', { hour12: false });
  window._bellNotifications.unshift({ ts, title, detail, tone });
  if (window._bellNotifications.length > 30) window._bellNotifications.length = 30;
  window._bellUnread += 1;

  const badge = $('bellUnreadBadge');
  const dot = $('bellUnreadDot');
  const icon = $('bellIcon');
  if (badge) {
    badge.textContent = String(window._bellUnread);
    badge.classList.remove('hidden');
  }
  if (dot) dot.classList.remove('hidden');
  if (icon) {
    icon.classList.remove('bell-ringing');
    void icon.offsetWidth;
    icon.classList.add('bell-ringing');
  }
  renderBellNotifications();
};

function renderBellNotifications() {
  const listEl = $('bellNotifList');
  if (!listEl) return;
  if (!window._bellNotifications.length) {
    listEl.innerHTML = '<div class="muted" style="padding:10px 0;text-align:center;">No order triggers yet.</div>';
    return;
  }
  listEl.innerHTML = window._bellNotifications.map(n => {
    const col = n.tone === 'danger' ? '#f43f5e' : (n.tone === 'success' ? '#10b981' : '#a78bfa');
    return `<div class="bell-notif-item">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong style="color:${col};font-size:11px;">${n.title}</strong>
        <span class="muted" style="font-size:10px;">${n.ts}</span>
      </div>
      <div style="font-size:11px;color:var(--th-text);">${n.detail}</div>
    </div>`;
  }).join('');
}

window.toggleBellMenu = function(e) {
  if (e) e.stopPropagation();
  const dd = $('bellDropdown');
  if (!dd) return;
  dd.classList.toggle('hidden');
  if (!dd.classList.contains('hidden')) {
    window._bellUnread = 0;
    if ($('bellUnreadBadge')) $('bellUnreadBadge').classList.add('hidden');
    if ($('bellUnreadDot')) $('bellUnreadDot').classList.add('hidden');
    renderBellNotifications();
  }
};

window.clearBellNotifications = function() {
  window._bellNotifications = [];
  window._bellUnread = 0;
  if ($('bellUnreadBadge')) $('bellUnreadBadge').classList.add('hidden');
  if ($('bellUnreadDot')) $('bellUnreadDot').classList.add('hidden');
  renderBellNotifications();
};

document.addEventListener('click', (e) => {
  const bdd = $('bellDropdown');
  if (bdd && !bdd.classList.contains('hidden') && !e.target.closest('#bellMenuWrap')) {
    bdd.classList.add('hidden');
  }
});

if (typeof socket !== 'undefined' && socket) {
  socket.on('scanner_order_placed', (d) => {
    if (!d) return;
    const sym = d.tradingsymbol || d.symbol || 'Option/Futures';
    const side = d.transaction_type || d.side || 'ORDER';
    const qty = d.quantity || '';
    const lbl = d.label || d.account_id || '';
    pushBellNotification(`🔔 Order Triggered (${side})`, `${qty} × ${sym}${lbl ? ' · ' + lbl : ''}`, side === 'SELL' ? 'danger' : 'success');
  });
  socket.on('guardian_alert', (al) => {
    if (!al) return;
    pushBellNotification(`🛡️ Guardian Alert: ${al.type || 'EXIT'}`, al.reason || 'Risk rule triggered', 'danger');
  });
  socket.on('order_placed', (d) => {
    if (!d) return;
    pushBellNotification(`⚡ Order Executed`, `${d.transaction_type || ''} ${d.quantity || ''} × ${d.tradingsymbol || ''}`, 'success');
  });
}

// ── All Strikes & Signals Modal ──────────────────────────────────────────────
let _allStrikesPayload = null;

window.openAllStrikesModal = function() {
  const modal = $('allStrikesModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  const curTicker = (window._currentTicker || ($('tickerInput') ? $('tickerInput').value : '') || 'NIFTY').trim().toUpperCase();
  if ($('allStrikesTicker')) $('allStrikesTicker').value = curTicker;
  const accSel = $('allStrikesAccount');
  if (accSel && window._accountList && window._accountList.length) {
    const curAcc = window._selectedManualOptAccount || ($('manualOptAccount') ? $('manualOptAccount').value : 'primary');
    accSel.innerHTML = window._accountList.map(a => `<option value="${a.id}" ${a.id === curAcc ? 'selected' : ''}>${a.label || a.id}</option>`).join('');
  }
  loadAllStrikesData();
};

window.closeAllStrikesModal = function() {
  const modal = $('allStrikesModal');
  if (modal) modal.classList.add('hidden');
};

window.loadAllStrikesData = async function() {
  const ticker = (($('allStrikesTicker') ? $('allStrikesTicker').value : 'NIFTY') || 'NIFTY').trim().toUpperCase();
  const exp = $('allStrikesExpiry') ? $('allStrikesExpiry').value : '';
  const q = $('allStrikesQuery') ? $('allStrikesQuery').value.trim() : '';
  const tbody = $('allStrikesTableBody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center muted">Loading all strikes &amp; live signals...</td></tr>';

  try {
    const url = `/api/option_chain/all_strikes?ticker=${encodeURIComponent(ticker)}${exp ? '&expiry=' + encodeURIComponent(exp) : ''}${q ? '&q=' + encodeURIComponent(q) : ''}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!json.ok || !json.data) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="color:#f43f5e;">${json.error || 'Failed to load strikes'}</td></tr>`;
      return;
    }
    _allStrikesPayload = json.data;
    const expSel = $('allStrikesExpiry');
    if (expSel && _allStrikesPayload.available_expiries) {
      expSel.innerHTML = _allStrikesPayload.available_expiries.map((e, idx) => {
        const tag = idx === 0 ? ' (Current)' : (idx === 1 ? ' (Next)' : '');
        return `<option value="${e}" ${e === _allStrikesPayload.selected_expiry ? 'selected' : ''}>${e}${tag}</option>`;
      }).join('');
    }
    const meta = $('allStrikesMeta');
    if (meta) {
      meta.textContent = `${_allStrikesPayload.ticker} (${_allStrikesPayload.exchange}) · Spot: ₹${_allStrikesPayload.spot_price} · ATM: ₹${_allStrikesPayload.atm_strike} · Lot: ${_allStrikesPayload.lot_size} · Total Strikes: ${_allStrikesPayload.total_strikes}`;
    }
    filterAllStrikesRows();
  } catch (e) {
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="color:#f43f5e;">Error loading strikes</td></tr>`;
  }
};

window.filterAllStrikesRows = function() {
  const tbody = $('allStrikesTableBody');
  if (!tbody || !_allStrikesPayload) return;
  const q = ($('allStrikesQuery') ? $('allStrikesQuery').value : '').trim();
  const rows = (_allStrikesPayload.rows || []).filter(r => !q || String(r.strike).includes(q));
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center muted">No matching strikes. Click "Load Strikes" to search Kite.</td></tr>';
    return;
  }
  const t = _allStrikesPayload.ticker;
  const exp = _allStrikesPayload.selected_expiry;
  tbody.innerHTML = rows.map(r => {
    const ceSym = r.ce.tradingsymbol || '';
    const peSym = r.pe.tradingsymbol || '';
    const sigCls = r.signal_tone === 'bull' ? 'badge-bull' : (r.signal_tone === 'bear' ? 'badge-bear' : 'badge-neutral');
    const rowCls = r.is_atm ? 'row-atm' : '';
    return `<tr class="${rowCls}">
      <td>${Number(r.ce.oi || 0).toLocaleString()}</td>
      <td><strong>₹${Number(r.ce.ltp || 0).toFixed(2)}</strong></td>
      <td style="white-space:nowrap;">
        <button type="button" class="opt-buy-btn" onclick="placeAllStrikeManualOrder('${t}','CE',${r.strike},'${ceSym}','${exp}','BUY')">▲ BUY</button>
        <button type="button" class="opt-sell-btn" onclick="placeAllStrikeManualOrder('${t}','CE',${r.strike},'${ceSym}','${exp}','SELL')">▼ SELL</button>
      </td>
      <td class="strike-cell"><strong>${r.strike}</strong>${r.is_atm ? ' <span class="strike-atm-badge">ATM</span>' : ''}</td>
      <td><span class="badge ${sigCls}">${r.signal}</span></td>
      <td style="white-space:nowrap;">
        <button type="button" class="opt-buy-btn" onclick="placeAllStrikeManualOrder('${t}','PE',${r.strike},'${peSym}','${exp}','BUY')">▲ BUY</button>
        <button type="button" class="opt-sell-btn" onclick="placeAllStrikeManualOrder('${t}','PE',${r.strike},'${peSym}','${exp}','SELL')">▼ SELL</button>
      </td>
      <td><strong>₹${Number(r.pe.ltp || 0).toFixed(2)}</strong></td>
      <td>${Number(r.pe.oi || 0).toLocaleString()}</td>
    </tr>`;
  }).join('');
};

window.placeAllStrikeManualOrder = async function(ticker, optType, strike, tradingsymbol, expiry, txnType) {
  const lots = Math.max(1, parseInt($('allStrikesLots')?.value || '1', 10));
  const lotSize = (_allStrikesPayload && _allStrikesPayload.lot_size) ? _allStrikesPayload.lot_size : 1;
  const qty = lots * lotSize;
  const accId = $('allStrikesAccount')?.value || 'primary';
  if (!window.confirm(`Confirm ${txnType} ${lots} lot(s) (${qty} qty) of ${tradingsymbol || ticker + ' ' + strike + optType} on [${accId}]?`)) return;
  try {
    const res = await fetch('/api/option/manual_order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticker, option_type: optType, strike, tradingsymbol, expiry, transaction_type: txnType, lots, quantity: qty, account_id: accId }),
    });
    const d = await res.json();
    if (d.ok) {
      addLog(`[manual_override] ✅ ${txnType} ${qty} × ${tradingsymbol} (${d.label || accId}) → Order ID: ${d.order_id}`, 'success');
      refreshGuardianStatus();
    } else {
      alert(`Order failed: ${d.error || 'Unknown error'}`);
    }
  } catch (e) {
    alert(`Order failed: ${e.message}`);
  }
};

// ── Collapsible Strategy F & G Panels (Background Polling Remains Active) ────
window.toggleStrategyPanel = function(cardId, btnId, baseLabel) {
  const card = $(cardId);
  const btn = $(btnId);
  if (!card) return;
  const isNowHidden = card.classList.toggle('hidden');
  if (btn) {
    btn.classList.toggle('active', !isNowHidden);
    btn.textContent = `${baseLabel}: ${isNowHidden ? 'Show' : 'Hide'}`;
  }
};

// ── Market Regime & Expiry Day Warning Banner ────────────────────────────────
window.renderMarketRegimeBanner = function(regime, ticker) {
  const banner = $('marketRegimeBanner');
  if (!banner) return;
  // Visible ONLY when High Volatility or Range-Bound / Choppy triggers
  if (!regime || (!regime.is_high_volatility && !regime.is_range_bound)) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  const isDanger = regime.severity === 'danger';
  banner.style.borderColor = isDanger ? 'rgba(244,63,94,0.55)' : 'rgba(245,158,11,0.5)';
  banner.style.background = isDanger ? 'rgba(244,63,94,0.14)' : 'rgba(245,158,11,0.12)';

  const badgesEl = $('regimeBadges');
  if (badgesEl) {
    const pills = [];
    if (regime.is_high_volatility) pills.push(`<span class="badge" style="background:#f43f5e;color:#ffffff;font-weight:800;">🌪️ HIGH VOLATILITY</span>`);
    if (regime.is_range_bound) pills.push(`<span class="badge" style="background:#8b5cf6;color:#ffffff;font-weight:800;">↔️ RANGE-BOUND / CHOPPY</span>`);
    if (regime.is_expiry_day) pills.push(`<span class="badge" style="background:#f59e0b;color:#111827;font-weight:800;">⚡ ${ticker} EXPIRY DAY</span>`);
    badgesEl.innerHTML = pills.join('');
  }
  const msgEl = $('regimeMessages');
  if (msgEl) msgEl.textContent = (regime.warnings || []).join('  |  ');
  const metEl = $('regimeMetrics');
  if (metEl) metEl.textContent = `Day Range: ${regime.day_range_pct || 0}% · Trend Efficiency: ${Math.round((regime.efficiency_ratio || 0) * 100)}%`;

  // Auto fire-alarm popup when High Volatility or Range-Bound / Choppy is active
  if (regime.is_high_volatility || regime.is_range_bound) {
    triggerRegimeFireAlarm(regime, ticker);
  }
};

let _lastAckRegimeKey = '';
function _playFireAlarmBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [0, 0.22, 0.44].forEach(offset => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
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

window.triggerRegimeFireAlarm = function(regime, ticker) {
  const key = `${ticker}|${!!regime.is_high_volatility}|${!!regime.is_range_bound}|${!!regime.is_expiry_day}`;
  if (_lastAckRegimeKey === key) return;
  const modal = $('regimeAlarmPopup');
  if (!modal) return;
  modal.dataset.alarmKey = key;
  if ($('alarmPopupSub')) $('alarmPopupSub').textContent = `${ticker} · Immediate Risk Warning`;
  if ($('alarmPopupBadges')) {
    const b = [];
    if (regime.is_high_volatility) b.push('<span class="badge" style="background:#ff1e42;color:#fff;font-weight:800;">🌪️ HIGH VOLATILITY</span>');
    if (regime.is_range_bound) b.push('<span class="badge" style="background:#e11d48;color:#fff;font-weight:800;">↔️ RANGE-BOUND / CHOPPY</span>');
    if (regime.is_expiry_day) b.push('<span class="badge" style="background:#f59e0b;color:#111827;font-weight:800;">⚡ EXPIRY DAY</span>');
    $('alarmPopupBadges').innerHTML = b.join('');
  }
  if ($('alarmPopupMessages')) $('alarmPopupMessages').innerHTML = (regime.warnings || []).map(w => `<div>• ${w}</div>`).join('');
  if ($('alarmPopupMetrics')) $('alarmPopupMetrics').textContent = `Day Range: ${regime.day_range_pct || 0}% · Trend Efficiency: ${Math.round((regime.efficiency_ratio || 0) * 100)}%`;
  modal.classList.remove('hidden');
  _playFireAlarmBeep();
};

window.dismissRegimeAlarm = function() {
  const modal = $('regimeAlarmPopup');
  if (!modal) return;
  _lastAckRegimeKey = modal.dataset.alarmKey || _lastAckRegimeKey;
  modal.classList.add('hidden');
};

window.isMarketOpenIST = function() {
  try {
    const now = new Date();
    const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day = ist.getDay(); // 0=Sun, 6=Sat
    if (day === 0 || day === 6) return false;
    const mins = ist.getHours() * 60 + ist.getMinutes();
    return mins >= (9 * 60 + 15) && mins <= (15 * 60 + 30);
  } catch (e) {
    return true;
  }
};

function syncMarketHoursBadges() {
  const tag = $('modeTag');
  if (!tag) return;
  const isDry = tag.classList.contains('mode-dry');
  if (isDry) return;
  if (isMarketOpenIST()) {
    tag.textContent = 'LIVE';
    tag.classList.remove('mkt-closed-badge');
    tag.classList.add('mode-live');
  } else {
    tag.textContent = 'MKT CLOSED';
    tag.classList.add('mkt-closed-badge');
    tag.classList.remove('mode-live');
  }
}
setInterval(syncMarketHoursBadges, 30000);
setTimeout(syncMarketHoursBadges, 100);

// ── Daily P&L & Trade Journal Modal ──────────────────────────────────────────
window.openJournalModal = async function() {
  const modal = $('journalModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  try {
    const lr = await fetch('/api/journal/list').then(r => r.json());
    const sel = $('journalDateSelect');
    if (sel && lr.ok && Array.isArray(lr.dates)) {
      const todayStr = new Date().toISOString().slice(0, 10);
      const opts = [`<option value="today">Today (${todayStr} · Live)</option>`];
      lr.dates.forEach(d => {
        if (d.date !== todayStr) {
          opts.push(`<option value="${d.date}">${d.date} (₹${Number(d.combined_pnl || 0).toFixed(0)} · ${d.total_trades} trades)</option>`);
        }
      });
      sel.innerHTML = opts.join('');
    }
  } catch (e) {}
  await loadJournalDate('today');
};

window.closeJournalModal = function() {
  const modal = $('journalModal');
  if (modal) modal.classList.add('hidden');
};

window.loadJournalDate = async function(dateStr) {
  const statusEl = $('journalSaveStatus');
  if (statusEl) statusEl.textContent = 'Loading...';
  try {
    const res = await fetch(`/api/journal/${encodeURIComponent(dateStr || 'today')}`).then(r => r.json());
    if (!res.ok || !res.entry) {
      if (statusEl) statusEl.textContent = res.error || 'Failed to load journal';
      return;
    }
    const entry = res.entry;
    const cardsEl = $('journalSummaryCards');
    if (cardsEl) {
      const cCol = entry.combined_pnl >= 0 ? '#10b981' : '#f43f5e';
      const cards = [`<div style="padding:10px 12px;border-radius:10px;background:var(--th-surface);border:1px solid var(--th-border);">
        <div style="font-size:10px;font-weight:700;color:var(--th-muted);">COMBINED DAY P&amp;L</div>
        <div style="font-size:18px;font-weight:800;color:${cCol};">${entry.combined_pnl >= 0 ? '+' : ''}₹${Number(entry.combined_pnl).toLocaleString('en-IN',{minimumFractionDigits:2})}</div>
        <div style="font-size:11px;color:var(--th-muted);">${entry.total_trades} trades · ${entry.overall_win_rate}% Win Rate</div>
      </div>`];
      (entry.accounts || []).forEach(a => {
        const aCol = a.day_pnl >= 0 ? '#10b981' : '#f43f5e';
        cards.push(`<div style="padding:10px 12px;border-radius:10px;background:var(--th-surface);border:1px solid var(--th-border);">
          <div style="font-size:10px;font-weight:700;color:var(--th-muted);">${a.user_name}</div>
          <div style="font-size:16px;font-weight:800;color:${aCol};">${a.day_pnl >= 0 ? '+' : ''}₹${Number(a.day_pnl).toLocaleString('en-IN',{minimumFractionDigits:2})}</div>
          <div style="font-size:11px;color:var(--th-muted);">${a.wins}W / ${a.losses}L (${a.win_rate}%)</div>
        </div>`);
      });
      cardsEl.innerHTML = cards.join('');
    }

    const tbody = $('journalTradesBody');
    if (tbody) {
      const rows = [];
      (entry.accounts || []).forEach(a => {
        (a.trades || []).forEach(t => {
          const pCol = t.pnl >= 0 ? '#10b981' : '#f43f5e';
          rows.push(`<tr>
            <td>${a.user_name}</td>
            <td><strong>${t.tradingsymbol}</strong></td>
            <td><span class="badge ${t.side === 'LONG' ? 'badge-bull' : 'badge-bear'}">${t.side}</span></td>
            <td>${t.qty}</td>
            <td>₹${Number(t.entry_price).toFixed(2)}</td>
            <td>₹${Number(t.exit_price).toFixed(2)}</td>
            <td style="font-weight:800;color:${pCol};">${t.pnl >= 0 ? '+' : ''}₹${Number(t.pnl).toFixed(2)}</td>
            <td style="font-size:11px;">${t.entry_time} → ${t.exit_time}</td>
          </tr>`);
        });
      });
      tbody.innerHTML = rows.length ? rows.join('') : '<tr><td colspan="8" class="text-center muted">No closed trades recorded for this date.</td></tr>';
    }

    if ($('journalWhatDone')) {
      $('journalWhatDone').innerHTML = (entry.what_was_done || []).map(x => `<li>${x}</li>`).join('');
    }
    if ($('journalWhatNext')) {
      $('journalWhatNext').innerHTML = (entry.what_to_do || []).map(x => `<li>${x}</li>`).join('');
    }
    if ($('journalUserNotes')) {
      $('journalUserNotes').value = entry.user_notes || '';
    }
    if (statusEl) statusEl.textContent = `Loaded ${entry.date} (updated ${entry.updated_at})`;
  } catch (e) {
    if (statusEl) statusEl.textContent = `Error: ${e.message}`;
  }
};

window.saveJournalEntry = async function(pushGithub) {
  const dateStr = ($('journalDateSelect') && $('journalDateSelect').value) || 'today';
  const notes = $('journalUserNotes') ? $('journalUserNotes').value : '';
  const statusEl = $('journalSaveStatus');
  if (statusEl) statusEl.textContent = pushGithub ? 'Saving & pushing to GitHub...' : 'Saving locally...';
  try {
    const res = await fetch('/api/journal/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: dateStr, user_notes: notes, push_github: !!pushGithub }),
    }).then(r => r.json());
    if (res.ok) {
      const ghMsg = res.github ? (res.github.ok ? ` · ${res.github.message}` : ` · GitHub error: ${res.github.error}`) : '';
      if (statusEl) statusEl.textContent = `✅ Saved ${res.entry.date}${ghMsg}`;
    } else {
      if (statusEl) statusEl.textContent = `❌ ${res.error || 'Save failed'}`;
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = `❌ ${e.message}`;
  }
};

// ── WhatsApp Alerts & Chartink Integration Modals ────────────────────────────
window.openWhatsAppModal = async function() {
  const modal = $('whatsappModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  try {
    const res = await fetch('/api/alerts/whatsapp').then(r => r.json());
    if (res.ok && res.config) {
      const c = res.config;
      if ($('waEnabled')) $('waEnabled').checked = !!c.enabled;
      if ($('waProvider')) $('waProvider').value = c.provider || 'callmebot';
      if ($('waPhone')) $('waPhone').value = c.phone || '';
      if ($('waApiKey')) $('waApiKey').value = c.api_key || '';
      if ($('waPhoneNumberId')) $('waPhoneNumberId').value = c.phone_number_id || '';
      const ev = c.events || {};
      if ($('waEvScanner')) $('waEvScanner').checked = ev.scanner_signal !== false;
      if ($('waEvOrders')) $('waEvOrders').checked = ev.order_placed !== false;
      if ($('waEvGuardian')) $('waEvGuardian').checked = ev.guardian_alert !== false;
      if ($('waEvChartink')) $('waEvChartink').checked = ev.chartink !== false;
      toggleWaProviderFields();
      if ($('waStatusMsg')) $('waStatusMsg').textContent = `Sent: ${res.sent_count || 0}${res.last_error ? ' · Last error: ' + res.last_error : ''}`;
    }
  } catch (e) {}
};

window.closeWhatsAppModal = function() {
  if ($('whatsappModal')) $('whatsappModal').classList.add('hidden');
};

window.toggleWaProviderFields = function() {
  const p = $('waProvider') ? $('waProvider').value : 'telegram';
  if ($('waPhoneIdWrap')) $('waPhoneIdWrap').classList.toggle('hidden', p !== 'meta_cloud');
  if ($('waCallMeBotHint')) $('waCallMeBotHint').classList.toggle('hidden', p !== 'callmebot');
  if ($('waTelegramHint')) $('waTelegramHint').classList.toggle('hidden', p !== 'telegram');
  if ($('btnDetectTgChat')) $('btnDetectTgChat').classList.toggle('hidden', p !== 'telegram');
  if ($('waPhoneLabel')) $('waPhoneLabel').textContent = p === 'telegram' ? 'TELEGRAM CHAT ID (AUTO-DETECT)' : 'WHATSAPP NUMBER (WITH 91)';
  if ($('waKeyLabel')) $('waKeyLabel').textContent = p === 'telegram' ? 'TELEGRAM BOT TOKEN' : 'API KEY / BEARER TOKEN';
  if ($('waPhone')) $('waPhone').placeholder = p === 'telegram' ? 'Leave blank & click Send Test' : '919876543210';
};

window.detectTelegramChatId = async function() {
  const tok = $('waApiKey') ? $('waApiKey').value.trim() : '';
  if ($('waStatusMsg')) $('waStatusMsg').textContent = 'Detecting Telegram Chat ID...';
  const res = await fetch('/api/alerts/telegram/detect', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ api_key: tok }),
  }).then(r => r.json());
  if (res.ok && res.chat_id) {
    if ($('waPhone')) $('waPhone').value = res.chat_id;
    if ($('waStatusMsg')) $('waStatusMsg').textContent = `✅ Detected Chat ID ${res.chat_id} (${res.user})`;
  } else {
    if ($('waStatusMsg')) $('waStatusMsg').textContent = `❌ ${res.error || 'Could not detect'}`;
  }
};

window.saveWhatsAppConfig = async function() {
  const payload = {
    enabled: !!($('waEnabled') && $('waEnabled').checked),
    provider: $('waProvider') ? $('waProvider').value : 'callmebot',
    phone: $('waPhone') ? $('waPhone').value.trim() : '',
    api_key: $('waApiKey') ? $('waApiKey').value.trim() : '',
    phone_number_id: $('waPhoneNumberId') ? $('waPhoneNumberId').value.trim() : '',
    events: {
      scanner_signal: !!($('waEvScanner') && $('waEvScanner').checked),
      order_placed: !!($('waEvOrders') && $('waEvOrders').checked),
      guardian_alert: !!($('waEvGuardian') && $('waEvGuardian').checked),
      chartink: !!($('waEvChartink') && $('waEvChartink').checked),
    },
  };
  const res = await fetch('/api/alerts/whatsapp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then(r => r.json());
  if ($('waStatusMsg')) $('waStatusMsg').textContent = res.ok ? '✅ WhatsApp settings saved!' : `❌ ${res.error || 'Failed'}`;
};

window.testWhatsAppAlert = async function() {
  if ($('waStatusMsg')) $('waStatusMsg').textContent = 'Sending test WhatsApp message...';
  const payload = {
    provider: $('waProvider') ? $('waProvider').value : 'callmebot',
    phone: $('waPhone') ? $('waPhone').value.trim() : '',
    api_key: $('waApiKey') ? $('waApiKey').value.trim() : '',
    phone_number_id: $('waPhoneNumberId') ? $('waPhoneNumberId').value.trim() : '',
  };
  const res = await fetch('/api/alerts/whatsapp/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then(r => r.json());
  if (res.ok && res.chat_id && $('waPhone') && !$('waPhone').value.trim()) {
    $('waPhone').value = res.chat_id;
  }
  if ($('waStatusMsg')) $('waStatusMsg').textContent = res.ok ? '✅ Test message sent! Check your Telegram/WhatsApp.' : `❌ ${res.error || 'Failed'}`;
};

let _activeChartinkStratId = 'chartink_default';

window.openChartinkModal = async function() {
  const modal = $('chartinkModal');
  if (!modal) return;
  modal.classList.remove('hidden');
  await refreshChartinkModal();
};

window.closeChartinkModal = function() {
  if ($('chartinkModal')) $('chartinkModal').classList.add('hidden');
};

async function refreshChartinkModal() {
  try {
    const res = await fetch('/api/chartink/strategies').then(r => r.json());
    if (!res.ok || !res.strategies || !res.strategies.length) return;
    const s = res.strategies[0];
    _activeChartinkStratId = s.id;
    const base = window.location.origin;
    if ($('ciWebhookUrl')) $('ciWebhookUrl').value = `${base}/api/chartink/webhook/${s.id}?token=${s.token}`;
    if ($('ciName')) $('ciName').value = s.name || '';
    if ($('ciDirection')) $('ciDirection').value = s.direction || 'BULLISH';
    if ($('ciExecMode')) $('ciExecMode').value = s.execution_mode || 'confirm';
    if ($('ciAccount')) $('ciAccount').value = s.account_id || 'primary';
    const tbody = $('ciLogsBody');
    if (tbody) {
      const logs = res.logs || [];
      tbody.innerHTML = logs.length ? logs.map(l => `<tr>
        <td>${l.time}</td><td><strong>${l.symbol}</strong></td>
        <td><span class="badge ${l.direction === 'BULLISH' ? 'badge-bull' : 'badge-bear'}">${l.direction}</span></td>
        <td>₹${l.price}</td><td>${l.option || '—'}</td><td>${l.mode}</td>
      </tr>`).join('') : '<tr><td colspan="6" class="text-center muted">No Chartink triggers yet.</td></tr>';
    }
  } catch (e) {}
}

window.copyChartinkWebhook = function() {
  const el = $('ciWebhookUrl');
  if (!el) return;
  el.select();
  navigator.clipboard?.writeText(el.value);
  if ($('ciStatusMsg')) $('ciStatusMsg').textContent = '📋 Webhook URL copied!';
};

window.saveChartinkStrategy = async function() {
  const payload = {
    id: _activeChartinkStratId,
    name: $('ciName') ? $('ciName').value.trim() : 'Chartink Scanner',
    direction: $('ciDirection') ? $('ciDirection').value : 'BULLISH',
    execution_mode: $('ciExecMode') ? $('ciExecMode').value : 'confirm',
    account_id: $('ciAccount') ? $('ciAccount').value : 'primary',
  };
  const res = await fetch('/api/chartink/strategies', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then(r => r.json());
  if ($('ciStatusMsg')) $('ciStatusMsg').textContent = res.ok ? '✅ Chartink strategy saved!' : `❌ ${res.error || 'Failed'}`;
};

window.testChartinkWebhook = async function() {
  if ($('ciStatusMsg')) $('ciStatusMsg').textContent = 'Simulating Chartink trigger...';
  const res = await fetch(`/api/chartink/test/${encodeURIComponent(_activeChartinkStratId)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stocks: 'RELIANCE' }),
  }).then(r => r.json());
  if ($('ciStatusMsg')) $('ciStatusMsg').textContent = res.ok ? `✅ Triggered ${res.count} alert(s) (Popup + WhatsApp)!` : `❌ ${res.error || 'Failed'}`;
  await refreshChartinkModal();
};

// ── NIFTY 50 Intraday ATM Option Buying Volatility & Edge Card ───────────────
window.toggleAtmEdgeCard = function() {
  const card = $('atmEdgeCard');
  const btn = $('btnToggleAtmEdge');
  if (!card) return;
  const hidden = card.classList.toggle('hidden');
  if (btn) {
    btn.classList.toggle('active', !hidden);
    btn.textContent = `⚡ ATM Vol Edge: ${hidden ? 'Show' : 'Hide'}`;
  }
  if (!hidden) loadAtmEdgeCard();
};

window.loadAtmEdgeCard = async function() {
  const oneLiner = $('atmEdgeOneLiner');
  if (oneLiner) oneLiner.textContent = 'Computing live Black-76 IV, Gamma, Theta/15m & Expectancy...';
  try {
    const res = await fetch('/api/atm_edge?ticker=NIFTY').then(r => r.json());
    if (!res.ok || !res.edge) {
      if (oneLiner) oneLiner.textContent = `❌ ${res.error || 'Unable to compute ATM Edge'}`;
      return;
    }
    renderAtmEdgeCard(res.edge);
  } catch (e) {
    if (oneLiner) oneLiner.textContent = `❌ ${e.message}`;
  }
};

function renderAtmEdgeCard(e) {
  const dec = e.decision || {};
  const isPaused = !!(e.filters && e.filters.time_cutoff && e.filters.time_cutoff.violated);
  const badge = $('atmEdgeDecisionBadge');
  if (badge) {
    if (isPaused) {
      badge.textContent = `⏸️ ${e.filters.time_cutoff.cutoff || 'PAUSED'}`;
      badge.className = 'badge badge-neutral';
    } else {
      badge.textContent = dec.buy_today ? `✅ ${dec.choice}` : `⛔ ${dec.choice}`;
      badge.className = `badge ${dec.buy_today ? 'badge-bull' : 'badge-bear'}`;
    }
  }
  if ($('atmEdgeMeta')) {
    $('atmEdgeMeta').textContent = `Spot: ₹${e.spot_price} | ATM: ${e.atm_strike} | Exp: ${e.nearest_expiry} | VIX: ${e.india_vix} | Mid IV: ${e.iv_now_pct}% | Straddle: ₹${e.atm_straddle_price}`;
  }
  if ($('atmEdgeOneLiner')) {
    $('atmEdgeOneLiner').textContent = e.one_liner;
    $('atmEdgeOneLiner').style.borderColor = dec.buy_today ? '#10b981' : '#f43f5e';
  }
  if (dec.buy_today) triggerAtmEdgePopup(e);
  const fRow = $('atmEdgeFiltersRow');
  if (fRow && e.filters) {
    const labels = [
      ['A_iv_velocity', 'A: IV Velocity'],
      ['B_straddle_math', 'B: Straddle Math'],
      ['C_oi_micro', 'C: OI Micro'],
      ['D_gamma_amp', 'D: Gamma Amp'],
      ['E_microstructure', 'E: Microstructure'],
    ];
    const pills = labels.map(([k, lbl]) => {
      const f = e.filters[k] || {};
      return `<span class="badge ${f.pass ? 'badge-bull' : 'badge-bear'}" title="${f.value || ''}">${f.pass ? '✓' : '✗'} ${lbl} (${f.value || ''})</span>`;
    });
    const tc = e.filters.time_cutoff || {};
    pills.push(`<span class="badge ${tc.violated ? 'badge-bear' : 'badge-bull'}">${tc.violated ? '✗' : '✓'} Cutoff (${tc.cutoff || '14:00 IST'})</span>`);
    fRow.innerHTML = pills.join('');
  }
  const sGrid = $('atmEdgeScoresGrid');
  if (sGrid && e.edge_scores) {
    sGrid.innerHTML = [
      ['CALL EDGE SCORE', e.edge_scores.call],
      ['PUT EDGE SCORE', e.edge_scores.put],
      ['STRADDLE EDGE SCORE', e.edge_scores.straddle],
      ['FILTERS PASSED', `${e.filters_passed}/5`],
    ].map(([lbl, val]) => `<div class="gd-rule-box">
      <div class="muted" style="font-size:10px;font-weight:700;">${lbl}</div>
      <div style="font-size:18px;font-weight:800;color:var(--th-title);">${val}${typeof val === 'number' ? '/100' : ''}</div>
    </div>`).join('');
  }
  const tbody = $('atmEdgeExpBody');
  if (tbody && Array.isArray(e.expectancy_table)) {
    tbody.innerHTML = e.expectancy_table.map(r => {
      const col = r.net_expectancy_pts >= 0 ? '#10b981' : '#f43f5e';
      return `<tr>
        <td><strong>${r.structure}</strong></td>
        <td>${r.win_prob_pct}%</td>
        <td>${r.required_move_pts} pts</td>
        <td>${r.time_window_min} min</td>
        <td>${r.expected_move_pts} pts</td>
        <td style="font-weight:800;color:${col};">${r.net_expectancy_pts >= 0 ? '+' : ''}${r.net_expectancy_pts} pts (₹${r.net_expectancy_inr})</td>
      </tr>`;
    }).join('');
  }
  const bGrid = $('atmEdgeBottomGrid');
  if (bGrid) {
    const rp = e.regime_probs || {};
    const rm = e.risk_metrics || {};
    bGrid.innerHTML = `
      <div class="gd-rule-box">
        <div class="muted" style="font-size:10px;font-weight:800;">TIME-ADJUSTED REGIME PROBS (100%)</div>
        <div style="font-size:12px;">Slow Range: <strong>${rp.slow_range}%</strong> · Comp→Exp: <strong>${rp.compression_expansion}%</strong></div>
        <div style="font-size:12px;">Fast Trend: <strong>${rp.fast_trend}%</strong> · Erratic Chop: <strong>${rp.erratic_chop}%</strong></div>
      </div>
      <div class="gd-rule-box">
        <div class="muted" style="font-size:10px;font-weight:800;">TRADE DECISION (${dec.choice})</div>
        <div style="font-size:12px;">Strike: <strong>${dec.strike}</strong> · Window: <strong>${dec.entry_window}</strong></div>
        <div style="font-size:12px;">Size: <strong>${dec.size_rule}</strong> · ${dec.stop_rule}</div>
      </div>
      <div class="gd-rule-box">
        <div class="muted" style="font-size:10px;font-weight:800;">RISK METRICS</div>
        <div style="font-size:12px;">Theta/15m: <strong>₹${rm.theta_burn_15m_inr}</strong> · IV Exp: <strong>${rm.iv_expansion_prob_pct}%</strong> · IV Crush: <strong>${rm.iv_crush_risk_pct}%</strong></div>
        <div style="font-size:11px;color:#f43f5e;">Invalidation: ${rm.invalidation}</div>
      </div>`;
  }
}

let _lastAtmEdgeAckKey = '';
window.triggerAtmEdgePopup = function(e) {
  if (!e || !e.decision || !e.decision.buy_today) return;
  const key = `${e.decision.choice}|${e.atm_strike}|${e.filters_passed}`;
  if (_lastAtmEdgeAckKey === key) return;
  const modal = $('atmEdgePopup');
  if (!modal) return;
  modal.dataset.edgeKey = key;
  if ($('atmPopupTitle')) $('atmPopupTitle').textContent = `⚡ ${e.decision.choice} — ${e.decision.strike}`;
  if ($('atmPopupSub')) $('atmPopupSub').textContent = `Filters Passed: ${e.filters_passed}/5 · Call ${e.edge_scores?.call} | Put ${e.edge_scores?.put} | Straddle ${e.edge_scores?.straddle}`;
  if ($('atmPopupBody')) {
    $('atmPopupBody').innerHTML = `
      <div><strong>${e.one_liner}</strong></div>
      <div style="margin-top:6px;">Entry Window: <strong>${e.decision.entry_window}</strong> · Size: <strong>${e.decision.size_rule}</strong></div>
      <div>${e.decision.stop_rule}</div>`;
  }
  modal.classList.remove('hidden');
  if (typeof pushBellNotification === 'function') {
    pushBellNotification(`⚡ ATM Edge Met: ${e.decision.choice}`, `${e.decision.strike} · ${e.one_liner}`, 'success');
  }
};

window.dismissAtmEdgePopup = function() {
  const modal = $('atmEdgePopup');
  if (!modal) return;
  _lastAtmEdgeAckKey = modal.dataset.edgeKey || _lastAtmEdgeAckKey;
  modal.classList.add('hidden');
};

if (typeof socket !== 'undefined' && socket) {
  socket.on('atm_edge_trigger', (report) => {
    renderAtmEdgeCard(report);
    triggerAtmEdgePopup(report);
  });
}

function isAtmEdgeWindowIST() {
  const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const day = ist.getDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getHours() * 60 + ist.getMinutes();
  return (mins >= 9 * 60 + 30 && mins < 11 * 60) || (mins >= 13 * 60 + 15 && mins < 14 * 60 + 30);
}

// Background ATM Edge check every 60s ONLY during 09:30–11:00 & 13:15–14:30 IST (paused in between)
setInterval(() => {
  if (isAtmEdgeWindowIST()) {
    fetch('/api/atm_edge?ticker=NIFTY')
      .then(r => r.json())
      .then(d => {
        if (d.ok && d.edge) {
          if (!$('atmEdgeCard')?.classList.contains('hidden')) renderAtmEdgeCard(d.edge);
          if (d.edge.decision?.buy_today) triggerAtmEdgePopup(d.edge);
        }
      })
      .catch(() => {});
  } else if (!$('atmEdgeCard')?.classList.contains('hidden') && $('atmEdgeDecisionBadge')) {
    const ist = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const mins = ist.getHours() * 60 + ist.getMinutes();
    const isMidPause = mins > 11 * 60 && mins < 13 * 60 + 15;
    $('atmEdgeDecisionBadge').textContent = isMidPause ? '⏸️ PAUSED (11:00–13:15 IST)' : '⏸️ PAUSED (09:30–11:00 & 13:15–14:30)';
    $('atmEdgeDecisionBadge').className = 'badge badge-neutral';
  }
}, 60000);

window.guardianExitBySide = async function(targetSide) {
  const st = await fetch(`/api/guardian/status?account_id=${encodeURIComponent(currentGuardianAccountId)}`).then(r => r.json()).catch(() => null);
  const positions = (st && st.positions) || [];
  const matching = positions.filter(p => (p.side || '').toUpperCase() === targetSide);
  if (!matching.length) {
    addLog(`[guardian] No open ${targetSide} positions to exit.`, 'info');
    return;
  }
  if (!window.confirm(`Exit ${matching.length} open ${targetSide} position(s) at MARKET?`)) return;
  for (const p of matching) {
    await fetch('/api/guardian/exit_position', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: p.key, tradingsymbol: p.tradingsymbol, account_id: p.account_id || (currentGuardianAccountId === 'all' ? 'primary' : currentGuardianAccountId) }),
    });
  }
  refreshGuardianStatus();
};

// ── Tradeai Pro: Density Mode (Compact / Comfortable / Expanded) ─────────────
window.setDashboardDensity = function(mode) {
  const m = ['compact', 'comfortable', 'expanded'].includes(mode) ? mode : 'compact';
  document.documentElement.setAttribute('data-density', m);
  try { localStorage.setItem('stockedge_density', m); } catch (e) {}
  document.querySelectorAll('[data-density-id]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-density-id') === m);
  });
};
(function () {
  let d = 'compact';
  try { d = localStorage.getItem('stockedge_density') || 'compact'; } catch (e) {}
  window.setDashboardDensity(d);
})();

// ── Tradeai Pro: Market Overview Index Strip ─────────────────────────────────
window.loadMarketOverviewStrip = async function() {
  const strip = $('marketOverviewStrip');
  if (!strip) return;
  try {
    const res = await fetch('/api/market_overview').then(r => r.json());
    if (!res.ok || !res.indices || !res.indices.length) return;
    strip.innerHTML = res.indices.map(idx => {
      const chg = idx.change;
      const pct = idx.change_pct;
      const isPos = chg != null && chg >= 0;
      const col = chg == null ? '#94a3b8' : (isPos ? '#10b981' : '#ef4444');
      const sign = isPos ? '+' : '';
      const ltpTxt = idx.ltp != null ? Number(idx.ltp).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'N/A';
      const chgTxt = (chg != null && pct != null) ? `${sign}${chg.toFixed(2)} (${sign}${pct.toFixed(2)}%)` : '—';
      const clickable = idx.symbol !== 'INDIA VIX';
      return `
        <div class="mo-card" ${clickable ? `onclick="switchOptionChainInstrument('${idx.symbol}')"` : ''} title="${clickable ? 'Click to load ' + idx.label + ' Option Chain' : 'India VIX'}">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:10px;font-weight:800;letter-spacing:.04em;color:var(--th-muted);">${idx.label}</span>
            <span style="font-size:9px;color:var(--th-muted);">${idx.timestamp || ''}</span>
          </div>
          <div style="font-size:15px;font-weight:800;color:var(--th-title);margin:2px 0;">${ltpTxt}</div>
          <div style="font-size:11px;font-weight:700;color:${col};">${chgTxt}</div>
          <div style="font-size:9px;color:var(--th-muted);margin-top:2px;">H: ${idx.high != null ? idx.high : 'N/A'} · L: ${idx.low != null ? idx.low : 'N/A'}</div>
        </div>`;
    }).join('');
  } catch (e) {}
};
setTimeout(() => { if (typeof isLoggedIn !== 'undefined' && isLoggedIn) window.loadMarketOverviewStrip(); }, 1500);
setInterval(() => { if (typeof isLoggedIn !== 'undefined' && isLoggedIn) window.loadMarketOverviewStrip(); }, 15000);

// ── Tradeai Pro + Quantsapp Circular Analytics Rings & Summary ───────────────
function _svgRing(pct, color) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const dash = (clamped / 100) * c;
  return `<svg width="46" height="46" viewBox="0 0 46 46" style="flex-shrink:0;">
    <circle cx="23" cy="23" r="${r}" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="4.5"></circle>
    <circle cx="23" cy="23" r="${r}" fill="none" stroke="${color}" stroke-width="4.5" stroke-linecap="round"
      stroke-dasharray="${dash.toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 23 23)"></circle>
  </svg>`;
}

function renderCircularRingsAndSummary(cd) {
  const ringsEl = $('optCircularRings');
  const sumEl = $('optQuantsappSummary');
  if (!cd) return;
  if (ringsEl) {
    const pcr = cd.pcr != null ? Number(cd.pcr) : null;
    const pcrVol = cd.pcr_volume != null ? Number(cd.pcr_volume) : null;
    const pcrPct = pcr != null ? Math.min(100, Math.max(10, pcr * 50)) : 0;
    const pcrCol = pcr == null ? '#94a3b8' : (pcr >= 1.0 ? '#10b981' : '#ef4444');
    const mp = cd.max_pain != null ? `₹${cd.max_pain}` : 'N/A';
    const straddle = cd.net_premium != null ? `₹${Number(cd.net_premium).toFixed(1)}` : 'N/A';
    const expMove = cd.expected_move_pct != null ? `±${cd.expected_move_pct}%` : '—';
    const atmIv = cd.atm_iv != null ? `${cd.atm_iv}%` : 'N/A';
    const ivPct = cd.iv_percentile != null ? Number(cd.iv_percentile) : 0;
    const totCe = Number(cd.total_call_oi || 0);
    const totPe = Number(cd.total_put_oi || 0);
    const peShare = (totCe + totPe) > 0 ? Math.round((totPe / (totCe + totPe)) * 100) : 50;
    const futStr = cd.futures_price != null ? `₹${Number(cd.futures_price).toFixed(2)}` : (cd.spot_price != null ? `₹${Number(cd.spot_price).toFixed(2)}` : 'N/A');

    ringsEl.innerHTML = [
      { title: 'PCR (OI)', val: pcr != null ? pcr.toFixed(2) : 'N/A', sub: `Vol PCR: ${pcrVol != null ? pcrVol.toFixed(2) : 'N/A'}`, pct: pcrPct, col: pcrCol },
      { title: 'MAX PAIN', val: mp, sub: `Fut/Spot: ${futStr}`, pct: 72, col: '#8b5cf6' },
      { title: 'ATM STRADDLE', val: straddle, sub: `Move: ${expMove}`, pct: Math.min(100, (cd.expected_move_pct || 2) * 15), col: '#f59e0b' },
      { title: 'ATM IV', val: atmIv, sub: `IV Pct: ${cd.iv_percentile != null ? cd.iv_percentile + '%' : 'N/A'}`, pct: ivPct, col: '#3b82f6' },
      { title: 'PUT vs CALL OI', val: `${peShare}% PE`, sub: `CE ${(totCe/1e5).toFixed(1)}L · PE ${(totPe/1e5).toFixed(1)}L`, pct: peShare, col: '#10b981' },
    ].map(r => `
      <div class="ring-card">
        ${_svgRing(r.pct, r.col)}
        <div style="min-width:0;">
          <div style="font-size:10px;font-weight:800;color:var(--th-muted);letter-spacing:.04em;">${r.title}</div>
          <div style="font-size:14px;font-weight:800;color:var(--th-title);">${r.val}</div>
          <div style="font-size:10px;color:var(--th-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${r.sub}</div>
        </div>
      </div>`).join('');
  }
  if (sumEl) {
    const refPx = cd.futures_price != null ? `future is at ₹${Number(cd.futures_price).toFixed(2)}` : `spot is at ₹${Number(cd.spot_price || 0).toFixed(2)}`;
    const moveStr = cd.expected_move_pct != null ? ` (±${cd.expected_move_pct}% move priced in)` : '';
    sumEl.textContent = `${cd.ticker} ${refPx}, ATM strike is ${cd.atm_strike}. ATM straddle costs ₹${cd.net_premium != null ? Number(cd.net_premium).toFixed(2) : 'N/A'}${moveStr} at ATM IV of ${cd.atm_iv != null ? cd.atm_iv + '%' : 'N/A'}. Highest Call OI: ${cd.resistance_strike || 'N/A'} · Highest Put OI: ${cd.support_strike || 'N/A'} · Max Pain: ${cd.max_pain || 'N/A'} · PCR (OI): ${cd.pcr != null ? Number(cd.pcr).toFixed(2) : 'N/A'}.`;
  }
}

// ── Educational Strategy Payoff Simulator ────────────────────────────────────
window.toggleStrategyPayoffCard = function() {
  const card = $('strategyPayoffCard');
  if (!card) return;
  const hidden = card.classList.toggle('hidden');
  if (!hidden) renderStrategyPayoff();
};

window.renderStrategyPayoff = function() {
  const cd = window._lastOptionChainData || {};
  const spot = Number(cd.spot_price || 25650);
  const atm = Number(cd.atm_strike || Math.round(spot / 50) * 50);
  const step = Number(cd.strike_interval || 50);
  const ceP = Number(cd.ce_premium || 120);
  const peP = Number(cd.pe_premium || 110);
  const lot = Number(cd.lot_size || 65);
  const strat = ($('payoffStrategySel') && $('payoffStrategySel').value) || 'long_straddle';

  const xs = [];
  for (let i = -8; i <= 8; i++) xs.push(atm + i * step);
  const payoffs = xs.map(x => {
    let pts = 0;
    if (strat === 'long_straddle') {
      pts = Math.max(x - atm, 0) + Math.max(atm - x, 0) - (ceP + peP);
    } else if (strat === 'short_strangle') {
      const kCall = atm + 2 * step;
      const kPut = atm - 2 * step;
      pts = (ceP * 0.45 + peP * 0.45) - Math.max(x - kCall, 0) - Math.max(kPut - x, 0);
    } else if (strat === 'bull_call_spread') {
      const kLong = atm;
      const kShort = atm + 2 * step;
      const debit = ceP * 0.45;
      pts = Math.max(x - kLong, 0) - Math.max(x - kShort, 0) - debit;
    } else if (strat === 'bear_put_spread') {
      const kLong = atm;
      const kShort = atm - 2 * step;
      const debit = peP * 0.45;
      pts = Math.max(kLong - x, 0) - Math.max(kShort - x, 0) - debit;
    } else {
      // Iron Condor
      const kP1 = atm - 4 * step, kP2 = atm - 2 * step, kC1 = atm + 2 * step, kC2 = atm + 4 * step;
      const credit = (ceP + peP) * 0.25;
      pts = credit - (Math.max(kP2 - x, 0) - Math.max(kP1 - x, 0)) - (Math.max(x - kC1, 0) - Math.max(x - kC2, 0));
    }
    return { x, pnl: Math.round(pts * lot) };
  });

  const maxPnl = Math.max(...payoffs.map(p => p.pnl));
  const minPnl = Math.min(...payoffs.map(p => p.pnl));
  const metricsEl = $('payoffMetricsRow');
  if (metricsEl) {
    metricsEl.innerHTML = [
      { lbl: 'Underlying / ATM', val: `${cd.ticker || 'NIFTY'} · ₹${atm}` },
      { lbl: 'Max Simulated Profit', val: `₹${maxPnl.toLocaleString('en-IN')}`, col: '#10b981' },
      { lbl: 'Max Simulated Loss', val: `₹${minPnl.toLocaleString('en-IN')}`, col: '#ef4444' },
      { lbl: 'Lot Size Used', val: `${lot} qty (1 lot)` },
    ].map(m => `<div class="opt-metric-chip"><span class="opt-chip-lbl">${m.lbl}</span><span class="opt-chip-val" style="${m.col ? 'color:' + m.col : ''}">${m.val}</span></div>`).join('');
  }

  const w = 640, h = 150, pad = 22;
  const span = Math.max(1, maxPnl - minPnl);
  const toX = (i) => pad + (i / (payoffs.length - 1)) * (w - 2 * pad);
  const toY = (v) => h - pad - ((v - minPnl) / span) * (h - 2 * pad);
  const zeroY = toY(Math.max(minPnl, Math.min(maxPnl, 0)));
  const ptsStr = payoffs.map((p, i) => `${toX(i).toFixed(1)},${toY(p.pnl).toFixed(1)}`).join(' ');
  const svgEl = $('payoffSvgWrap');
  if (svgEl) {
    svgEl.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:720px;height:150px;background:rgba(15,23,42,0.45);border-radius:8px;border:1px solid var(--th-border);">
      <line x1="${pad}" y1="${zeroY.toFixed(1)}" x2="${w - pad}" y2="${zeroY.toFixed(1)}" stroke="rgba(148,163,184,0.35)" stroke-dasharray="4 4"/>
      <polyline fill="none" stroke="#3b82f6" stroke-width="2.5" points="${ptsStr}"/>
      ${payoffs.map((p, i) => `<circle cx="${toX(i).toFixed(1)}" cy="${toY(p.pnl).toFixed(1)}" r="2.8" fill="${p.pnl >= 0 ? '#10b981' : '#ef4444'}"/>`).join('')}
      <text x="${pad}" y="14" fill="#94a3b8" font-size="10">Strike ${xs[0]}</text>
      <text x="${w / 2 - 24}" y="14" fill="#f59e0b" font-size="10">ATM ${atm}</text>
      <text x="${w - pad - 58}" y="14" fill="#94a3b8" font-size="10">Strike ${xs[xs.length - 1]}</text>
    </svg>`;
  }
};
