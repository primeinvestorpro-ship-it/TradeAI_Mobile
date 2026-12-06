# Advanced Trader Toolkit

The **Advanced Trader Toolkit** is an additive card on the Tradeal Pro dashboard
(`/`) that turns the same Kite Connect candles used by the existing chart into a
structured Smart-Money-Concepts (SMC) read:

* confirmed swing pivots and HH / HL / LH / LL labels,
* Break of Structure (BOS) and Change of Character (CHoCH),
* order blocks (OB), fair value gaps (FVG),
* equal-high/low liquidity pools and liquidity sweeps,
* Fibonacci retracement/extension levels,
* EMA / RSI / MACD / ADX / ATR trend engine and volatility context,
* a 5m / 15m / 1h / 1D multi-timeframe matrix,
* a weighted confluence score with explicit supporting, conflicting and missing
  factors.

Nothing on the card is decorative or hand-written in the browser. Every number
is computed server-side from returned candles. If the provider is unavailable
the card says so and does not draw a substitute price series.

---

## 1. Architecture

```
templates/tradeal_pro.html        #trader-toolkit card markup
        │
static/trader_toolkit.js          polling, chart, overlays, evidence lists
        │  GET /api/pro/toolkit?ticker=&interval=&days=
        ▼
pro_dashboard.py                  _toolkit_snapshot(): cache + provenance
        │
        ├── kite_client.py        get_intraday_history / get_daily_history
        └── trader_toolkit.py     pure analysis (no Flask / broker / browser)
```

`trader_toolkit.py` is deliberately free of I/O so the detectors can be unit
tested with synthetic candles. The Flask layer only fetches, normalises and
attaches provenance.

### Files

| Path | Purpose |
|---|---|
| `trader_toolkit.py` | Pure detectors, trend engine, MTF matrix, confluence score. |
| `pro_dashboard.py` | `_toolkit_snapshot()` adapter and `/api/pro/toolkit` route. |
| `templates/tradeal_pro.html` | Card markup, controls, evidence drawer, nav entry. |
| `static/trader_toolkit.js` | Card controller + Lightweight Charts rendering. |
| `static/tradeal_pro.css` | Card styles, responsive rules, light-theme overrides. |
| `tests/test_trader_toolkit.py` | Detector and builder tests (no network). |
| `tests/test_tradeal_pro.py` | Dashboard markers + API degradation/stubbed-provider tests. |

---

## 2. API contract

`GET /api/pro/toolkit?ticker=NIFTY&interval=5minute&days=5&force=1`

| Field | Meaning |
|---|---|
| `ok` | `true` only when real candles were returned and analysed. |
| `ticker`, `interval`, `interval_label` | Request identity. |
| `candles[]` | Normalised `{time, open, high, low, close, volume}` (epoch seconds). |
| `close`, `last_candle`, `first_time`, `last_time` | Latest price and data span. |
| `structure` | `trend`, `summary`, `last_high`, `last_low`, `events[]`, counts. |
| `order_blocks` | `zones[]`, `active_bullish[]`, `active_bearish[]`, status counts. |
| `fvg` | `zones[]`, active gaps, `unmitigated` / `mitigated` / `invalidated`. |
| `liquidity` | `pools[]`, `sweeps[]`, `equal_highs`, `equal_lows`, status counts. |
| `fibonacci` | `swing_high`, `swing_low`, `direction`, `levels[]`, `nearest`. |
| `trend` | Direction, score, strength, EMA/RSI/MACD/ADX/ATR values, overlays. |
| `levels` | Candidate support/resistance from OB, FVG, swings and Fib. |
| `confluence` | `bull_score`, `bear_score`, `net_score`, `verdict`, components, limitations. |
| `mtf` | `rows[]` (per timeframe), `alignment_score`, `dominant`, counts. |
| `markers[]` | Chart-ready BOS / CHoCH / sweep markers. |
| `notes[]` | Developing-candle and data-quality notes. |
| `source`, `as_of`, `data_mode`, `session`, `is_previous_session` | Provenance. |
| `engine_version` | Detector/definition version string. |

