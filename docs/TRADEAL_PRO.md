# Tradeal Pro dashboard

Tradeal Pro is the analytics-first dashboard served at `/`. It sits on top of
the existing Kite Connect data layer and is **read-only / educational**: it does
not place, modify or cancel orders, and it never presents simulated results as
live P&L.

The legacy trading cockpit is still available at `/classic` (and `/dashboard`).

---

## 1. Architecture

```
Browser (templates/tradeal_pro.html + static/tradeal_pro.{css,js})
        │  fetch /api/pro/*  (JSON, polling)
        ▼
pro_dashboard.py  ── cache + normalise + persistence
        │
        ├── pro_analytics.py   pure formulas (no I/O, fully unit-tested)
        ├── futures_engine.py  option chain: quotes, IV, Greeks, bid/ask, ΔOI
        ├── kite_client.py     REST quotes/history + WebSocket ticks
        ├── account_manager.py account list, funds, positions (read-only)
        └── data/*.json        settings, recorded snapshots, licensed imports
```

`pro_dashboard.init_pro(...)` is called from `app.py`; it registers the
blueprint and injects the host app's state, settings loader and account
helpers. Swapping the broker adapter only requires changing the thin functions
in `pro_dashboard.py`; the analytics and UI stay unchanged.

### Files

| Path | Purpose |
|---|---|
| `pro_analytics.py` | Pure, side-effect-free calculations. Missing input ⇒ `None` ⇒ UI shows N/A. |
| `trader_toolkit.py` | Pure SMC engine: pivots, BOS/CHoCH, OB, FVG, liquidity, Fib, trend, MTF, confluence. See `docs/ADVANCED_TRADER_TOOLKIT.md`. |
| `pro_dashboard.py` | Flask blueprint `/api/pro/*`, caches, persistence, provider adapters. |
| `templates/tradeal_pro.html` | Dashboard markup, drawers, modals, module layout. |
| `static/tradeal_pro.css` | Dark/light institutional themes, three densities, responsive rules. |
| `static/tradeal_pro.js` | Polling controller, keyed chain rendering, charts, settings, alerts. |
| `static/trader_toolkit.js` | Advanced Trader Toolkit card controller and overlay rendering. |
| `tests/test_tradeal_pro.py` | Analytics + API + chart-session tests. |
| `tests/test_trader_toolkit.py` | Detector, MTF and confluence tests with synthetic candles. |
| `futures_engine.py` | Chain builder: LTP, depth bid/ask, IV, Greeks, ΔOI vs snapshot. |
| `atm_edge_engine.py` | Black-76 pricing, strict implied vol, Greeks. |

---

## 2. Data integrity rules

1. **No fabricated values.** If a provider field is missing, the API returns
   `null`/`None` and the UI renders `N/A`, `—`, or `unavailable`.
2. **Every module carries provenance.** Responses include `source`, `as_of`
   (IST) and, where relevant, `data_mode`:
   - `live` – provider quote received during the current session.
   - `delayed` / `offline` – connection state from `/api/pro/health`.
   - `historical` – last completed session (chart fallback).
   - `simulated/educational` – payoff/strategy modelling, never live P&L.
   - `unavailable` – no authorised feed (e.g. FII/DII).
3. **ΔOI is snapshot-based.** `change_oi` compares the current chain snapshot
   with the previous server snapshot for the same contract. It is not the
   exchange's official day-change field, and the UI states this.
4. **IV rank/percentile need history.** At least 5 recorded observations are
   required. With fewer, both are `null`. Values are computed only from
   observed snapshots in `data/pro_history.json`.
5. **Premiums are never estimated for strategies.** If a required wing premium
   is missing, the payoff response is `ok:false` with an error, not a guessed
   number.
6. **No private scraping.** FII/DII data is only read from an authorised local
   import (`data/fii_dii.json`).

---

## 3. API reference

All endpoints are `GET` unless noted, return JSON and include `ok`.
`force=1` bypasses the short cache.

