"""
Tradeal Pro — provider-independent dashboard API.

Data flow
---------
Kite Connect (REST ticks/quotes + historical candles)
        │
        ├─ normalise & validate in this module
        ├─ cache with timestamps and stale detection
        ├─ pure calculations in pro_analytics.py
        └─ JSON consumed by static/tradeal_pro.js

The module is deliberately free of browser/state assumptions: it receives
callables from ``app.py`` at registration time, so it can be unit-tested and
swapped to another broker adapter without touching the UI.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import threading
import time
from typing import Any, Dict, List, Optional

from flask import Blueprint, jsonify, request

import account_manager
import futures_engine
import pro_analytics as pa
import trader_toolkit as tt

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
HISTORY_PATH = os.path.join(DATA_DIR, "pro_history.json")
FII_DII_PATH = os.path.join(DATA_DIR, "fii_dii.json")
PRO_SETTINGS_PATH = os.path.join(DATA_DIR, "pro_settings.json")

pro_bp = Blueprint("tradeal_pro", __name__)

_LOCK = threading.RLock()
_MARKET_CACHE = {"ts": 0.0, "data": None}
_SPARK_CACHE: Dict[str, Dict[str, Any]] = {}
_BREADTH_CACHE = {"ts": 0.0, "data": None}
_CHAIN_CACHE: Dict[str, Dict[str, Any]] = {}
_CHART_CACHE: Dict[str, Dict[str, Any]] = {}
_TOOLKIT_CACHE: Dict[str, Dict[str, Any]] = {}
_FUNDS_CACHE: Dict[str, Dict[str, Any]] = {}
_HISTORY: List[Dict[str, Any]] = []
_HISTORY_LOADED = False
_HISTORY_LAST_WRITE = 0.0

INDICES = (
    ("NIFTY", "NIFTY 50", "NSE:NIFTY 50", "NSE", "NIFTY 50"),
    ("BANKNIFTY", "BANKNIFTY", "NSE:NIFTY BANK", "NSE", "NIFTY BANK"),
    ("FINNIFTY", "FINNIFTY", "NSE:NIFTY FIN SERVICE", "NSE", "NIFTY FIN SERVICE"),
    ("SENSEX", "SENSEX", "BSE:SENSEX", "BSE", "SENSEX"),
    ("MIDCPNIFTY", "MIDCPNIFTY", "NSE:NIFTY MID SELECT", "NSE", "NIFTY MID SELECT"),
    ("INDIA VIX", "INDIA VIX", "NSE:INDIA VIX", "NSE", "INDIA VIX"),
)

DEFAULT_PRO_SETTINGS = {
    "refresh_seconds": 3,
    "default_ticker": "NIFTY",
    "default_strikes_n": 10,
    "density": "compact",
    "theme": "dark",
    "thresholds": dict(pa.DEFAULT_THRESHOLDS),
}


# ---------------------------------------------------------------------------
# Registration / context
# ---------------------------------------------------------------------------

def init_pro(app, *, state, state_lock, load_settings, get_guardian_for_account,
             get_account_available_funds, notifier=None):
    """Register the blueprint and inject thin adapters to the host app."""
    app.extensions["tradeal_pro"] = {
        "state": state,
        "state_lock": state_lock,
        "load_settings": load_settings,
        "get_guardian_for_account": get_guardian_for_account,
        "get_account_available_funds": get_account_available_funds,
        "notifier": notifier,
    }
    app.register_blueprint(pro_bp)


def _ctx() -> Dict[str, Any]:
    from flask import current_app
    return current_app.extensions["tradeal_pro"]


def _client_and_login():
    ctx = _ctx()
    with ctx["state_lock"]:
        return ctx["state"].get("kite_client"), bool(ctx["state"].get("logged_in"))


def _settings() -> Dict[str, Any]:
    try:
        return _ctx()["load_settings"]() or {}
    except Exception:
        return {}


def _now() -> _dt.datetime:
    return pa.ist_now()


def _is_market_open(now: Optional[_dt.datetime] = None) -> bool:
    now = now or _now()
    if now.weekday() >= 5:
        return False
    return _dt.time(9, 15) <= now.time() <= _dt.time(15, 30)


def _iso_now() -> str:
    return _now().strftime("%Y-%m-%d %H:%M:%S IST")


def _num(value, digits=2):
    out = pa.as_float(value)
    return round(out, digits) if out is not None else None


# ---------------------------------------------------------------------------
# Persistent stores (history + settings)
# ---------------------------------------------------------------------------

def _ensure_data_dir():
    os.makedirs(DATA_DIR, exist_ok=True)


def _load_history() -> List[Dict[str, Any]]:
    global _HISTORY, _HISTORY_LOADED
    with _LOCK:
        if _HISTORY_LOADED:
            return _HISTORY
        _ensure_data_dir()
        try:
            if os.path.exists(HISTORY_PATH):
                with open(HISTORY_PATH, "r", encoding="utf-8") as fh:
                    raw = json.load(fh)
                _HISTORY = raw if isinstance(raw, list) else []
        except Exception:
            _HISTORY = []
        _HISTORY_LOADED = True
        return _HISTORY


def _write_history() -> None:
    global _HISTORY_LAST_WRITE
    now = time.time()
    if now - _HISTORY_LAST_WRITE < 10.0:
        return
    _HISTORY_LAST_WRITE = now
    _ensure_data_dir()
    tmp = HISTORY_PATH + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(_HISTORY[-2000:], fh, ensure_ascii=False)
        os.replace(tmp, HISTORY_PATH)
    except Exception:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass


def _record_history(chain: Dict[str, Any]) -> None:
    """Append a throttled market snapshot used for IV percentile/OI trend."""
    history = _load_history()
    now = time.time()
    key = (chain.get("ticker"), str(chain.get("nearest_expiry")))
    last = None
    for row in reversed(history):
        if (row.get("ticker"), str(row.get("expiry"))) == key:
            last = row
            break
    if last and now - float(last.get("ts") or 0) < 30.0:
        return
    history.append({
        "ts": now,
        "time": _now().strftime("%H:%M:%S"),
        "ticker": chain.get("ticker"),
        "expiry": str(chain.get("nearest_expiry")),
        "atm_iv": chain.get("atm_iv"),
        "pcr": chain.get("pcr"),
        "spot": chain.get("spot_price"),
        "max_pain": chain.get("max_pain"),
        "total_call_oi": chain.get("total_call_oi"),
        "total_put_oi": chain.get("total_put_oi"),
    })
    _write_history()


def _iv_stats(chain: Dict[str, Any]) -> Dict[str, Any]:
    _record_history(chain)
    history = _load_history()
    vals = [
        r.get("atm_iv") for r in history
        if r.get("ticker") == chain.get("ticker") and r.get("atm_iv") is not None
    ][-250:]
    return pa.iv_rank(chain.get("atm_iv"), vals)


def _history_series(ticker: str, limit: int = 60) -> List[Dict[str, Any]]:
    rows = [r for r in _load_history() if r.get("ticker") == ticker][-max(2, min(240, limit)):]
    return [dict(r) for r in rows]


def _load_pro_settings() -> Dict[str, Any]:
    _ensure_data_dir()
    out = json.loads(json.dumps(DEFAULT_PRO_SETTINGS))
    if os.path.exists(PRO_SETTINGS_PATH):
        try:
            with open(PRO_SETTINGS_PATH, "r", encoding="utf-8") as fh:
                stored = json.load(fh) or {}
            for k in ("refresh_seconds", "default_ticker", "default_strikes_n", "density", "theme"):
                if k in stored:
                    out[k] = stored[k]
            thresholds = stored.get("thresholds") or {}
            for k in out["thresholds"]:
                if k in thresholds:
                    parsed = pa.as_float(thresholds[k])
                    if parsed is not None:
                        out["thresholds"][k] = parsed
        except Exception:
            pass
    return out


def _save_pro_settings(incoming: Dict[str, Any]) -> Dict[str, Any]:
    current = _load_pro_settings()
    for k in ("refresh_seconds", "default_ticker", "default_strikes_n", "density", "theme"):
        if k in incoming and incoming[k] is not None:
            current[k] = incoming[k]
    if isinstance(incoming.get("thresholds"), dict):
        for k in current["thresholds"]:
            parsed = pa.as_float(incoming["thresholds"].get(k))
            if parsed is not None:
                current["thresholds"][k] = parsed
    _ensure_data_dir()
    with open(PRO_SETTINGS_PATH, "w", encoding="utf-8") as fh:
        json.dump(current, fh, indent=2)
    return current


# ---------------------------------------------------------------------------
# Market overview / sparklines / breadth
# ---------------------------------------------------------------------------

def _sparkline(client, exchange: str, symbol: str, cache_key: str) -> List[float]:
    cached = _SPARK_CACHE.get(cache_key)
    if cached and time.time() - cached["ts"] < 120.0:
        return cached["values"]
    values: List[float] = []
    try:
        instr = client.get_index_instrument(symbol, exchange=exchange)
        today = _dt.date.today()
        start = _dt.datetime.combine(today, _dt.time(9, 15))
        end = _now().replace(tzinfo=None)
        if end > start:
            raw = client.get_intraday_history(instr["instrument_token"], start, end, interval="5minute") or []
            values = [round(float(c["close"]), 2) for c in raw if c.get("close") is not None][-48:]
    except Exception:
        values = []
    _SPARK_CACHE[cache_key] = {"ts": time.time(), "values": values}
    return values


def _market_snapshot(force: bool = False) -> Dict[str, Any]:
    client, logged_in = _client_and_login()
    if not client or not logged_in:
        return {
            "ok": False,
            "error": "Kite session not connected",
            "indices": [],
            "market_open": _is_market_open(),
            "as_of": _iso_now(),
            "source": "Kite Connect",
        }
    with _LOCK:
        cached = _MARKET_CACHE["data"]
        if cached and not force and time.time() - _MARKET_CACHE["ts"] < 1.5:
            return cached
    try:
        quote = client.get_quote([row[2] for row in INDICES]) or {}
        out = []
        for sym, label, qkey, exch, spark_sym in INDICES:
            q = quote.get(qkey) or {}
            ltp = pa.as_float(q.get("last_price"))
            ohlc = q.get("ohlc") or {}
            prev = pa.as_float(ohlc.get("close"))
            net = pa.as_float(q.get("net_change"))
            if prev is None and ltp is not None and net is not None:
                prev = ltp - net
            change = (ltp - prev) if (ltp is not None and prev is not None) else None
            change_pct = pa.pct_change(ltp, prev)
            out.append({
                "symbol": sym,
                "label": label,
                "ltp": _num(ltp),
                "change": _num(change),
                "change_pct": _num(change_pct),
                "high": _num(ohlc.get("high")),
                "low": _num(ohlc.get("low")),
                "open": _num(ohlc.get("open")),
                "prev_close": _num(prev),
                "sparkline": _sparkline(client, exch, spark_sym, sym),
                "timestamp": _now().strftime("%H:%M:%S"),
                "source": "Kite Connect REST",
            })
        data = {
            "ok": True,
            "indices": out,
            "market_open": _is_market_open(),
            "as_of": _iso_now(),
            "as_of_ts": time.time(),
            "source": "Kite Connect REST quote",
            "data_mode": "live",
        }
        with _LOCK:
            _MARKET_CACHE.update({"ts": time.time(), "data": data})
        return data
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc), "indices": [], "as_of": _iso_now(),
                "source": "Kite Connect REST quote"}


def _breadth_snapshot(force: bool = False) -> Dict[str, Any]:
    client, logged_in = _client_and_login()
    if not client or not logged_in:
        return {"ok": False, "error": "Kite session not connected", "as_of": _iso_now(),
                "source": "Nifty 50 constituent quotes"}
    with _LOCK:
        cached = _BREADTH_CACHE["data"]
        if cached and not force and time.time() - _BREADTH_CACHE["ts"] < 30.0:
            return cached
    try:
        keys = [f"NSE:{sym}" for sym in pa.NIFTY50_SYMBOLS]
        quotes = client.get_quote(keys) or {}
        normalised = {}
        for sym in pa.NIFTY50_SYMBOLS:
            q = quotes.get(f"NSE:{sym}")
            if q:
                normalised[sym] = q
        breadth = pa.calculate_breadth(normalised)
        breadth.update({
            "ok": True,
            "as_of": _iso_now(),
            "as_of_ts": time.time(),
            "source": "Kite Connect REST quote (Nifty 50 constituents)",
            "data_mode": "live",
        })
        with _LOCK:
            _BREADTH_CACHE.update({"ts": time.time(), "data": breadth})
        return breadth
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc), "as_of": _iso_now(),
                "source": "Nifty 50 constituent quotes"}


# ---------------------------------------------------------------------------
# Option chain
# ---------------------------------------------------------------------------

def _chain_snapshot(ticker: str, expiry: Optional[str], strikes_n: int, force: bool) -> Dict[str, Any]:
    ticker = (ticker or "NIFTY").strip().upper()
    strikes_n = max(5, min(25, int(strikes_n or 10)))
    key = f"{ticker}|{expiry or ''}|{strikes_n}"
    with _LOCK:
        cached = _CHAIN_CACHE.get(key)
        if cached and not force and time.time() - cached["ts"] < 2.0:
            return cached["data"]
    client, logged_in = _client_and_login()
    if not client or not logged_in:
        return {"ok": False, "error": "Kite session not connected", "ticker": ticker,
                "as_of": _iso_now(), "source": "Kite Connect"}
    try:
        raw = futures_engine.build_option_chain_data(
            kite_client=client,
            ticker=ticker,
            settings=_settings(),
            log=lambda _m: None,
            target_expiry=expiry or None,
            force_live=bool(force),
            strikes_n=strikes_n,
        )
        if not raw:
            return {"ok": False, "error": f"Option chain unavailable for {ticker}",
                    "ticker": ticker, "as_of": _iso_now(), "source": "Kite Connect NFO/BFO"}
        rows = raw.get("rows") or []
        atm = raw.get("atm_strike")
        straddle = pa.calculate_straddle(raw.get("ce_premium"), raw.get("pe_premium"))
        expected = pa.calculate_expected_move(straddle, raw.get("spot_price"))
        greeks = pa.greeks_snapshot(rows, atm)
        iv_snap = pa.atm_iv_snapshot(rows, atm)
        oi = pa.oi_summary(rows)
        iv_stats = _iv_stats(raw)
        raw["iv_rank"] = iv_stats.get("iv_rank")
        raw["iv_percentile"] = iv_stats.get("iv_percentile")
        raw["iv_percentile_basis"] = iv_stats.get("basis")
        raw["pro"] = {
            "atm": atm,
            "straddle": straddle,
            "expected_move": expected,
            "greeks": greeks,
            "iv": {**iv_snap, **iv_stats},
            "oi": oi,
            "skew": pa.skew_snapshot(rows, atm),
            "iv_smile": pa.iv_smile(rows),
            "trap": pa.compute_trap_indicator(raw),
            "oi_buildup": [
                {
                    "strike": r.get("strike"),
                    "call": pa.buildup_label(
                        pa.pct_change((r.get("ce") or {}).get("ltp"), (r.get("ce") or {}).get("prev_ltp")),
                        (r.get("ce") or {}).get("change_oi_pct"),
                    ),
                    "put": pa.buildup_label(
                        pa.pct_change((r.get("pe") or {}).get("ltp"), (r.get("pe") or {}).get("prev_ltp")),
                        (r.get("pe") or {}).get("change_oi_pct"),
                    ),
                }
                for r in rows
            ],
            "history": _history_series(ticker, 80),
            "as_of": _iso_now(),
            "as_of_ts": time.time(),
            "source": "Kite Connect NFO/BFO quotes",
            "data_mode": "live",
            "change_oi_basis": "previous server snapshot",
            "assumptions": [
                "IV/Greeks use Black-76 (r=0) with expiry-day 15:30 IST time decay.",
                "IV rank/percentile becomes available after five recorded snapshots.",
                "OI change is measured against the previous server snapshot, not invented.",
            ],
        }
        result = {"ok": True, **raw}
        with _LOCK:
            _CHAIN_CACHE[key] = {"ts": time.time(), "data": result}
            try:
                ctx = _ctx()
                with ctx["state_lock"]:
                    ctx["state"]["last_option_chain"] = raw
            except Exception:
                pass
        return result
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc), "ticker": ticker,
                "as_of": _iso_now(), "source": "Kite Connect NFO/BFO"}


# ---------------------------------------------------------------------------
# Accounts / portfolio
# ---------------------------------------------------------------------------

def _accounts_snapshot(selected: str = "all") -> Dict[str, Any]:
    ctx = _ctx()
    try:
        configs = account_manager.load_accounts(ctx["load_settings"])
    except Exception:
        configs = []
    accounts: List[Dict[str, Any]] = []
    combined_funds = 0.0
    combined_day = 0.0
    combined_mtm = 0.0
    combined_positions = 0
    all_positions: List[Dict[str, Any]] = []

    for cfg in configs:
        aid = cfg.get("id", "primary")
        client, guardian = ctx["get_guardian_for_account"](aid)
        state = {}
        if guardian is not None:
            try:
                state = guardian.get_state() or {}
            except Exception:
                state = {}
        funds = None
        if client is not None:
            now_f = time.time()
            with _LOCK:
                fc = _FUNDS_CACHE.get(aid)
            if fc and (now_f - fc["ts"] < 15.0):
                funds = fc["val"]
            else:
                try:
                    funds = ctx["get_account_available_funds"](client, aid)
                    if funds is not None:
                        with _LOCK:
                            _FUNDS_CACHE[aid] = {"ts": now_f, "val": funds}
                except Exception:
                    funds = fc["val"] if fc else None
        day_pnl = _num(state.get("day_total_pnl"))
        mtm = _num(state.get("current_mtm"))
        positions = []
        for p in state.get("positions") or []:
            qty = pa.as_float(p.get("quantity"))
            avg = pa.as_float(p.get("average_price"))
            ltp = pa.as_float(p.get("last_price"))
            pnl = pa.as_float(p.get("pnl"))
            if pnl is None:
                pnl = pa.calculate_mtm(qty, avg, ltp)
            positions.append({
                "symbol": p.get("tradingsymbol") or p.get("symbol") or "—",
                "side": "SHORT" if (qty or 0) < 0 else "LONG",
                "quantity": int(qty or 0),
                "average_price": _num(avg),
                "last_price": _num(ltp),
                "pnl": _num(pnl),
                "value": _num((qty or 0) * (ltp if ltp is not None else (avg or 0))),
            })
            all_positions.append({**positions[-1], "account_id": aid, "account_label": cfg.get("label", aid)})
        if funds is not None:
            combined_funds += float(funds)
        if day_pnl is not None:
            combined_day += float(day_pnl)
        if mtm is not None:
            combined_mtm += float(mtm)
        combined_positions += len(positions)
        accounts.append({
            "id": aid,
            "label": cfg.get("label") or ("Primary Kite" if aid == "primary" else aid),
            "connected": bool(client is not None),
            "dry_run": bool(cfg.get("dry_run", True)),
            "available_funds": _num(funds),
            "day_pnl": day_pnl,
            "day_return_pct": _num((day_pnl / funds) * 100.0) if (day_pnl is not None and funds) else None,
            "current_mtm": mtm,
            "open_positions": len(positions),
            "positions": positions,
            "data_mode": "paper" if cfg.get("dry_run", True) else "live",
            "as_of": _iso_now(),
        })

    selected_account = next((a for a in accounts if a["id"] == selected), None)
    if selected == "all" or selected_account is None:
        view = {
            "id": "all",
            "label": "Combined Portfolio",
            "available_funds": _num(combined_funds) if combined_funds else None,
            "day_pnl": _num(combined_day) if (combined_day or combined_funds) else None,
            "day_return_pct": _num((combined_day / combined_funds) * 100.0) if combined_funds else None,
            "current_mtm": _num(combined_mtm) if (combined_mtm or combined_funds) else None,
            "open_positions": combined_positions,
            "positions": all_positions,
        }
    else:
        view = selected_account

    # Exposure distribution by simple underlying prefix (best effort).
    allocation = []
    for pos in view.get("positions") or []:
        value = abs(pos.get("value") or 0.0)
        if value <= 0:
            continue
        allocation.append({"label": pos.get("symbol"), "value": round(value, 2)})
    allocation.sort(key=lambda x: x["value"], reverse=True)
    cash = view.get("available_funds") or 0.0
    total_alloc = sum(a["value"] for a in allocation) + abs(cash)
    allocation_pct = [
        {**a, "pct": round((a["value"] / total_alloc) * 100.0, 1) if total_alloc else 0.0}
        for a in allocation[:8]
    ]
    if cash and total_alloc:
        allocation_pct.append({"label": "Cash", "value": round(abs(cash), 2),
                              "pct": round((abs(cash) / total_alloc) * 100.0, 1)})

    return {
        "ok": True,
        "accounts": accounts,
        "selected": view,
        "combined": {
            "available_funds": _num(combined_funds) if combined_funds else None,
            "day_pnl": _num(combined_day) if (combined_day or combined_funds) else None,
            "current_mtm": _num(combined_mtm) if (combined_mtm or combined_funds) else None,
            "open_positions": combined_positions,
        },
        "allocation": allocation_pct,
        "as_of": _iso_now(),
        "source": "Kite Connect margins + Position Guardian",
        "data_mode": "live/paper per account",
    }


# ---------------------------------------------------------------------------
# FII / DII adapter
# ---------------------------------------------------------------------------

_FII_DII_CACHE: Dict[str, Any] = {"ts": 0.0, "data": None}


def _fetch_nse_fii_dii() -> Optional[Dict[str, Any]]:
    import requests
    now_ts = time.time()
    if _FII_DII_CACHE["data"] and (now_ts - _FII_DII_CACHE["ts"] < 300.0):
        return _FII_DII_CACHE["data"]
    try:
        sess = requests.Session()
        hdrs = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
            "Accept": "application/json, text/plain, */*",
            "Referer": "https://www.nseindia.com/reports/fii-dii",
        }
        sess.get("https://www.nseindia.com", headers=hdrs, timeout=5)
        r = sess.get("https://www.nseindia.com/api/fiidiiTradeReact", headers=hdrs, timeout=5)
        if r.status_code != 200:
            return None
        rows = r.json() or []
        fii_row = next((x for x in rows if "FII" in str(x.get("category", "")).upper()), None)
        dii_row = next((x for x in rows if "DII" in str(x.get("category", "")).upper()), None)
        if not fii_row and not dii_row:
            return None
        as_of = (fii_row or dii_row or {}).get("date")
        res = {
            "ok": True,
            "status": "current",
            "reason": None,
            "source": "NSE India (fiidiiTradeReact)",
            "as_of": as_of,
            "age_days": 0,
            "fii": {
                "buy": pa.as_float((fii_row or {}).get("buyValue")),
                "sell": pa.as_float((fii_row or {}).get("sellValue")),
                "net": pa.as_float((fii_row or {}).get("netValue")),
            },
            "dii": {
                "buy": pa.as_float((dii_row or {}).get("buyValue")),
                "sell": pa.as_float((dii_row or {}).get("sellValue")),
                "net": pa.as_float((dii_row or {}).get("netValue")),
            },
            "unit": "₹ crore",
        }
        _FII_DII_CACHE["ts"] = now_ts
        _FII_DII_CACHE["data"] = res
        return res
    except Exception:
        return None


def _fii_dii_snapshot() -> Dict[str, Any]:
    """Reads FII_DII_PATH if explicitly present, otherwise fetches live daily FII/DII from NSE India."""
    if not os.path.exists(FII_DII_PATH) and not os.environ.get("PYTEST_CURRENT_TEST"):
        live = _fetch_nse_fii_dii()
        if live:
            return live
    default = {
        "ok": True,
        "status": "unavailable",
        "reason": "No authorised FII/DII feed configured",
        "source": "N/A",
        "as_of": None,
        "fii": {"buy": None, "sell": None, "net": None},
        "dii": {"buy": None, "sell": None, "net": None},
        "unit": "₹ crore",
    }
    if not os.path.exists(FII_DII_PATH):
        return default
    try:
        with open(FII_DII_PATH, "r", encoding="utf-8") as fh:
            raw = json.load(fh) or {}
        as_of = raw.get("as_of")
        age_days = None
        if as_of:
            try:
                age_days = (_now().date() - _dt.date.fromisoformat(str(as_of)[:10])).days
            except Exception:
                age_days = None
        status = "current" if (age_days is not None and 0 <= age_days <= 4) else "stale"
        return {
            "ok": True,
            "status": status,
            "reason": None if status == "current" else "Feed snapshot is older than 4 calendar days",
            "source": raw.get("source") or "Manual authorised import",
            "as_of": as_of,
            "age_days": age_days,
            "fii": {k: pa.as_float((raw.get("fii") or {}).get(k)) for k in ("buy", "sell", "net")},
            "dii": {k: pa.as_float((raw.get("dii") or {}).get(k)) for k in ("buy", "sell", "net")},
            "unit": raw.get("unit") or "₹ crore",
        }
    except Exception as exc:  # noqa: BLE001
        return {**default, "status": "error", "reason": str(exc)}


# ---------------------------------------------------------------------------
# Alerts (LiveMint Global & Indian Volatility News — Today & Yesterday)
# ---------------------------------------------------------------------------

_LIVEMINT_CACHE: Dict[str, Any] = {"ts": 0.0, "items": []}
_LIVEMINT_FEEDS = (
    "https://www.livemint.com/rss/markets",
    "https://www.livemint.com/rss/economy",
    "https://www.livemint.com/rss/news",
)

_VOL_KEYWORDS = {
    "RBI / Fed": (
        "rbi", "repo rate", "mpc", "monetary policy", "rate cut", "rate hike",
        "crr", "slr", "liquidity", "fed", "fomc", "powell", "federal reserve",
        "central bank", "treasury", "bond yield", "cpi", "inflation", "gdp",
        "payroll", "ecb", "boj", "interest rate", "malhotra",
    ),
    "War / Global": (
        "war", "missile", "strike", "conflict", "geopolit", "sanction", "tariff",
        "trade war", "trump", "middle east", "russia", "ukraine", "israel", "iran",
        "red sea", "ceasefire", "dow", "nasdaq", "s&p", "wall street", "nikkei",
        "hang seng", "global market", "asian market", "us market", "european market",
    ),
    "Gold / Crude": (
        "gold", "silver", "crude", "brent", "oil price", "opec", "mcx",
        "bullion", "dollar index", "rupee", "usdinr", "inr", "commodity",
    ),
    "India Market": (
        "nifty", "sensex", "bank nifty", "banknifty", "india vix", "vix",
        "volatility", "crash", "selloff", "sell-off", "rally", "fii", "dii",
        "expiry", "f&o", "gift nifty", "sebi", "dalal street", "stock market",
    ),
}

_HIGH_VOL_TRIGGERS = (
    "rbi", "repo", "mpc", "fed", "fomc", "powell", "war", "missile", "strike",
    "tariff", "crash", "selloff", "sell-off", "vix", "volatility", "inflation",
    "cpi", "crude", "gold", "rate cut", "rate hike", "emergency", "crisis",
)


def _classify_livemint_item(title: str, desc: str) -> Optional[Tuple[str, bool]]:
    blob = f"{title} {desc}".lower()
    matched_cat = None
    for cat, kws in _VOL_KEYWORDS.items():
        if any(kw in blob for kw in kws):
            matched_cat = cat
            break
    if not matched_cat:
        return None
    is_high = any(hw in blob for hw in _HIGH_VOL_TRIGGERS)
    return matched_cat, is_high


def _fetch_livemint_volatility_news(force: bool = False) -> List[Dict[str, Any]]:
    import email.utils
    import re
    import xml.etree.ElementTree as ET
    import requests

    now_ts = time.time()
    if not force and _LIVEMINT_CACHE["items"] and (now_ts - _LIVEMINT_CACHE["ts"] < 180.0):
        return list(_LIVEMINT_CACHE["items"])

    ist_offset = _dt.timedelta(hours=5, minutes=30)
    ist_now = _dt.datetime.utcnow() + ist_offset
    today_ist = ist_now.date()
    yesterday_ist = today_ist - _dt.timedelta(days=1)

    seen_titles = set()
    items: List[Dict[str, Any]] = []

    for url in _LIVEMINT_FEEDS:
        try:
            resp = requests.get(url, headers={"User-Agent": "Mozilla/5.0 (TradeAiPro/1.0)"}, timeout=6)
            if resp.status_code != 200 or not resp.text:
                continue
            root = ET.fromstring(resp.text)
            for node in root.findall(".//item"):
                title = (node.findtext("title") or "").strip()
                link = (node.findtext("link") or "").strip()
                pub_raw = (node.findtext("pubDate") or "").strip()
                desc_raw = (node.findtext("description") or "").strip()
                desc = re.sub(r"<[^>]+>", " ", desc_raw)
                desc = re.sub(r"\s+", " ", desc).strip()
                if not title or not pub_raw:
                    continue

                norm = re.sub(r"[^a-z0-9]+", "", title.lower())[:64]
                if norm in seen_titles:
                    continue

                try:
                    dt_parsed = email.utils.parsedate_to_datetime(pub_raw)
                    if dt_parsed.tzinfo is not None:
                        dt_utc = dt_parsed.astimezone(_dt.timezone.utc).replace(tzinfo=None)
                    else:
                        dt_utc = dt_parsed
                    dt_ist = dt_utc + ist_offset
                except Exception:
                    continue

                pub_date = dt_ist.date()
                if pub_date not in (today_ist, yesterday_ist):
                    continue

                cls = _classify_livemint_item(title, desc)
                if not cls:
                    continue
                category, is_high = cls
                seen_titles.add(norm)
                day_tag = "TODAY" if pub_date == today_ist else "YESTERDAY"
                items.append({
                    "symbol": category,
                    "metric": "HIGH VOLATILITY" if is_high else "MARKET CUE",
                    "category": category,
                    "tone": "negative" if is_high else "positive",
                    "status": "high" if is_high else "normal",
                    "title": title,
                    "message": title,
                    "summary": desc[:160] + ("…" if len(desc) > 160 else ""),
                    "link": link,
                    "day_tag": day_tag,
                    "time": f"{day_tag} · {dt_ist.strftime('%H:%M IST')}",
                    "pub_ts": dt_ist.timestamp(),
                    "source": "LiveMint RSS",
                })
        except Exception:
            continue

    items.sort(key=lambda x: (0 if x.get("status") == "high" else 1, -(x.get("pub_ts") or 0.0)))
    items = items[:30]
    _LIVEMINT_CACHE["ts"] = now_ts
    _LIVEMINT_CACHE["items"] = items
    return items


def _is_alert_window_open(now: Optional[_dt.datetime] = None) -> bool:
    """Allow automated market/regime/toolkit alerts only on weekdays up to 15:45 IST."""
    cur = now or _now()
    if cur.weekday() >= 5:
        return False
    return (9, 0) <= (cur.hour, cur.minute) <= (15, 45)


def _alerts_snapshot(ticker: str, thresholds: Dict[str, Any], force: bool = False) -> Dict[str, Any]:
    ticker_u = (ticker or "NIFTY").strip().upper()
    with _LOCK:
        mkt = _MARKET_CACHE.get("data") or {}
        breadth = _BREADTH_CACHE.get("data") or {}
        chain_data = None
        for k, entry in _CHAIN_CACHE.items():
            if k.startswith(f"{ticker_u}|"):
                chain_data = entry.get("data")
                break

    # Exclude INDIA VIX from index movement alerts and disable DATA FEED staleness alerts.
    indices = [
        idx for idx in (mkt.get("indices") or [])
        if "VIX" not in str(idx.get("symbol") or idx.get("label") or "").upper()
    ]
    alert_window_open = _is_alert_window_open()
    live_alerts: List[Dict[str, Any]] = []
    for al in pa.evaluate_alerts(
        indices=indices,
        chain=chain_data,
        breadth=breadth if breadth.get("ok") else None,
        thresholds=thresholds,
        feed_age_seconds=None,
    ):
        al["is_live"] = True
        live_alerts.append(al)

    ctx = None
    try:
        ctx = _ctx()
    except Exception:
        ctx = None

    notifier = ctx.get("notifier") if ctx else None

    regime = (chain_data or {}).get("market_regime") or {}
    if regime.get("is_high_volatility") or regime.get("is_range_bound") or regime.get("is_expiry_day"):
        r_flags = []
        if regime.get("is_high_volatility"):
            r_flags.append("HIGH VOLATILITY")
        if regime.get("is_range_bound"):
            r_flags.append("RANGE-BOUND / CHOPPY")
        if regime.get("is_expiry_day"):
            r_flags.append("EXPIRY DAY")
        r_warnings = regime.get("warnings") or []
        r_msg = " | ".join(r_warnings) if r_warnings else " / ".join(r_flags)
        live_alerts.insert(0, {
            "time": pa.ist_now().strftime("%H:%M:%S"),
            "symbol": ticker_u,
            "category": "Market Regime",
            "metric": " · ".join(r_flags),
            "current": f"Range {regime.get('day_range_pct', 0)}% · Eff {int(round((regime.get('efficiency_ratio') or 0) * 100))}%",
            "tone": "negative",
            "message": r_msg,
            "status": "high",
            "is_live": True,
        })
        if notifier is not None and alert_window_open and (regime.get("is_high_volatility") or regime.get("is_range_bound")):
            tg_regime_msg = (
                f"🚨 *MARKET RISK ALARM ({ticker_u})*\n"
                f"Regime: {' | '.join(r_flags)}\n"
                + "\n".join(f"• {w}" for w in r_warnings)
                + f"\nDay Range: {regime.get('day_range_pct', 0)}% · Trend Efficiency: {int(round((regime.get('efficiency_ratio') or 0) * 100))}%"
            )
            try:
                notifier.enqueue(
                    "pro_alert",
                    tg_regime_msg,
                    dedup_key=f"regime:{ticker_u}:{bool(regime.get('is_high_volatility'))}:{bool(regime.get('is_range_bound'))}:{bool(regime.get('is_expiry_day'))}",
                    cooldown_sec=900.0,
                )
            except Exception:
                pass

    if notifier is not None and alert_window_open:
        for al in live_alerts:
            if al.get("category") == "Market Regime":
                continue
            sym = al.get("symbol") or ticker_u
            metric = al.get("metric") or al.get("category") or "Alert"
            msg = f"🔔 *TradeAI Alert ({sym})*\n{metric}: {al.get('message') or ''}"
            try:
                notifier.enqueue(
                    "pro_alert",
                    msg,
                    dedup_key=f"pro:{sym}:{metric}",
                    cooldown_sec=300.0,
                )
            except Exception:
                pass

    if ctx and ctx.get("get_guardian_for_account"):
        try:
            for cfg in account_manager.load_accounts(ctx["load_settings"]):
                aid = cfg.get("id", "primary")
                _, gd = ctx["get_guardian_for_account"](aid)
                if gd is None:
                    continue
                st = gd.get_state() or {}
                for ga in (st.get("alerts") or [])[:5]:
                    live_alerts.append({
                        "time": str(ga.get("time") or ga.get("ts") or "")[-8:],
                        "symbol": ga.get("symbol") or cfg.get("label") or aid,
                        "category": "Guardian",
                        "metric": str(ga.get("type") or "RISK").upper(),
                        "current": None,
                        "tone": "negative" if "SL" in str(ga.get("type") or "").upper() else "positive",
                        "message": ga.get("message") or ga.get("msg") or str(ga),
                        "status": "high" if "SL" in str(ga.get("type") or "").upper() else "observed",
                        "is_live": True,
                    })
        except Exception:
            pass

    macro_alerts = _fetch_livemint_volatility_news(force=force)
    combined = live_alerts + macro_alerts
    tg_status = {"enabled": False, "configured": False}
    if notifier is not None:
        try:
            tg_status = notifier.get_status()
        except Exception:
            pass

    return {
        "ok": True,
        "alerts": combined,
        "live_count": len(live_alerts),
        "thresholds": thresholds,
        "telegram": tg_status,
        "as_of": _iso_now(),
        "market_open": _is_market_open(),
        "source": "Live Thresholds + Guardian + LiveMint RSS",
    }


# ---------------------------------------------------------------------------
# Chart data + indicators
# ---------------------------------------------------------------------------

INTRADAY_INTERVALS = {"1minute", "3minute", "5minute", "15minute", "30minute", "60minute"}
ALLOWED_CHART_INTERVALS = INTRADAY_INTERVALS | {"day"}


def _previous_trading_day(ref: _dt.date) -> _dt.date:
    """Return the most recent weekday strictly before ``ref`` (holidays excluded)."""
    day = ref - _dt.timedelta(days=1)
    while day.weekday() >= 5:
        day -= _dt.timedelta(days=1)
    return day


def _intraday_bounds(now: _dt.datetime, days: int, force_previous: bool = False):
    """
    Choose an intraday window that contains candles.

    Before 09:15, after 15:30, at weekends, or when the live session has no
    candles yet, the dashboard shows the last *completed* session instead of an
    empty chart.  ``session_note`` tells the UI which session is on screen.
    """
    days = max(1, days)
    today = now.date()
    session_start = _dt.datetime.combine(today, _dt.time(9, 15))
    session_end = _dt.datetime.combine(today, _dt.time(15, 30))

    if force_previous:
        ref = _previous_trading_day(today + _dt.timedelta(days=1))
        if ref == today:
            ref = _previous_trading_day(today)
        start = _dt.datetime.combine(ref, _dt.time(9, 15)) - _dt.timedelta(days=days - 1)
        return start, _dt.datetime.combine(ref, _dt.time(15, 30)), "previous trading session", True

    if now.weekday() >= 5 or now < session_start:
        ref = _previous_trading_day(today + _dt.timedelta(days=1) if now.weekday() >= 5 else today)
        start = _dt.datetime.combine(ref, _dt.time(9, 15)) - _dt.timedelta(days=days - 1)
        return start, _dt.datetime.combine(ref, _dt.time(15, 30)), "previous trading session", True

    if now > session_end:
        start = session_start - _dt.timedelta(days=days - 1)
        return start, session_end, "last completed session", True

    start = session_start - _dt.timedelta(days=days - 1)
    return start, now.replace(tzinfo=None), "live session", False


def _chart_snapshot(ticker: str, interval: str, days: int, force: bool) -> Dict[str, Any]:
    interval = interval if interval in ALLOWED_CHART_INTERVALS else "5minute"
    days = max(1, min(30, int(days or 1)))
    key = f"{ticker}|{interval}|{days}"
    with _LOCK:
        cached = _CHART_CACHE.get(key)
        if cached and not force and time.time() - cached["ts"] < 8.0:
            return cached["data"]
    client, logged_in = _client_and_login()
    if not client or not logged_in:
        return {"ok": False, "error": "Kite session not connected", "candles": [],
                "source": "Kite Connect historical"}
    try:
        instr = futures_engine.get_spot_instrument(client, ticker)
        token = instr["instrument_token"]
        now = _now()
        session_note = "daily candles"
        historical = False
        if interval == "day":
            start = now - _dt.timedelta(days=max(120, days * 2))
            raw = client.get_daily_history(token, start.date(), now.date())
        else:
            start, end, session_note, historical = _intraday_bounds(now, days)
            raw = client.get_intraday_history(token, start, end, interval=interval)
            if not raw and not historical:
                # 09:15–09:20 can return an empty live window; show the last
                # completed session rather than a blank chart.
                start, end, session_note, historical = _intraday_bounds(now, days, force_previous=True)
                raw = client.get_intraday_history(token, start, end, interval=interval)
        candles = []
        for c in raw or []:
            t = c.get("date")
            if isinstance(t, _dt.datetime):
                ts = int(t.timestamp())
            elif isinstance(t, _dt.date):
                ts = int(_dt.datetime.combine(t, _dt.time(15, 30)).timestamp())
            else:
                continue
            candles.append({
                "time": ts,
                "open": _num(c.get("open")),
                "high": _num(c.get("high")),
                "low": _num(c.get("low")),
                "close": _num(c.get("close")),
                "volume": pa.as_float(c.get("volume")) or 0,
            })
        if not candles:
            return {"ok": False, "error": "No candles returned for the requested session",
                    "ticker": ticker.upper(), "interval": interval, "candles": [],
                    "source": f"Kite Connect historical ({interval})"}
        closes = [c["close"] for c in candles]
        data = {
            "ok": True,
            "ticker": ticker.upper(),
            "interval": interval,
            "candles": candles,
            "indicators": {
                "ema20": pa.ema_series(closes, 20),
                "ema50": pa.ema_series(closes, 50),
                "vwap": pa.vwap_series(candles),
                "bollinger": pa.bollinger_series(closes, 20, 2.0),
                "rsi14": pa.rsi_series(closes, 14),
                "macd": pa.macd_series(closes, 12, 26, 9),
            },
            "as_of": _iso_now(),
            "source": f"Kite Connect historical ({interval})",
            "session": session_note,
            "is_previous_session": bool(historical),
            "data_mode": "historical" if historical else "live",
        }
        with _LOCK:
            _CHART_CACHE[key] = {"ts": time.time(), "data": data}
        return data
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc), "ticker": ticker.upper(),
                "interval": interval, "candles": [], "source": "Kite Connect historical"}


# ---------------------------------------------------------------------------
# Advanced Trader Toolkit (SMC / OB / FVG / liquidity / MTF confluence)
# ---------------------------------------------------------------------------

def _toolkit_snapshot(ticker: str, interval: str, days: int, force: bool = False) -> Dict[str, Any]:
    """
    Build the Advanced Trader Toolkit card payload.

    Candles come from the same provider adapter used by ``/api/pro/chart``.
    The adapter is MCP-compatible (``get_ltp`` / ``get_ohlc`` /
    ``get_historical_data`` map directly); today it is backed by Kite Connect
    so no second authentication flow or duplicate feed is introduced.
    """
    interval = interval if interval in ALLOWED_CHART_INTERVALS else "5minute"
    days = max(1, min(30, int(days or 1)))
    key = f"{ticker}|{interval}|{days}"
    with _LOCK:
        cached = _TOOLKIT_CACHE.get(key)
        if cached and not force and time.time() - cached["ts"] < 20.0:
            return cached["data"]
    client, logged_in = _client_and_login()
    if not client or not logged_in:
        return {
            "ok": False,
            "error": "Kite session not connected",
            "ticker": ticker.upper(),
            "interval": interval,
            "source": "Kite Connect historical (MCP-compatible adapter)",
            "as_of": _iso_now(),
        }
    primary = _chart_snapshot(ticker, interval, days, force)
    if not primary.get("ok"):
        return {
            "ok": False,
            "error": primary.get("error") or "Chart data unavailable",
            "ticker": ticker.upper(),
            "interval": interval,
            "source": primary.get("source"),
            "as_of": _iso_now(),
        }
    snapshots: Dict[str, Dict[str, Any]] = {interval: primary}
    for tf, _label in tt.TIMEFRAMES:
        if tf == interval:
            continue
        try:
            snapshots[tf] = _chart_snapshot(ticker, tf, tt.MTF_DAYS.get(tf, days), False)
        except Exception as exc:  # noqa: BLE001 - one timeframe must not blank the card
            snapshots[tf] = {"ok": False, "error": str(exc), "interval": tf,
                             "source": "Kite Connect historical"}
    try:
        data = tt.build_toolkit(ticker, primary, snapshots)
    except Exception as exc:  # noqa: BLE001 - report, never fabricate
        data = {
            "ok": False,
            "error": f"Toolkit analysis failed: {exc}",
            "ticker": ticker.upper(),
            "interval": interval,
            "source": "Kite Connect historical (MCP-compatible adapter)",
            "as_of": _iso_now(),
        }
    if data.get("ok"):
        data["as_of"] = _iso_now()
        data["source"] = data.get("source") or "Kite Connect historical (MCP-compatible adapter)"
        data["data_mode"] = data.get("data_mode") or ("historical" if primary.get("is_previous_session") else "live")
    with _LOCK:
        _TOOLKIT_CACHE[key] = {"ts": time.time(), "data": data}
    return data


# ---------------------------------------------------------------------------
# Strategy analytics
# ---------------------------------------------------------------------------

def _strategy_snapshot(ticker: str, strategy: str = "long_straddle") -> Dict[str, Any]:
    chain = _chain_snapshot(ticker, None, 10, False)
    if not chain.get("ok"):
        return {"ok": False, "error": chain.get("error") or "Option chain unavailable"}
    payoff = pa.payoff_curve(
        strategy=strategy,
        spot=chain.get("spot_price"),
        atm=chain.get("atm_strike"),
        step=chain.get("strike_interval"),
        ce_premium=chain.get("ce_premium"),
        pe_premium=chain.get("pe_premium"),
        lot_size=chain.get("lot_size"),
        chain_rows=chain.get("rows") or [],
    )
    if not payoff.get("ok"):
        return {"ok": False, "error": payoff.get("error"), "ticker": ticker.upper()}
    payoff.update({
        "ok": True,
        "ticker": ticker.upper(),
        "chain": {
            "ticker": chain.get("ticker"),
            "spot": chain.get("spot_price"),
            "atm": chain.get("atm_strike"),
            "expiry": chain.get("nearest_expiry"),
            "lot_size": chain.get("lot_size"),
        },
        "as_of": _iso_now(),
        "source": "Kite Connect option premiums + local payoff model",
        "data_mode": "simulated/educational",
    })
    return payoff


def _strategy_cards(ticker: str) -> Dict[str, Any]:
    cards = []
    names = (
        ("bull_call_spread", "Bull Call Spread", "#10b981", "↗"),
        ("bear_put_spread", "Bear Put Spread", "#ef4444", "↘"),
        ("iron_condor", "Iron Condor", "#f59e0b", "▣"),
        ("long_straddle", "Long Straddle", "#8b5cf6", "⚡"),
    )
    for key, label, tone, icon in names:
        res = _strategy_snapshot(ticker, key)
        if not res.get("ok"):
            cards.append({"key": key, "label": label, "tone": tone, "icon": icon,
                          "available": False})
            continue
        cards.append({
            "key": key,
            "label": label,
            "tone": tone,
            "icon": icon,
            "available": True,
            "max_profit": res.get("max_profit"),
            "max_profit_label": res.get("max_profit_label"),
            "max_loss": res.get("max_loss"),
            "max_loss_label": res.get("max_loss_label"),
            "breakevens": res.get("breakevens"),
            "atm": res.get("atm"),
            "lot_size": res.get("lot_size"),
        })
    return {"ok": True, "strategies": cards, "as_of": _iso_now(),
            "source": "Local payoff model on live premiums", "data_mode": "simulated/educational"}


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@pro_bp.get("/api/pro/health")
def health():
    client, logged_in = _client_and_login()
    with _LOCK:
        chain_ts = max([c["ts"] for c in _CHAIN_CACHE.values()] or [0])
    age = round(time.time() - chain_ts, 1) if chain_ts else None
    status = "offline"
    if logged_in and client is not None:
        if age is None:
            status = "connected"
        elif age <= 30:
            status = "live"
        else:
            status = "delayed"
    return jsonify({
        "ok": True,
        "logged_in": logged_in,
        "connection": status,
        "market_open": _is_market_open(),
        "ist_time": _iso_now(),
        "server_time": _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "last_chain_age_seconds": age,
        "data_sources": {
            "market": "Kite Connect REST",
            "option_chain": "Kite Connect NFO/BFO",
            "breadth": "Kite Connect Nifty 50 quotes",
            "fii_dii": "authorised file import",
        },
    })


@pro_bp.get("/api/pro/market")
def market():
    return jsonify(_market_snapshot(force=bool(request.args.get("force"))))


@pro_bp.get("/api/pro/breadth")
def breadth():
    return jsonify(_breadth_snapshot(force=bool(request.args.get("force"))))


@pro_bp.get("/api/pro/chain")
def chain():
    ticker = (request.args.get("ticker") or _settings().get("ticker") or "NIFTY").strip().upper()
    expiry = (request.args.get("expiry") or "").strip() or None
    strikes = int(request.args.get("strikes_n") or 10)
    force = bool(request.args.get("force"))
    return jsonify(_chain_snapshot(ticker, expiry, strikes, force))


@pro_bp.get("/api/pro/trap")
def trap_indicator():
    ticker = (request.args.get("ticker") or _settings().get("ticker") or "NIFTY").strip().upper()
    force = bool(request.args.get("force"))
    chain = _chain_snapshot(ticker, None, 10, force)
    if not chain.get("ok"):
        return jsonify({"ok": False, "error": chain.get("error") or "Chain unavailable", "ticker": ticker})
    trap = (chain.get("pro") or {}).get("trap") or pa.compute_trap_indicator(chain)
    return jsonify({"ok": True, "ticker": ticker, **trap, "as_of": _iso_now()})


@pro_bp.get("/api/pro/trap/backtest")
def trap_backtest():
    ticker = (request.args.get("ticker") or _settings().get("ticker") or "NIFTY").strip().upper()
    interval = (request.args.get("interval") or "15minute").strip()
    days = max(3, min(60, int(request.args.get("days") or 15)))
    strict = str(request.args.get("strict") or "").strip().lower() in ("1", "true", "yes")
    chart = _chart_snapshot(ticker, interval=interval, days=days, force=False)
    if not chart.get("ok") or not chart.get("candles"):
        return jsonify({"ok": False, "error": chart.get("error") or "Historical candles unavailable", "ticker": ticker})
    step = 100.0 if ticker in ("BANKNIFTY", "SENSEX", "BANKEX") else 50.0
    bt = pa.backtest_trap_indicator(chart["candles"], ticker=ticker, step=step, strict=strict)
    return jsonify({**bt, "interval": interval, "days": days, "as_of": _iso_now()})


@pro_bp.get("/api/pro/accounts")
def accounts():
    return jsonify(_accounts_snapshot((request.args.get("account_id") or "all").strip()))


@pro_bp.get("/api/pro/fii_dii")
def fii_dii():
    return jsonify(_fii_dii_snapshot())


@pro_bp.get("/api/pro/alerts")
def alerts():
    ticker = (request.args.get("ticker") or "NIFTY").strip().upper()
    force = request.args.get("force") == "1"
    thresholds = {}
    for key in pa.DEFAULT_THRESHOLDS:
        if key in request.args:
            value = pa.as_float(request.args.get(key))
            if value is not None:
                thresholds[key] = value
    return jsonify(_alerts_snapshot(ticker, thresholds or _load_pro_settings()["thresholds"], force=force))


@pro_bp.post("/api/pro/toolkit/notify")
def toolkit_notify():
    data = request.get_json(force=True, silent=True) or {}
    ticker = str(data.get("ticker") or "NIFTY").strip().upper()
    interval = str(data.get("interval") or "5minute").strip()
    kind = str(data.get("kind") or "NEUTRAL").strip().upper()
    strike = str(data.get("strike") or "").strip()
    action = str(data.get("action") or "").strip()
    where = str(data.get("where") or "").strip()
    sl = str(data.get("sl") or "").strip()
    target = str(data.get("target") or "").strip()
    why = data.get("why") or []
    if isinstance(why, str):
        why = [why]

    if not _is_alert_window_open():
        return jsonify({"ok": True, "sent": False, "reason": "Alerts paused after 15:45 IST"})

    notifier = _ctx().get("notifier")
    if notifier is None:
        return jsonify({"ok": False, "error": "Notifier unavailable"}), 400
    cfg = notifier.get_config()
    if not cfg.get("enabled") or not cfg.get("api_key") or not cfg.get("phone"):
        return jsonify({"ok": False, "sent": False, "reason": "Telegram not configured/enabled"})

    icon = "🟢" if kind == "CALL" else ("🔴" if kind == "PUT" else "🟡")
    lines = [
        f"{icon} *Toolkit Signal: {ticker} ({interval}) — {kind}*",
        f"*Action:* {action}" if action else "",
        f"*Where:* {where}" if where else "",
        f"*SL:* {sl}" if sl else "",
        f"*Target:* {target}" if target else "",
    ]
    for w in why[:4]:
        lines.append(f"• {w}")
    msg = "\n".join(x for x in lines if x)
    dedup_key = f"ttk:{ticker}:{interval}:{kind}:{strike}"
    queued = notifier.enqueue("pro_alert", msg, dedup_key=dedup_key, cooldown_sec=120.0)
    return jsonify({"ok": True, "sent": bool(queued)})


@pro_bp.post("/api/pro/pnl/post")
def post_pnl_telegram():
    if not _is_alert_window_open():
        return jsonify({"ok": True, "sent": False, "reason": "Alerts paused after 15:45 IST"})

    notifier = _ctx().get("notifier")
    if notifier is None:
        return jsonify({"ok": False, "error": "Notifier unavailable"}), 400
    cfg = notifier.get_config()
    if not cfg.get("enabled") or not cfg.get("api_key") or not cfg.get("phone"):
        return jsonify({"ok": False, "error": "Telegram bot not configured or enabled"}), 400

    snap = _accounts_snapshot("all")
    sel = snap.get("selected") or {}
    day_pnl = sel.get("day_pnl")
    mtm = sel.get("current_mtm")
    open_cnt = sel.get("open_positions", 0)
    lines = [
        f"💰 *TradeAi Pro P&L Update* ({_now().strftime('%H:%M:%S IST')})",
        f"*Day P&L:* {('+' if (day_pnl or 0) >= 0 else '')}₹{day_pnl:,.2f}" if day_pnl is not None else "*Day P&L:* N/A",
        f"*Open MTM:* {('+' if (mtm or 0) >= 0 else '')}₹{mtm:,.2f}" if mtm is not None else "*Open MTM:* N/A",
        f"*Open Positions:* {open_cnt}",
    ]
    for acc in snap.get("accounts") or []:
        apnl = acc.get("day_pnl")
        amtm = acc.get("current_mtm")
        if apnl is not None or amtm is not None:
            p_str = f"{('+' if (apnl or 0) >= 0 else '')}₹{apnl:,.0f}" if apnl is not None else "N/A"
            m_str = f"{('+' if (amtm or 0) >= 0 else '')}₹{amtm:,.0f}" if amtm is not None else "N/A"
            lines.append(f"• *{acc.get('label', acc.get('id'))}:* Day {p_str} | MTM {m_str}")
    res = notifier.send_sync("\n".join(lines), cfg=cfg)
    return jsonify(res), (200 if res.get("ok") else 400)


@pro_bp.get("/api/pro/chart")
def chart():
    ticker = (request.args.get("ticker") or _settings().get("ticker") or "NIFTY").strip().upper()
    interval = (request.args.get("interval") or "5minute").strip()
    days = int(request.args.get("days") or 1)
    return jsonify(_chart_snapshot(ticker, interval, days, bool(request.args.get("force"))))


@pro_bp.get("/api/pro/toolkit")
def toolkit():
    ticker = (request.args.get("ticker") or _settings().get("ticker") or "NIFTY").strip().upper()
    interval = (request.args.get("interval") or "5minute").strip()
    days = int(request.args.get("days") or 5)
    return jsonify(_toolkit_snapshot(ticker, interval, days, bool(request.args.get("force"))))


@pro_bp.get("/api/pro/strategy")
def strategy():
    ticker = (request.args.get("ticker") or "NIFTY").strip().upper()
    return jsonify(_strategy_snapshot(ticker, (request.args.get("strategy") or "long_straddle").strip()))


@pro_bp.get("/api/pro/strategies")
def strategies():
    ticker = (request.args.get("ticker") or "NIFTY").strip().upper()
    return jsonify(_strategy_cards(ticker))


@pro_bp.get("/api/pro/history")
def history():
    ticker = (request.args.get("ticker") or "NIFTY").strip().upper()
    return jsonify({"ok": True, "ticker": ticker,
                    "history": _history_series(ticker, int(request.args.get("limit") or 80)),
                    "source": "TradeAi Pro recorded snapshots"})


@pro_bp.get("/api/pro/settings")
def get_pro_settings():
    return jsonify({"ok": True, "settings": _load_pro_settings()})


@pro_bp.post("/api/pro/settings")
def save_pro_settings():
    incoming = request.get_json(force=True, silent=True) or {}
    return jsonify({"ok": True, "settings": _save_pro_settings(incoming)})