Cache: 20 seconds per `ticker|interval|days`; `force=1` bypasses it. The card
also refreshes every 60 seconds while the tab is visible.

On failure the response is `{ok:false, error, ticker, interval, source, as_of}`
with no candle array. The UI shows the error inside the chart area, never a
fabricated series.

---

## 3. Detector definitions

All prices are rounded to 2 decimals at the boundary; intermediate maths uses
floats. Parameters live in `trader_toolkit.DEFAULT_CONFIG` and are intentionally
configurable heuristics, not claims of reproducing any proprietary indicator.

### 3.1 Swing pivots and labels

* Pivot high at bar `i`: its high is strictly greater than the `pivot_strength`
  bars on each side.
* Pivot low at bar `i`: its low is strictly lower than the `pivot_strength` bars
  on each side.
* Default `pivot_strength = 2`.

A pivot is only **known** after the right-side bars close. Each pivot therefore
carries `confirmed_index` / `confirmed_time = index ± strength`. No downstream
signal is allowed before that bar.

Labels compare successive pivot prices:

| Label | Rule |
|---|---|
| `H` / `L` | First pivot of that kind |
| `HH` / `HL` | Higher than the previous pivot of the same kind |
| `LH` / `LL` | Lower than the previous pivot of the same kind |
| `EQH` / `EQL` | Equal (after 2-decimal rounding) |

### 3.2 BOS / CHoCH

The engine walks candles with only **confirmed** pivots in scope:

* Bullish event: close above the most recent confirmed swing high.
* Bearish event: close below the most recent confirmed swing low.
* If the prior structural trend was opposite, the event is labelled `CHoCH`;
  otherwise `BOS`. After a break, the reference level is cleared until a new
  confirmed pivot arrives, preventing duplicate signals on one level.
* Events carry `bar_index`, `time`, `level`, `direction`, `age_bars` and
  `developing` when they occur on the still-forming live candle.

### 3.3 Order blocks

A bullish order block is the last bearish candle immediately before a candle
that closes above its high with body ≥ `ob_displacement_atr × ATR`. The
bearish case is mirrored. The zone is the origin candle's high–low range.

Tracked per zone:

* `status`: `fresh` (never revisited), `mitigated` (touched but held), or
  `invalidated` (closed through the far side).
* `fill_pct`: percentage of the zone penetrated since creation.
* `retests`, `age_bars`, `displacement_atr`, `volume_ratio`, `confidence`.

Overlapping zones in the same direction (>60% overlap) are de-duplicated.
Confidence starts at 55, rises with displacement and volume, falls with age,
and loses 30 points if invalidated; zones below `ob_min_confidence` are dropped.

### 3.4 Fair value gaps

A three-candle imbalance:

* Bullish FVG: `low[i] > high[i-2]`, zone = `high[i-2] .. low[i]`.
* Bearish FVG: `high[i] < low[i-2]`, zone = `high[i] .. low[i-2]`.
* Gap must be ≥ `fvg_min_gap_atr × ATR`.

Status is `unmitigated`, `mitigated` or `invalidated` using the same
fill/close-through logic as order blocks. `fill_pct` is bounded to 0–100.

### 3.5 Liquidity

* Two or more swing highs (or lows) within `equal_tolerance_atr × ATR` of each
  other and within `liquidity_max_span` bars form a pool.
* `buy-side` pools sit above price (equal highs); `sell-side` pools below
  (equal lows).
* A **sweep** is a wick beyond the pooled level followed by a close back on the
  original side. A buy-side sweep is a bearish rejection; a sell-side sweep is
  bullish.
* `distance_atr` reports how far price currently is from each pool.

### 3.6 Fibonacci