| Endpoint | Key response fields | Cache |
|---|---|---|
| `/api/pro/health` | `logged_in`, `connection`, `market_open`, `ist_time`, `last_chain_age_seconds`, `data_sources` | none |
| `/api/pro/market` | `indices[]` (`ticker`, `ltp`, `change`, `change_pct`, `open/high/low/prev_close`, `sparkline`, `as_of`, `source`, `data_mode`) | 3 s |
| `/api/pro/breadth` | `advances`, `declines`, `unchanged`, `breadth_pct`, `histogram[]`, `constituents`, `source` | 30 s |
| `/api/pro/chain?ticker=&expiry=&strikes_n=` | raw chain (`rows[]`, `spot_price`, `available_expiries`, `nearest_expiry`, totals) + `pro:{atm, straddle, expected_move, greeks, iv, oi, skew, iv_smile, oi_buildup, history, as_of_ts, source}` | 4 s |
| `/api/pro/accounts?account_id=` | `accounts[]`, `selected`, funds/P&L/MTM/positions (read-only) | live |
| `/api/pro/fii_dii` | `status` (`current`/`stale`/`unavailable`/`error`), `fii`, `dii`, `as_of`, `source` | file |
| `/api/pro/alerts?ticker=` | `alerts[]`, `thresholds`, `as_of` | live |
| `/api/pro/chart?ticker=&interval=&days=` | `candles[]`, `indicators{ema20,ema50,vwap,bollinger,rsi14,macd}`, `session`, `is_previous_session`, `data_mode` | 8 s |
| `/api/pro/toolkit?ticker=&interval=&days=` | SMC analysis: `structure`, `order_blocks`, `fvg`, `liquidity`, `fibonacci`, `trend`, `levels`, `confluence`, `mtf`, `markers`, `candles`, provenance | 20 s |
| `/api/pro/strategy?ticker=&strategy=` | `legs`, `curve[]`, `max_profit`, `max_loss`, `breakevens`, `spot`, `ok` | live |
| `/api/pro/strategies?ticker=` | four strategy cards with availability and payoff summaries | live |
| `/api/pro/history?ticker=&limit=` | recorded snapshots used by IV/OI trend | file |
| `/api/pro/settings` | current settings (GET) / save partial settings (POST JSON) | file |

`/api/pro/chain` rows contain `ce`/`pe` objects with:
`oi`, `change_oi`, `change_oi_pct`, `volume`, `ltp`, `prev_ltp`, `bid`, `ask`,
`tradingsymbol`, and (when solvable) `iv`, `delta`, `gamma`, `theta`, `vega`,
`rho`. `prev_ltp` is the last price from the previous snapshot and is used for
build-up classification when the exchange `change` field is absent.

---

## 4. Formulas (`pro_analytics.py`)

Units are explicit; rounding only happens at presentation time.

| Metric | Formula |
|---|---|
| PCR (OI) | `Σ put OI / Σ call OI` |
| Max Pain | Strike `K` minimising `Σ max(0, K−strike)·call_oi + Σ max(0, strike−K)·put_oi` |
| ATM | Nearest listed strike to spot by absolute distance |
| Straddle | `ATM CE LTP + ATM PE LTP` |
| Expected move | Points = straddle premium; % = premium / spot × 100; break-evens = spot ± premium. Model estimate, not a forecast. |
| ATM IV | Mean of ATM CE and PE implied vol, in percent |
| IV smile | Per-strike mean of CE and PE IV |
| Skew (2σ) | `OTM put IV − OTM call IV`, two strikes either side of ATM |
| IV Rank | `(current − min) / (max − min) × 100`, ≥ 5 observations |
| IV Percentile | `share of observations ≤ current × 100`, ≥ 5 observations |
| OI build-up | Price↑ OI↑ Long Buildup; Price↓ OI↑ Short Buildup; Price↑ OI↓ Short Covering; Price↓ OI↓ Long Unwinding |
| Breadth % | `advances / (advances + declines) × 100` (unchanged excluded) |
| MTM | `(LTP − average price) × signed quantity` |
| EMA | Standard exponential moving average, `α = 2/(n+1)`; no value until the first full window |
| VWAP | Cumulative `typical price × volume / cumulative volume` for the session |
| Bollinger | SMA ± `k × population standard deviation` |
| RSI | Wilder RSI, 0–100 |
| MACD | EMA(12) − EMA(26); signal = EMA(9) of MACD; histogram = MACD − signal |
| Payoff | Expiry intrinsic value per leg × lot size; wings use real chain premiums only |

Supported payoff structures: `long_straddle`, `short_strangle`,
`bull_call_spread`, `bear_put_spread`, `iron_condor`. Long straddle max profit
is `null` + `"Unlimited"` label; all outputs are educational.

### Greeks

`futures_engine` solves IV with `atm_edge_engine.solve_implied_vol_strict`
(Black-76). Illiquid/invalid inputs return `None`; the chain leaves those
fields empty rather than falling back to a synthetic default. Greeks are per
option contract as delivered by the engine.

---

## 5. Chart session fallback

The dashboard never shows a blank chart when the market is closed.

`_intraday_bounds(now, days)` selects:

| Condition | Window | `session` / `data_mode` |
|---|---|---|
| Weekday 09:15–15:30 | today 09:15 → now | `live session` / `live` |
| Weekday before 09:15 | previous weekday 09:15–15:30 | `previous trading session` / `historical` |
| Weekday after 15:30 | today 09:15–15:30 | `last completed session` / `historical` |
| Weekend | previous Friday 09:15–15:30 | `previous trading session` / `historical` |

Weekends are skipped; exchange holidays are not known to the app, so a holiday
may fall back to the prior weekday with no candles. The API then returns
`ok:false` with an explicit error rather than inventing data.

The subtitle shows the interval, session note and source; the quote line shows
`Close <price> · <date time> IST (prev session)` when the data is historical.
Chart timestamps are displayed in IST (Lightweight Charts renders UTC epochs;
the formatter applies +05:30 for display only).

---

## 6. Persistence

Created automatically under `data/`:

- **`pro_settings.json`** – saved by the Settings drawer / profile panel.
  ```json
  {
    "refresh_seconds": 15,
    "default_ticker": "NIFTY",
    "default_strikes_n": 10,
    "density": "compact",
    "theme": "tradeal-dark",
    "thresholds": {
      "index_move_pct": 1.0,
      "pcr_high": 1.2,
      "pcr_low": 0.8,
      "iv_percentile_high": 80.0,
      "iv_percentile_low": 20.0,
      "breadth_high": 70.0,
      "breadth_low": 30.0,
      "stale_seconds": 60.0
    }
  }
  ```
  `density` ∈ `compact | comfortable | expanded`; `theme` ∈
  `tradeal-dark | tradeal-light`.
- **`pro_history.json`** – throttled snapshots (≥30 s per ticker/expiry, disk
  write ≤ every 10 s, last 2000 rows). Used for IV rank/percentile and OI
  history. Deleting it only resets those derived metrics.
- **`fii_dii.json`** – optional authorised import:
  ```json
  {
    "as_of": "2026-12-03",
    "source": "Licensed vendor name",
    "unit": "₹ crore",
    "fii": {"buy": 12000, "sell": 11000, "net": 1000},
    "dii": {"buy": 9000, "sell": 8500, "net": 500}
  }
  ```
  Snapshots older than 4 calendar days are marked `stale`; missing values stay
  `N/A`.

---

## 7. UI

- **Themes:** institutional dark (`#080D19`, `#10192A`, `#111D30`, electric
  blue, violet, emerald, amber) and a light variant.
- **Densities:** compact / comfortable / expanded, persisted in settings.
- **Option chain:** keyed DOM updates (rows are reused, not re-created per
  tick), two sticky header rows, ATM auto-centering, expandable Greek rows,
  column chooser, calls/puts/both mode, ±strike window, horizontal scroll on
  narrow screens.
- **Performance:** short server caches; 15 s default polling; charts are
  created once and updated in place; no full-page re-render per tick.
- **Accessibility:** labelled icon buttons, visible focus, `aria-live` toast
  region, keyboard-accessible drawers/modals.

### Responsive behaviour

| Width | Layout |
|---|---|
| > 1520 px | full sidebar, 6-up index row, 3-up analysis grid |
| ≤ 1520 px | 4-up indices, 2-up bottom grid |
| ≤ 1120 px | icon sidebar, 2-up analysis, 1-up chain |
| ≤ 820 px | 2-up indices/metrics, single-column analysis, wrapped chain controls |
| ≤ 560 px | 1-up cards, search hidden, 1-up accounts, horizontal chain scroll |

Verified with an iframe harness at 390 / 480 / 560 / 768 / 1024 / 1280 px:
`documentElement.scrollWidth === clientWidth` at every width (no page-level
horizontal overflow). Only the option chain table scrolls horizontally by
design.

---

## 8. Configuration

Kite credentials and account metadata come from the existing project files:

- `accounts.json` – account list (`id`, `label`, `api_key`, `api_secret`,
  risk settings). The Pro dashboard only reads funds/positions.
- `.env` / environment – optional `KITE_API_KEY`, `KITE_API_SECRET`.
- `token.json` – Kite access token. It expires daily; log in at `/login`
  (or the legacy flow) to refresh it.

Behaviour without a valid token: the page still renders. Index/chain/strategy
values show `N/A`, the health endpoint reports `offline`, and the banner says
values are unavailable. No demo values are substituted.

Start the app:

```bash
python app.py          # http://127.0.0.1:5050
```

The legacy cockpit: `http://127.0.0.1:5050/classic`.

---

## 9. Tests

```bash
python -m pytest -q
```

`tests/test_tradeal_pro.py` covers the analytics formulas, chain enrichment
contract, payoff availability rules, IV history minimums, settings round-trip,
FII/DII adapter behaviour, and chart session selection (pre-market, weekend,
live, after-close). The full suite currently reports **203 passed**.

The tests do not call Kite: they inject fixtures/adapters, so they run offline.

---

## 10. Limits & compliance

- Read-only: no order placement, modification or cancellation.
- Educational analytics only; nothing is a recommendation or solicitation.
- Simulated payoffs/portfolios are labelled and must not be treated as live
  results.
- Market breadth is derived from the Nifty 50 constituent quotes available to
  the configured Kite account, not from an exchange breadth feed.
- Exchange holidays are not modelled; the chart fallback uses weekdays only.
- IV rank/percentile are only as good as the locally recorded snapshot
  history; a fresh install shows `N/A` until enough observations exist.
- FII/DII requires a licensed import; the app does not scrape NSE/BSE.