Using the high/low of the last `fib_lookback` candles:

* `direction = up` when the high is the more recent extreme, otherwise `down`.
* Retracements (≤100%) and extensions (127.2%, 161.8%) are projected along the
  leg.
* `nearest` is the level closest to the current close with distance in points
  and ATR. `near_level` is true within `fib_proximity_atr × ATR`.

### 3.7 Trend engine

Weighted votes (sum 85) over: price vs EMA20, price vs EMA50, EMA20 vs EMA50,
EMA50 vs EMA200, EMA20 slope, MACD histogram sign and RSI regime. The net vote
is scaled to −100…+100; `|score| ≥ 15` sets a direction, otherwise `Sideways`.
Strength is the absolute net percentage.

Additional context:

* Momentum combines RSI bands and MACD histogram expansion.
* ADX (Wilder) with +DI/−DI labels trend strength (`Weak`/`Moderate`/`Strong`).
* ATR as a percentage of price, ranked against the available lookback, labels
  volatility `Low`/`Normal`/`High`.
* Volume confirmation requires the last candle's volume ≥ 1.2× its 20-bar
  average in the direction of the trend.
* Warnings fire for overbought/oversold RSI, >2.5 ATR extension from EMA20, ADX
  below 20, top-15% volatility and neutral alignment.

### 3.8 Confluence score

Each factor returns a bounded bullish and bearish contribution; the card shows
both scores and the net difference. Verdict thresholds: `net ≥ +15` bullish,
`net ≤ −15` bearish, otherwise neutral.

| Factor | Weight | Bullish input | Bearish input |
|---|---:|---|---|
| Trend | 20 | direction × strength | direction × strength |
| Market structure | 20 | bullish trend + recent bullish BOS/CHoCH | bearish trend + recent bearish event |
| Order block proximity | 15 | price above an active bullish OB within 0.9 ATR | price below an active bearish OB |
| Fair value gap | 10 | active bullish FVG below price within 1.2 ATR | active bearish FVG above price |
| Liquidity | 10 | recent sell-side sweep or nearby intact sell-side pool | recent buy-side sweep or nearby intact buy-side pool |
| Fibonacci | 5 | near a level with bullish leg bias | near a level with bearish leg bias |
| Volume | 5 | ≥1.2× average on an up candle | ≥1.2× average on a down candle |
| Momentum | 5 | positive RSI/MACD score | negative score |
| Multi-timeframe | 10 | share of timeframes bullish | share bearish |

`confidence` is a presentation heuristic (bounded 0–100) based on the absolute
net score, agreement and freshness. It is **not** a probability of profit.
`freshness` reports the age of the newest structural/sweep/zone event.

### 3.9 Multi-timeframe matrix

The endpoint fetches 5m, 15m, 1h and 1D independently (the requested interval
plus the other three). Each row is analysed with the same engine and reports its
own trend, structure summary, dominant SMC label, momentum and data provenance.
`status` is `Confirming` when the row agrees with the primary direction,
`Conflicting` when it disagrees, and `Neutral` when either side is neutral.
Agreement is never forced: a timeframe with insufficient history is marked
`Unavailable` with an error.

---

## 4. Confirmed vs developing

* Pivots are only emitted after their right-side confirmation bars close.
* BOS/CHoCH, OB, FVG and sweep events carry the bar on which they became true.
* During a live session the final candle is still forming. Any event on that bar
  is marked `developing` and the card adds a note that it may change until the
  close.
* When the market is closed, the existing chart fallback serves the previous
  completed session and `data_mode` is `historical`; the card surfaces that in
  the status pill and subtitle.

---

## 5. UI behaviour

* Timeframe buttons: 5m / 15m / 1h / 1D, each with a sensible lookback.
* Status pill: live session, historical session, or the provider error.
* Confluence verdict, bull/bear meters, confidence and freshness.
* Candlestick chart with EMA20/EMA50 overlays, a trend cloud between the two
  EMAs (blue when bullish, red when bearish, grey when neutral) and
  BOS/CHoCH/sweep markers.
* Order-block and FVG rectangles plus optional Fibonacci lines are drawn with a
  transparent SVG overlay using `series.priceToCoordinate()` and
  `timeScale().timeToCoordinate()`, so zones stay aligned while panning/zooming.
* Nearest support/resistance price lines.
* Tiles for trend, structure, OB, FVG, liquidity and Fibonacci.
* Evidence drawer lists every detection with level, status and confidence.
* Toggle chips turn EMA, OB, FVG, Fib and markers on/off without refetching.
* Responsive layouts collapse to one column; light theme is supported.
* The card mirrors the dashboard's ticker selector and polls every 60 seconds
  while visible.

---

## 6. Kite MCP mapping

Kite MCP is not configured in this repository, so the module uses the existing
Kite Connect adapter behind a deliberately MCP-shaped interface. No second
authentication flow or duplicate market feed is introduced.

| Toolkit need | Current adapter (`kite_client.py`) | Kite MCP equivalent |
|---|---|---|
| Latest price / quote | REST `ltp` / quote calls used by the market module | `get_ltp` |
| Current OHLC snapshot | quote/OHLC fields used by chain and market modules | `get_ohlc` |
| Intraday candles | `get_intraday_history(token, start, end, interval)` | `get_historical_data` (`5minute`, `15minute`, `60minute`) |
| Daily candles | `get_daily_history(token, start, end)` | `get_historical_data` (`day`) |
| Instrument token | `futures_engine.get_spot_instrument(client, ticker)` | instrument lookup exposed by the MCP server |

Because `trader_toolkit.build_toolkit()` only consumes normalised candles, a real
MCP transport can replace `_toolkit_snapshot()`'s fetch loop without touching
the detectors, API schema or UI.

### Provider rules

* Ticker defaults to the saved setting, then `NIFTY`.
* `days` is clamped to 1–30; daily candles still request at least 120 calendar
  days of history.
* One timeframe failing does not blank the card; that MTF row is `Unavailable`.
* A missing session returns `ok:false` and an explicit message.
* The chart cache is reused for 8 seconds and the toolkit cache for 20 seconds.

---

## 7. Assumptions and limitations

1. Displacement, equal-level tolerance, pivot strength and confluence weights
   are **configurable heuristics**. Markets do not guarantee these definitions.
2. Order blocks and FVGs are geometric zones, not proof of institutional
   intent; mitigation/invalidation rules are approximations.
3. Liquidity sweeps use wick-through + close-back; they do not measure actual
   stop orders or order-flow depth.
4. Fibonacci anchors come from the lookback high/low, not from manually chosen
   swings; different anchors produce different levels.
5. Confluence scores are relative rankings of evidence, not probabilities.
6. Exchange holidays are not known to the app; the existing weekday fallback
   may return no candles and the card will say so.
7. The still-forming candle can change any signal computed on it.
8. The card is read-only and educational; it does not place orders.

---

## 8. Tests

```bash
python -m pytest tests/test_trader_toolkit.py tests/test_tradeal_pro.py -q
```

Covered:

* candle validation, de-duplication and bad-row rejection,
* pivot confirmation timing (no look-ahead) and HH/HL/LH/LL labels,
* bullish BOS, CHoCH on direction flip,
* order-block detection and zone bounds,
* three-candle FVG detection and bounded fill percentage,
* equal highs + bearish sweep,
* Fibonacci retracement/extension maths,
* trend direction and EMA ordering on an aligned series,
* confluence bounds, component set, limitations,
* MTF rows with a deliberately conflicting timeframe,
* provider-error propagation,
* `/api/pro/toolkit` degradation without Kite and a full payload from a
  stubbed provider,
* dashboard markers so the card cannot silently disappear.
