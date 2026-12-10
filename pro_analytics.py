"""
Tradeal Pro — pure analytics calculation engine.

Every function in this module is side-effect free and independently testable.
Rules used throughout:
  * Missing inputs produce ``None`` (rendered as N/A), never invented numbers.
  * Units are explicit in the docstring / returned dict.
  * Rounding is applied only at the presentation boundary.
  * Derived values carry a ``basis``/``method`` field where ambiguity exists.

No exchange connectivity lives here.  Raw data is fetched by the provider
adapters in :mod:`pro_dashboard` and normalised before it reaches these
functions.
"""

from __future__ import annotations

import datetime as _dt
import math
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple


# ---------------------------------------------------------------------------
# Primitive helpers
# ---------------------------------------------------------------------------

def as_float(value: Any) -> Optional[float]:
    """Best-effort finite float conversion.  Returns None for blanks/bad data."""
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def as_int(value: Any) -> Optional[int]:
    f = as_float(value)
    return int(f) if f is not None else None


def pct_change(current: Any, previous: Any) -> Optional[float]:
    """Percentage change in percent units (5.0 == 5%)."""
    cur = as_float(current)
    prev = as_float(previous)
    if cur is None or prev is None or prev == 0:
        return None
    return round(((cur - prev) / abs(prev)) * 100.0, 4)


def safe_round(value: Any, digits: int = 2) -> Optional[float]:
    num = as_float(value)
    return round(num, digits) if num is not None else None


def ist_now() -> _dt.datetime:
    """Return naive IST time (project runs on IST servers / local Windows)."""
    return _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None) + _dt.timedelta(hours=5, minutes=30)


# ---------------------------------------------------------------------------
# Option chain metrics
# ---------------------------------------------------------------------------

def calculate_pcr(total_put_oi: Any, total_call_oi: Any) -> Optional[float]:
    """Put/Call ratio by Open Interest.  PCR = Σ Put OI / Σ Call OI."""
    put_oi = as_float(total_put_oi)
    call_oi = as_float(total_call_oi)
    if put_oi is None or call_oi is None or call_oi <= 0:
        return None
    return round(put_oi / call_oi, 4)


def calculate_max_pain(rows: Sequence[Dict[str, Any]]) -> Optional[float]:
    """
    Max Pain strike.

    For every candidate expiry price *K*, total option-writer payout is::

        pain(K) = Σ_strikes max(0, K - strike) * call_oi(strike)
                + Σ_strikes max(0, strike - K) * put_oi(strike)

    The strike with the lowest payout is Max Pain.  Rows must contain
    ``strike`` and ``ce.oi`` / ``pe.oi``.
    """
    clean: List[Tuple[float, float, float]] = []
    for row in rows or []:
        strike = as_float(row.get("strike"))
        if strike is None:
            continue
        ce = as_float((row.get("ce") or {}).get("oi")) or 0.0
        pe = as_float((row.get("pe") or {}).get("oi")) or 0.0
        clean.append((strike, ce, pe))
    if not clean:
        return None

    best_strike = None
    best_pain = None
    for candidate, _, _ in clean:
        pain = 0.0
        for strike, ce_oi, pe_oi in clean:
            if candidate > strike:
                pain += (candidate - strike) * ce_oi
            elif candidate < strike:
                pain += (strike - candidate) * pe_oi
        if best_pain is None or pain < best_pain:
            best_pain = pain
            best_strike = candidate
    return best_strike


def calculate_atm(strikes: Iterable[Any], spot: Any) -> Optional[float]:
    """Nearest listed strike to spot (absolute distance)."""
    spot_f = as_float(spot)
    values = sorted({as_float(s) for s in strikes or [] if as_float(s) is not None})
    if spot_f is None or not values:
        return None
    return min(values, key=lambda s: abs(s - spot_f))


def calculate_straddle(ce_premium: Any, pe_premium: Any) -> Optional[float]:
    """ATM straddle premium = CE LTP + PE LTP (same strike/expiry)."""
    ce = as_float(ce_premium)
    pe = as_float(pe_premium)
    if ce is None or pe is None:
        return None
    return round(ce + pe, 2)


def calculate_expected_move(straddle_premium: Any, spot: Any) -> Optional[Dict[str, Any]]:
    """
    One-standard-deviation expiry move implied by a long ATM straddle.

    Expected move (points) = straddle premium
    Expected move (%)      = premium / spot * 100
    Break-even levels      = spot ± premium

    This is a model estimate, not a forecast or a guarantee.
    """
    premium = as_float(straddle_premium)
    spot_f = as_float(spot)
    if premium is None or spot_f is None or spot_f <= 0 or premium < 0:
        return None
    pct = round((premium / spot_f) * 100.0, 2)
    return {
        "points": round(premium, 2),
        "pct": pct,
        "upper": round(spot_f + premium, 2),
        "lower": round(spot_f - premium, 2),
        "basis": "ATM straddle premium (1σ approximation)",
    }


def _row_at_strike(rows: Sequence[Dict[str, Any]], strike: Any) -> Optional[Dict[str, Any]]:
    target = as_float(strike)
    if target is None:
        return None
    for row in rows or []:
        if as_float(row.get("strike")) == target:
            return row
    return None


def greeks_snapshot(rows: Sequence[Dict[str, Any]], atm: Any = None) -> Dict[str, Any]:
    """
    Average CE/PE Greeks at the ATM strike.

    Returns ``None`` for any Greek that is not supplied by the data source.
    Greeks are per option contract as delivered by the calculation engine.
    """
    row = _row_at_strike(rows, atm) if atm is not None else None
    if row is None:
        row = next((r for r in rows or [] if r.get("is_atm")), None)
    if row is None:
        return {
            "atm_strike": as_float(atm),
            "delta": None, "gamma": None, "theta": None, "vega": None, "rho": None,
            "ce": {}, "pe": {}, "basis": "ATM CE/PE average",
        }

    ce = row.get("ce") or {}
    pe = row.get("pe") or {}

    def avg(key: str) -> Optional[float]:
        vals = [as_float(ce.get(key)), as_float(pe.get(key))]
        vals = [v for v in vals if v is not None]
        return round(sum(vals) / len(vals), 5) if vals else None

    return {
        "atm_strike": as_float(row.get("strike")),
        "delta": avg("delta"),
        "gamma": avg("gamma"),
        "theta": avg("theta"),
        "vega": avg("vega"),
        "rho": avg("rho"),
        "ce": {k: as_float(ce.get(k)) for k in ("delta", "gamma", "theta", "vega", "rho", "iv")},
        "pe": {k: as_float(pe.get(k)) for k in ("delta", "gamma", "theta", "vega", "rho", "iv")},
        "basis": "Average of ATM CE and PE Greeks",
    }


def atm_iv_snapshot(rows: Sequence[Dict[str, Any]], atm: Any = None) -> Dict[str, Any]:
    """ATM CE, PE and mean implied volatility, in percent."""
    row = _row_at_strike(rows, atm) if atm is not None else None
    if row is None:
        row = next((r for r in rows or [] if r.get("is_atm")), None)
    if row is None:
        return {"atm_strike": as_float(atm), "ce_iv": None, "pe_iv": None, "atm_iv": None}
    ce_iv = as_float((row.get("ce") or {}).get("iv"))
    pe_iv = as_float((row.get("pe") or {}).get("iv"))
    vals = [v for v in (ce_iv, pe_iv) if v is not None]
    return {
        "atm_strike": as_float(row.get("strike")),
        "ce_iv": ce_iv,
        "pe_iv": pe_iv,
        "atm_iv": round(sum(vals) / len(vals), 2) if vals else None,
    }


def iv_smile(rows: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Strike-wise mean CE/PE IV (volatility smile)."""
    out: List[Dict[str, Any]] = []
    for row in rows or []:
        strike = as_float(row.get("strike"))
        ce_iv = as_float((row.get("ce") or {}).get("iv"))
        pe_iv = as_float((row.get("pe") or {}).get("iv"))
        vals = [v for v in (ce_iv, pe_iv) if v is not None]
        out.append({
            "strike": strike,
            "ce_iv": ce_iv,
            "pe_iv": pe_iv,
            "iv": round(sum(vals) / len(vals), 2) if vals else None,
            "is_atm": bool(row.get("is_atm")),
        })
    return out


def skew_snapshot(rows: Sequence[Dict[str, Any]], atm: Any = None) -> Optional[Dict[str, Any]]:
    """
    Volatility skew = OTM put IV - OTM call IV, 2 strikes either side of ATM.
    Positive skew means downside protection is relatively more expensive.
    """
    atm_f = as_float(atm)
    if atm_f is None:
        row = next((r for r in rows or [] if r.get("is_atm")), None)
        atm_f = as_float((row or {}).get("strike"))
    if atm_f is None or not rows:
        return None
    strikes = sorted({as_float(r.get("strike")) for r in rows if as_float(r.get("strike")) is not None})
    if len(strikes) < 5:
        return None
    idx = strikes.index(min(strikes, key=lambda s: abs(s - atm_f)))
    put_idx = max(0, idx - 2)
    call_idx = min(len(strikes) - 1, idx + 2)
    put_row = _row_at_strike(rows, strikes[put_idx]) or {}
    call_row = _row_at_strike(rows, strikes[call_idx]) or {}
    put_iv = as_float((put_row.get("pe") or {}).get("iv"))
    call_iv = as_float((call_row.get("ce") or {}).get("iv"))
    if put_iv is None or call_iv is None:
        return None
    return {
        "put_strike": strikes[put_idx],
        "call_strike": strikes[call_idx],
        "put_iv": put_iv,
        "call_iv": call_iv,
        "skew_points": round(put_iv - call_iv, 2),
        "basis": "OTM Put IV (2 strikes below ATM) - OTM Call IV (2 strikes above ATM)",
    }


def oi_summary(rows: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Totals, walls, net OI and build-up classification from chain rows."""
    total_ce = 0.0
    total_pe = 0.0
    chg_ce = 0.0
    chg_pe = 0.0
    chg_ce_known = False
    chg_pe_known = False
    max_ce = None
    max_pe = None
    max_chg_ce = None
    max_chg_pe = None

    for row in rows or []:
        strike = as_float(row.get("strike"))
        ce = row.get("ce") or {}
        pe = row.get("pe") or {}
        ce_oi = as_float(ce.get("oi")) or 0.0
        pe_oi = as_float(pe.get("oi")) or 0.0
        total_ce += ce_oi
        total_pe += pe_oi
        if max_ce is None or ce_oi > max_ce[1]:
            max_ce = (strike, ce_oi)
        if max_pe is None or pe_oi > max_pe[1]:
            max_pe = (strike, pe_oi)

        ce_chg = as_float(ce.get("change_oi"))
        pe_chg = as_float(pe.get("change_oi"))
        if ce_chg is not None:
            chg_ce += ce_chg
            chg_ce_known = True
            if max_chg_ce is None or ce_chg > max_chg_ce[1]:
                max_chg_ce = (strike, ce_chg)
        if pe_chg is not None:
            chg_pe += pe_chg
            chg_pe_known = True
            if max_chg_pe is None or pe_chg > max_chg_pe[1]:
                max_chg_pe = (strike, pe_chg)

    return {
        "total_call_oi": round(total_ce, 0),
        "total_put_oi": round(total_pe, 0),
        "change_call_oi": round(chg_ce, 0) if chg_ce_known else None,
        "change_put_oi": round(chg_pe, 0) if chg_pe_known else None,
        "highest_call_oi": {"strike": max_ce[0], "oi": round(max_ce[1], 0)} if max_ce else None,
        "highest_put_oi": {"strike": max_pe[0], "oi": round(max_pe[1], 0)} if max_pe else None,
        "highest_change_call_oi": {"strike": max_chg_ce[0], "change_oi": round(max_chg_ce[1], 0)} if max_chg_ce else None,
        "highest_change_put_oi": {"strike": max_chg_pe[0], "change_oi": round(max_chg_pe[1], 0)} if max_chg_pe else None,
        "pcr": calculate_pcr(total_pe, total_ce),
        "change_oi_basis": "previous server snapshot" if (chg_ce_known or chg_pe_known) else "unavailable",
    }


def buildup_label(price_change_pct: Any, oi_change_pct: Any) -> Optional[str]:
    """
    Standard price/OI build-up quadrant.

    Price ↑ OI ↑ = Long Buildup      Price ↓ OI ↑ = Short Buildup
    Price ↑ OI ↓ = Short Covering    Price ↓ OI ↓ = Long Unwinding
    """
    price = as_float(price_change_pct)
    oi = as_float(oi_change_pct)
    if price is None or oi is None:
        return None
    if price >= 0 and oi >= 0:
        return "Long Buildup"
    if price < 0 <= oi:
        return "Short Buildup"
    if price >= 0 > oi:
        return "Short Covering"
    return "Long Unwinding"


# ---------------------------------------------------------------------------
# Market breadth (Nifty 50 constituents)
# ---------------------------------------------------------------------------

NIFTY50_SYMBOLS: Tuple[str, ...] = (
    "RELIANCE", "HDFCBANK", "ICICIBANK", "INFY", "TCS", "ITC", "LT", "SBIN",
    "BHARTIARTL", "KOTAKBANK", "HINDUNILVR", "AXISBANK", "BAJFINANCE", "MARUTI",
    "SUNPHARMA", "M&M", "ULTRACEMCO", "NTPC", "TITAN", "POWERGRID", "ASIANPAINT",
    "NESTLEIND", "TATAMOTORS", "WIPRO", "ADANIENT", "ADANIPORTS", "ONGC",
    "JSWSTEEL", "COALINDIA", "GRASIM", "HCLTECH", "TECHM", "CIPLA", "DRREDDY",
    "DIVISLAB", "EICHERMOT", "HEROMOTOCO", "BAJAJFINSV", "BPCL", "BRITANNIA",
    "TATASTEEL", "INDUSINDBK", "HINDALCO", "APOLLOHOSP", "SBILIFE", "HDFCLIFE",
    "LTIM", "SHRIRAMFIN", "TRENT", "BEL",
)


def calculate_breadth(quotes: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    """
    Market breadth from a mapping of ``SYMBOL -> quote``.

    Each quote needs ``last_price`` and either ``ohlc.close`` or ``net_change``.
    Result includes advances / declines / unchanged and a change histogram.
    """
    advances = 0
    declines = 0
    unchanged = 0
    buckets = [
        {"label": "≤ -3%", "count": 0, "tone": "down"},
        {"label": "-3 to -1%", "count": 0, "tone": "down"},
        {"label": "-1 to 0%", "count": 0, "tone": "down"},
        {"label": "0 to +1%", "count": 0, "tone": "up"},
        {"label": "+1 to +3%", "count": 0, "tone": "up"},
        {"label": "≥ +3%", "count": 0, "tone": "up"},
    ]
    movers: List[Dict[str, Any]] = []

    for symbol, q in (quotes or {}).items():
        ltp = as_float(q.get("last_price"))
        prev = as_float((q.get("ohlc") or {}).get("close"))
        if prev is None or prev == 0:
            net = as_float(q.get("net_change"))
            prev = (ltp - net) if (ltp is not None and net is not None) else None
        if ltp is None or prev is None or prev == 0:
            continue
        change_pct = ((ltp - prev) / prev) * 100.0
        if change_pct > 0.005:
            advances += 1
            idx = 3 if change_pct < 1 else (4 if change_pct < 3 else 5)
        elif change_pct < -0.005:
            declines += 1
            idx = 2 if change_pct > -1 else (1 if change_pct > -3 else 0)
        else:
            unchanged += 1
            idx = 2 if change_pct < 0 else 3
        buckets[idx]["count"] += 1
        movers.append({
            "symbol": symbol,
            "ltp": round(ltp, 2),
            "change_pct": round(change_pct, 2),
        })

    total = advances + declines + unchanged
    ratio: Optional[float] = None
    if total:
        ratio = round((advances / total) * 100.0, 1)
    return {
        "advances": advances,
        "declines": declines,
        "unchanged": unchanged,
        "total": total,
        "advance_ratio": ratio,
        "histogram": buckets,
        "top_gainers": sorted(movers, key=lambda m: m["change_pct"], reverse=True)[:5],
        "top_losers": sorted(movers, key=lambda m: m["change_pct"])[:5],
        "basis": "Nifty 50 constituent quotes (NSE)",
    }


# ---------------------------------------------------------------------------
# IV rank / percentile
# ---------------------------------------------------------------------------

def iv_rank(current_iv: Any, history: Sequence[Any]) -> Dict[str, Any]:
    """
    IV Rank = (current - min) / (max - min) * 100
    IV Percentile = share of historical observations at or below current * 100

    Requires at least 5 real observations; otherwise both are None.
    """
    cur = as_float(current_iv)
    vals = sorted(v for v in (as_float(x) for x in history or []) if v is not None)
    if cur is None or len(vals) < 5:
        return {
            "iv_rank": None,
            "iv_percentile": None,
            "samples": len(vals),
            "basis": "insufficient history" if cur is not None else "no ATM IV",
        }
    lo, hi = vals[0], vals[-1]
    rank = ((cur - lo) / (hi - lo)) * 100.0 if hi > lo else 50.0
    below = sum(1 for v in vals if v <= cur)
    percentile = (below / len(vals)) * 100.0
    return {
        "iv_rank": round(rank, 1),
        "iv_percentile": round(percentile, 1),
        "samples": len(vals),
        "window_low": round(lo, 2),
        "window_high": round(hi, 2),
        "basis": "observed IV samples",
    }


# ---------------------------------------------------------------------------
# Simulated portfolio / MTM
# ---------------------------------------------------------------------------

def calculate_mtm(quantity: Any, average_price: Any, last_price: Any) -> Optional[float]:
    """Mark-to-market P&L = (LTP - average price) * signed quantity."""
    qty = as_float(quantity)
    avg = as_float(average_price)
    ltp = as_float(last_price)
    if qty is None or avg is None or ltp is None:
        return None
    return round((ltp - avg) * qty, 2)


def portfolio_metrics(positions: Sequence[Dict[str, Any]], cash: Any = None) -> Dict[str, Any]:
    """
    Aggregates simulated positions.  Positions need ``quantity``,
    ``average_price`` and ``last_price``.  ``value`` is optional and defaults
    to ``quantity * last_price``.
    """
    invested = 0.0
    market_value = 0.0
    unrealised = 0.0
    known = 0
    for pos in positions or []:
        qty = as_float(pos.get("quantity"))
        avg = as_float(pos.get("average_price"))
        ltp = as_float(pos.get("last_price"))
        if qty is None or avg is None or ltp is None:
            continue
        known += 1
        invested += abs(qty) * avg
        market_value += qty * ltp
        unrealised += (ltp - avg) * qty
    cash_f = as_float(cash) or 0.0
    total_value = market_value + cash_f
    return {
        "positions": known,
        "invested": round(invested, 2),
        "market_value": round(market_value, 2),
        "cash": round(cash_f, 2),
        "total_value": round(total_value, 2),
        "unrealised_pnl": round(unrealised, 2),
        "unrealised_pct": round((unrealised / invested) * 100.0, 2) if invested else None,
        "cash_pct": round((cash_f / total_value) * 100.0, 2) if total_value else None,
    }


# ---------------------------------------------------------------------------
# Strategy payoff (educational)
# ---------------------------------------------------------------------------

def payoff_curve(
    strategy: str,
    spot: Any,
    atm: Any,
    step: Any,
    ce_premium: Any,
    pe_premium: Any,
    lot_size: Any = 1,
    points: int = 21,
    chain_rows: Sequence[Dict[str, Any]] | None = None,
) -> Dict[str, Any]:
    """
    Expiry payoff for educational strategies, per 1 lot.

    Supported: long_straddle, short_strangle, bull_call_spread,
    bear_put_spread, iron_condor.

    Wing premiums are taken from ``chain_rows`` when supplied; the model never
    estimates a premium from another strike.  If a required premium is missing
    the function returns ``ok: False`` instead of inventing one.

    Output values are illustrative and must not be treated as trade
    recommendations.  ``max_profit`` is ``None`` when the payoff is unbounded
    (long straddle); the companion ``*_label`` fields say "Unlimited".
    """
    spot_f = as_float(spot)
    atm_f = as_float(atm)
    step_f = as_float(step)
    ce = as_float(ce_premium)
    pe = as_float(pe_premium)
    lot = as_int(lot_size) or 1
    if spot_f is None or atm_f is None or step_f is None or step_f <= 0:
        return {"ok": False, "error": "strike/spot inputs unavailable"}
    if ce is None or pe is None:
        return {"ok": False, "error": "ATM premiums unavailable"}

    strategy = (strategy or "long_straddle").lower()

    def premium_at(strike: float, side: str) -> Optional[float]:
        target = as_float(strike)
        if target is None:
            return None
        for row in chain_rows or []:
            if as_float(row.get("strike")) != target:
                continue
            leg = row.get("ce" if side == "CE" else "pe") or {}
            return as_float(leg.get("ltp"))
        return None

    # Strike legs and real premiums for each strategy.
    if strategy == "long_straddle":
        legs = {"atm": atm_f, "ce": ce, "pe": pe}
    elif strategy == "short_strangle":
        kc = atm_f + 2 * step_f
        kp = atm_f - 2 * step_f
        ce_sell = premium_at(kc, "CE")
        pe_sell = premium_at(kp, "PE")
        if ce_sell is None or pe_sell is None:
            return {"ok": False, "error": "Wing premiums unavailable for short strangle"}
        legs = {"kc": kc, "kp": kp, "ce_sell": ce_sell, "pe_sell": pe_sell}
    elif strategy == "bull_call_spread":
        ks = atm_f + 2 * step_f
        ce_sell = premium_at(ks, "CE")
        if ce_sell is None:
            return {"ok": False, "error": "Upper-strike call premium unavailable"}
        legs = {"ks": ks, "ce_buy": ce, "ce_sell": ce_sell, "debit": ce - ce_sell}
    elif strategy == "bear_put_spread":
        ks = atm_f - 2 * step_f
        pe_sell = premium_at(ks, "PE")
        if pe_sell is None:
            return {"ok": False, "error": "Lower-strike put premium unavailable"}
        legs = {"ks": ks, "pe_buy": pe, "pe_sell": pe_sell, "debit": pe - pe_sell}
    elif strategy == "iron_condor":
        kp1, kp2 = atm_f - 4 * step_f, atm_f - 2 * step_f
        kc1, kc2 = atm_f + 2 * step_f, atm_f + 4 * step_f
        pe_sell = premium_at(kp2, "PE")
        pe_buy = premium_at(kp1, "PE")
        ce_sell = premium_at(kc1, "CE")
        ce_buy = premium_at(kc2, "CE")
        if None in (pe_sell, pe_buy, ce_sell, ce_buy):
            return {"ok": False, "error": "Condor wing premiums unavailable"}
        legs = {"kp1": kp1, "kp2": kp2, "kc1": kc1, "kc2": kc2,
                "pe_sell": pe_sell, "pe_buy": pe_buy, "ce_sell": ce_sell, "ce_buy": ce_buy,
                "credit": (pe_sell - pe_buy) + (ce_sell - ce_buy)}
    else:
        return {"ok": False, "error": f"Unsupported strategy: {strategy}"}

    n = max(7, min(61, int(points or 21)))
    half = n // 2
    xs = [round(atm_f + i * step_f, 2) for i in range(-half, half + 1)]

    def per_unit(x: float) -> float:
        if strategy == "long_straddle":
            return max(x - atm_f, 0.0) + max(atm_f - x, 0.0) - (ce + pe)
        if strategy == "short_strangle":
            return legs["ce_sell"] + legs["pe_sell"] - max(x - legs["kc"], 0.0) - max(legs["kp"] - x, 0.0)
        if strategy == "bull_call_spread":
            return max(x - atm_f, 0.0) - max(x - legs["ks"], 0.0) - legs["debit"]
        if strategy == "bear_put_spread":
            return max(atm_f - x, 0.0) - max(legs["ks"] - x, 0.0) - legs["debit"]
        return (
            legs["credit"]
            - (max(legs["kp2"] - x, 0.0) - max(legs["kp1"] - x, 0.0))
            - (max(x - legs["kc1"], 0.0) - max(x - legs["kc2"], 0.0))
        )

    curve = [{"price": x, "pnl": round(per_unit(x) * lot, 2)} for x in xs]

    # Analytic extrema (the sampled curve may not reach the theoretical edge).
    max_profit: Optional[float] = None
    max_loss: Optional[float] = None
    max_profit_label = "Unlimited"
    max_loss_label = "Unlimited"
    if strategy == "long_straddle":
        max_loss = round(-(ce + pe) * lot, 2)
        max_loss_label = f"{max_loss:,.0f}"
    elif strategy == "short_strangle":
        max_profit = round((legs["ce_sell"] + legs["pe_sell"]) * lot, 2)
        max_profit_label = f"{max_profit:,.0f}"
    elif strategy == "bull_call_spread":
        max_profit = round((2 * step_f - legs["debit"]) * lot, 2)
        max_loss = round(-legs["debit"] * lot, 2)
        max_profit_label, max_loss_label = f"{max_profit:,.0f}", f"{max_loss:,.0f}"
    elif strategy == "bear_put_spread":
        max_profit = round((2 * step_f - legs["debit"]) * lot, 2)
        max_loss = round(-legs["debit"] * lot, 2)
        max_profit_label, max_loss_label = f"{max_profit:,.0f}", f"{max_loss:,.0f}"
    else:
        max_profit = round(legs["credit"] * lot, 2)
        max_loss = round(-(2 * step_f - legs["credit"]) * lot, 2)
        max_profit_label, max_loss_label = f"{max_profit:,.0f}", f"{max_loss:,.0f}"

    # Analytic breakevens (fall back to zero-crossing search if needed).
    breakevens: List[float] = []
    if strategy == "long_straddle":
        breakevens = [round(atm_f - (ce + pe), 2), round(atm_f + (ce + pe), 2)]
    elif strategy == "short_strangle":
        breakevens = [round(legs["kp"] - (legs["ce_sell"] + legs["pe_sell"]), 2),
                      round(legs["kc"] + (legs["ce_sell"] + legs["pe_sell"]), 2)]
    elif strategy == "bull_call_spread":
        breakevens = [round(atm_f + legs["debit"], 2)]
    elif strategy == "bear_put_spread":
        breakevens = [round(atm_f - legs["debit"], 2)]
    else:
        breakevens = [round(legs["kp2"] - legs["credit"], 2), round(legs["kc1"] + legs["credit"], 2)]
    if not breakevens:
        for i in range(1, len(curve)):
            a, b = curve[i - 1], curve[i]
            if (a["pnl"] < 0 < b["pnl"]) or (a["pnl"] > 0 > b["pnl"]):
                span = b["pnl"] - a["pnl"]
                if span:
                    breakevens.append(round(a["price"] + (0 - a["pnl"]) * (b["price"] - a["price"]) / span, 2))

    return {
        "ok": True,
        "strategy": strategy,
        "curve": curve,
        "max_profit": max_profit,
        "max_loss": max_loss,
        "max_profit_label": max_profit_label,
        "max_loss_label": max_loss_label,
        "breakevens": sorted(set(breakevens)),
        "lot_size": lot,
        "atm": atm_f,
        "spot": spot_f,
        "legs": {k: (round(v, 2) if isinstance(v, float) else v) for k, v in legs.items()},
        "basis": "Illustrative expiry payoff from live chain premiums, per 1 lot; no live order is placed",
    }


# ---------------------------------------------------------------------------
# Alerts
# ---------------------------------------------------------------------------

DEFAULT_THRESHOLDS: Dict[str, float] = {
    "index_move_pct": 1.0,
    "pcr_high": 1.20,
    "pcr_low": 0.80,
    "iv_percentile_high": 80.0,
    "iv_percentile_low": 20.0,
    "breadth_high": 70.0,
    "breadth_low": 30.0,
    "stale_seconds": 60.0,
}


# ---------------------------------------------------------------------------
# Chart indicators (all return None until enough candles exist)
# ---------------------------------------------------------------------------

def ema_series(values: Sequence[Any], period: int) -> List[Optional[float]]:
    """Exponential moving average.  None is emitted until the first full window."""
    period = max(1, int(period))
    out: List[Optional[float]] = []
    seed: List[float] = []
    prev: Optional[float] = None
    k = 2.0 / (period + 1.0)
    for raw in values or []:
        val = as_float(raw)
        if val is None:
            out.append(prev)
            continue
        if prev is None:
            seed.append(val)
            if len(seed) < period:
                out.append(None)
                continue
            prev = sum(seed) / len(seed)
            out.append(round(prev, 4))
            continue
        prev = val * k + prev * (1.0 - k)
        out.append(round(prev, 4))
    return out


def vwap_series(candles: Sequence[Dict[str, Any]]) -> List[Optional[float]]:
    """Cumulative session VWAP from typical price * volume."""
    cum_pv = 0.0
    cum_vol = 0.0
    out: List[Optional[float]] = []
    for c in candles or []:
        high, low, close = as_float(c.get("high")), as_float(c.get("low")), as_float(c.get("close"))
        vol = as_float(c.get("volume")) or 0.0
        if high is None or low is None or close is None:
            out.append(None)
            continue
        typical = (high + low + close) / 3.0
        cum_pv += typical * vol
        cum_vol += vol
        out.append(round(cum_pv / cum_vol, 4) if cum_vol > 0 else None)
    return out


def bollinger_series(
    values: Sequence[Any], period: int = 20, mult: float = 2.0
) -> Dict[str, List[Optional[float]]]:
    """Bollinger Bands (population standard deviation)."""
    period = max(2, int(period))
    mids: List[Optional[float]] = []
    upper: List[Optional[float]] = []
    lower: List[Optional[float]] = []
    vals = [as_float(v) for v in values or []]
    for i in range(len(vals)):
        window = [v for v in vals[max(0, i - period + 1): i + 1] if v is not None]
        if len(window) < period:
            mids.append(None)
            upper.append(None)
            lower.append(None)
            continue
        mean = sum(window) / period
        var = sum((v - mean) ** 2 for v in window) / period
        sd = math.sqrt(var)
        mids.append(round(mean, 4))
        upper.append(round(mean + mult * sd, 4))
        lower.append(round(mean - mult * sd, 4))
    return {"middle": mids, "upper": upper, "lower": lower}


def rsi_series(values: Sequence[Any], period: int = 14) -> List[Optional[float]]:
    """Wilder RSI (0-100)."""
    period = max(2, int(period))
    vals = [as_float(v) for v in values or []]
    out: List[Optional[float]] = [None] * len(vals)
    gains: List[float] = []
    losses: List[float] = []
    avg_gain: Optional[float] = None
    avg_loss: Optional[float] = None
    for i in range(1, len(vals)):
        if vals[i] is None or vals[i - 1] is None:
            continue
        delta = vals[i] - vals[i - 1]
        gain, loss = max(delta, 0.0), max(-delta, 0.0)
        if avg_gain is None:
            gains.append(gain)
            losses.append(loss)
            if len(gains) < period:
                continue
            avg_gain = sum(gains[:period]) / period
            avg_loss = sum(losses[:period]) / period
        else:
            avg_gain = ((avg_gain * (period - 1)) + gain) / period
            avg_loss = ((avg_loss * (period - 1)) + loss) / period
        if avg_loss == 0:
            out[i] = 100.0
        else:
            rs = avg_gain / avg_loss
            out[i] = round(100.0 - (100.0 / (1.0 + rs)), 2)
    return out


def macd_series(
    values: Sequence[Any], fast: int = 12, slow: int = 26, signal: int = 9
) -> Dict[str, List[Optional[float]]]:
    """MACD line, signal line and histogram."""
    vals = [as_float(v) for v in values or []]
    fast_line = ema_series(vals, fast)
    slow_line = ema_series(vals, slow)
    macd: List[Optional[float]] = [
        round(f - s, 4) if f is not None and s is not None else None
        for f, s in zip(fast_line, slow_line)
    ]
    # EMA of MACD without dropping nulls
    sig: List[Optional[float]] = []
    prev = None
    seed: List[float] = []
    k = 2.0 / (signal + 1.0)
    for raw in macd:
        if raw is None:
            sig.append(None)
            continue
        if prev is None:
            seed.append(raw)
            if len(seed) < signal:
                sig.append(None)
                continue
            prev = sum(seed) / len(seed)
            sig.append(round(prev, 4))
            continue
        prev = raw * k + prev * (1.0 - k)
        sig.append(round(prev, 4))
    hist = [
        round(m - s, 4) if m is not None and s is not None else None
        for m, s in zip(macd, sig)
    ]
    return {"macd": macd, "signal": sig, "histogram": hist}


def evaluate_alerts(
    *,
    indices: Sequence[Dict[str, Any]] | None = None,
    chain: Dict[str, Any] | None = None,
    breadth: Dict[str, Any] | None = None,
    thresholds: Dict[str, Any] | None = None,
    feed_age_seconds: Any = None,
    now: _dt.datetime | None = None,
) -> List[Dict[str, Any]]:
    """
    Build informational alerts.  Alerts are observations, not recommendations.
    Returns an empty list when nothing crosses a configured threshold.
    """
    th = dict(DEFAULT_THRESHOLDS)
    for key, value in (thresholds or {}).items():
        if key in th:
            num = as_float(value)
            if num is not None:
                th[key] = num
    stamp = (now or ist_now()).strftime("%H:%M:%S")
    alerts: List[Dict[str, Any]] = []

    for idx in indices or []:
        pct = as_float(idx.get("change_pct"))
        if pct is None:
            continue
        if abs(pct) >= th["index_move_pct"]:
            alerts.append({
                "time": stamp,
                "symbol": idx.get("label") or idx.get("symbol"),
                "category": "Price movement",
                "metric": "Change %",
                "previous": None,
                "current": f"{pct:+.2f}%",
                "tone": "positive" if pct >= 0 else "negative",
                "message": f"{idx.get('label') or idx.get('symbol')} moved {pct:+.2f}%",
                "status": "observed",
            })

    if chain:
        pcr = as_float(chain.get("pcr"))
        if pcr is not None and (pcr >= th["pcr_high"] or pcr <= th["pcr_low"]):
            alerts.append({
                "time": stamp,
                "symbol": chain.get("ticker") or "OPTION CHAIN",
                "category": "OI changes",
                "metric": "PCR (OI)",
                "previous": None,
                "current": f"{pcr:.2f}",
                "tone": "positive" if pcr >= th["pcr_high"] else "negative",
                "message": f"PCR {pcr:.2f} outside {th['pcr_low']:.2f}-{th['pcr_high']:.2f} band",
                "status": "observed",
            })
        iv_pct = as_float(chain.get("iv_percentile"))
        if iv_pct is not None and (iv_pct >= th["iv_percentile_high"] or iv_pct <= th["iv_percentile_low"]):
            alerts.append({
                "time": stamp,
                "symbol": chain.get("ticker") or "OPTION CHAIN",
                "category": "IV changes",
                "metric": "IV percentile",
                "previous": None,
                "current": f"{iv_pct:.1f}%",
                "tone": "negative" if iv_pct >= th["iv_percentile_high"] else "positive",
                "message": f"ATM IV percentile at {iv_pct:.1f}%",
                "status": "observed",
            })

    if breadth:
        ratio = as_float(breadth.get("advance_ratio"))
        if ratio is not None and (ratio >= th["breadth_high"] or ratio <= th["breadth_low"]):
            alerts.append({
                "time": stamp,
                "symbol": "NIFTY 50",
                "category": "Market breadth",
                "metric": "Advances ratio",
                "previous": None,
                "current": f"{ratio:.1f}%",
                "tone": "positive" if ratio >= th["breadth_high"] else "negative",
                "message": f"{breadth.get('advances')} advances / {breadth.get('declines')} declines",
                "status": "observed",
            })

    age = as_float(feed_age_seconds)
    if age is not None and age > th["stale_seconds"]:
        alerts.append({
            "time": stamp,
            "symbol": "DATA FEED",
            "category": "Data-feed interruption",
            "metric": "Last update age",
            "previous": None,
            "current": f"{age:.0f}s",
            "tone": "negative",
            "message": f"Market data is older than {th['stale_seconds']:.0f}s",
            "status": "stale",
        })
    return alerts


def compute_trap_indicator(chain: Dict[str, Any] | None) -> Dict[str, Any]:
    """
    Detect Option Writer Traps (Call Writer Trap -> Bullish / Probable Buy,
    Put Writer Trap -> Bearish / Probable Sell) from live option chain strikes,
    spot price, OI walls, and intraday OI/price changes.
    """
    if not chain or not chain.get("rows"):
        return {
            "ok": False,
            "signal": "UNAVAILABLE",
            "bias": "neutral",
            "intensity": 0,
            "summary": "Load an option chain to evaluate writer traps.",
            "trapped_strikes": [],
        }

    spot = as_float(chain.get("spot_price"))
    step = as_float(chain.get("strike_interval")) or 50.0
    rows = chain.get("rows") or []
    if spot is None or spot <= 0:
        return {
            "ok": False,
            "signal": "UNAVAILABLE",
            "bias": "neutral",
            "intensity": 0,
            "summary": "Spot price unavailable.",
            "trapped_strikes": [],
        }

    # Find dominant Call & Put OI walls
    max_ce_oi = max((as_float((r.get("ce") or {}).get("oi")) or 0.0) for r in rows) or 1.0
    max_pe_oi = max((as_float((r.get("pe") or {}).get("oi")) or 0.0) for r in rows) or 1.0

    ce_trap_score = 0.0
    pe_trap_score = 0.0
    trapped_strikes: List[Dict[str, Any]] = []

    for r in rows:
        strike = as_float(r.get("strike"))
        if strike is None:
            continue
        ce = r.get("ce") or {}
        pe = r.get("pe") or {}
        ce_oi = as_float(ce.get("oi")) or 0.0
        pe_oi = as_float(pe.get("oi")) or 0.0
        ce_chg = as_float(ce.get("change_oi")) or 0.0
        pe_chg = as_float(pe.get("change_oi")) or 0.0
        ce_ltp = as_float(ce.get("ltp")) or 0.0
        pe_ltp = as_float(pe.get("ltp")) or 0.0
        ce_prev = as_float(ce.get("prev_ltp"))
        pe_prev = as_float(pe.get("prev_ltp"))

        # Call Writer Trap: Spot pushed above/into heavy Call OI strike & CE writers unwinding or squeezing
        if ce_oi >= max_ce_oi * 0.25 and spot >= strike - 0.5 * step and spot <= strike + 3.0 * step:
            breached = spot > strike
            unwinding = ce_chg < 0
            squeezing = ce_prev is not None and ce_ltp > ce_prev
            weight = (ce_oi / max_ce_oi) * (1.2 if breached else 0.7) * (1.25 if unwinding else 0.85) * (1.15 if squeezing else 1.0)
            ce_trap_score += weight * 45.0
            if breached or unwinding:
                trapped_strikes.append({
                    "strike": strike,
                    "writer_side": "CE Writers",
                    "oi": int(ce_oi),
                    "change_oi": int(ce_chg) if ce.get("change_oi") is not None else None,
                    "ltp": ce_ltp,
                    "status": "TRAPPED" if (breached and unwinding) else ("BREACHED" if breached else "PRESSURE"),
                    "bias": "Bullish",
                })

        # Put Writer Trap: Spot dropped below/into heavy Put OI strike & PE writers unwinding or squeezing
        if pe_oi >= max_pe_oi * 0.25 and spot <= strike + 0.5 * step and spot >= strike - 3.0 * step:
            breached = spot < strike
            unwinding = pe_chg < 0
            squeezing = pe_prev is not None and pe_ltp > pe_prev
            weight = (pe_oi / max_pe_oi) * (1.2 if breached else 0.7) * (1.25 if unwinding else 0.85) * (1.15 if squeezing else 1.0)
            pe_trap_score += weight * 45.0
            if breached or unwinding:
                trapped_strikes.append({
                    "strike": strike,
                    "writer_side": "PE Writers",
                    "oi": int(pe_oi),
                    "change_oi": int(pe_chg) if pe.get("change_oi") is not None else None,
                    "ltp": pe_ltp,
                    "status": "TRAPPED" if (breached and unwinding) else ("BREACHED" if breached else "PRESSURE"),
                    "bias": "Bearish",
                })

    ce_score = round(min(100.0, ce_trap_score), 1)
    pe_score = round(min(100.0, pe_trap_score), 1)
    net = ce_score - pe_score

    if ce_score >= 30.0 and net >= 15.0:
        signal = "CALL WRITER TRAP"
        bias = "bullish"
        intensity = int(round(ce_score))
        action = "Probable Buy (PB) · Buy ATM CE / Bull Call Spread"
        summary = "Call writers are breached/unwinding above resistance — short-covering momentum favors upside."
    elif pe_score >= 30.0 and net <= -15.0:
        signal = "PUT WRITER TRAP"
        bias = "bearish"
        intensity = int(round(pe_score))
        action = "Probable Sell (PS) · Buy ATM PE / Bear Put Spread"
        summary = "Put writers are breached/unwinding below support — unwinding pressure favors downside."
    else:
        signal = "NO TRAP (BALANCED)"
        bias = "neutral"
        intensity = int(round(max(ce_score, pe_score)))
        action = "Probable Exit / Wait (PE) · Range or Iron Condor"
        summary = "Neither Call nor Put writers are severely trapped — option sellers remain in control."

    trapped_strikes.sort(key=lambda x: (0 if x["status"] == "TRAPPED" else 1, -x["oi"]))
    return {
        "ok": True,
        "ticker": chain.get("ticker"),
        "spot": spot,
        "signal": signal,
        "bias": bias,
        "intensity": intensity,
        "ce_trap_score": ce_score,
        "pe_trap_score": pe_score,
        "action": action,
        "summary": summary,
        "trapped_strikes": trapped_strikes[:8],
    }


def backtest_trap_indicator(
    candles: Sequence[Dict[str, Any]],
    ticker: str = "NIFTY",
    step: float = 50.0,
    lookback: int = 20,
    hold_bars: int = 6,
    strict: bool = False,
) -> Dict[str, Any]:
    """
    Replay historical OHLCV candles to find where and when Option Writer Traps
    occurred (breakouts past 20-bar resistance/support round strikes with volume
    expansion) and compute forward points & win rate.
    When ``strict=True`` (A+ Filter), applies EMA20 slope, >=1.4x volume,
    strong candle body (>=45%), anti-chop efficiency, and avoids midday chop.
    """
    bars = list(candles or [])
    if len(bars) < lookback + 2:
        return {
            "ok": False,
            "error": "Insufficient historical candles for backtest",
            "ticker": ticker,
            "events": [],
        }

    step_f = float(step or 50.0)
    if step_f <= 0:
        step_f = 50.0

    # Precompute EMA20 for trend alignment in A+ Strict mode
    closes = [as_float(b.get("close")) or 0.0 for b in bars]
    ema20: List[float] = []
    k_ema = 2.0 / (20.0 + 1.0)
    for idx_c, cl in enumerate(closes):
        if idx_c == 0:
            ema20.append(cl)
        else:
            ema20.append(cl * k_ema + ema20[-1] * (1.0 - k_ema))

    events: List[Dict[str, Any]] = []
    cooldown_until = -1

    for i in range(lookback, len(bars) - 1):
        if i <= cooldown_until:
            continue
        win = bars[i - lookback:i]
        cur = bars[i]
        o = as_float(cur.get("open"))
        h = as_float(cur.get("high"))
        l = as_float(cur.get("low"))
        c = as_float(cur.get("close"))
        v = as_float(cur.get("volume")) or 0.0
        if None in (o, h, l, c) or c <= 0:
            continue

        t_raw = cur.get("time") or cur.get("date") or ""
        if isinstance(t_raw, (int, float)):
            t_str = _dt.datetime.fromtimestamp(float(t_raw), tz=_dt.timezone(_dt.timedelta(hours=5, minutes=30))).strftime("%Y-%m-%d %H:%M")
        else:
            t_str = str(t_raw).replace("T", " ")[:16]

        if strict and len(t_str) >= 16:
            hhmm = t_str[11:16]
            if ("11:45" <= hhmm <= "13:15") or (hhmm >= "15:05"):
                continue

        prev_high = max((as_float(b.get("high")) or 0.0) for b in win)
        prev_low = min((as_float(b.get("low")) or c) for b in win)
        vols = [as_float(b.get("volume")) or 0.0 for b in win if (as_float(b.get("volume")) or 0.0) > 0]
        avg_vol = (sum(vols) / len(vols)) if vols else 0.0
        vol_mult = 1.40 if strict else 1.15
        vol_ok = (avg_vol <= 0) or (v >= avg_vol * vol_mult)
        vol_ratio = round(v / avg_vol, 2) if avg_vol > 0 else None

        if strict:
            bar_rng = max(h - l, 1e-6)
            if (abs(c - o) / bar_rng) < 0.45:
                continue
            win_start_c = as_float(win[0].get("close")) or c
            eff = abs(c - win_start_c) / max(prev_high - prev_low, 1e-6)
            if eff < 0.35:
                continue

        res_strike = round(prev_high / step_f) * step_f
        sup_strike = round(prev_low / step_f) * step_f

        trap_type = None
        breached_strike = None
        reason = ""

        ema_up = (not strict) or (c > ema20[i] and ema20[i] > ema20[i - 1])
        ema_dn = (not strict) or (c < ema20[i] and ema20[i] < ema20[i - 1])

        if c > prev_high and c > o and vol_ok and ema_up:
            trap_type = "CALL WRITER TRAP"
            breached_strike = res_strike
            reason = ("A+ " if strict else "") + f"Closed above 20-bar high ({prev_high:.1f}) & {int(res_strike)} CE wall" + (f" ({vol_ratio}× vol)" if vol_ratio else "")
        elif c < prev_low and c < o and vol_ok and ema_dn:
            trap_type = "PUT WRITER TRAP"
            breached_strike = sup_strike
            reason = ("A+ " if strict else "") + f"Closed below 20-bar low ({prev_low:.1f}) & {int(sup_strike)} PE wall" + (f" ({vol_ratio}× vol)" if vol_ratio else "")

        if not trap_type:
            continue

        exit_idx = min(len(bars) - 1, i + hold_bars)
        exit_bar = bars[exit_idx]
        exit_px = as_float(exit_bar.get("close")) or c
        raw_pts = (exit_px - c) if trap_type == "CALL WRITER TRAP" else (c - exit_px)
        pts = round(raw_pts, 2)

        events.append({
            "time": t_str,
            "signal": trap_type,
            "bias": "Bullish" if trap_type == "CALL WRITER TRAP" else "Bearish",
            "strike": breached_strike,
            "entry": round(c, 2),
            "exit": round(exit_px, 2),
            "points": pts,
            "win": pts > 0,
            "reason": reason,
        })
        cooldown_until = i + max(2, hold_bars // 2)

    wins = sum(1 for e in events if e["win"])
    losses = len(events) - wins
    net_pts = round(sum(e["points"] for e in events), 2)
    win_rate = round((wins / len(events)) * 100.0, 1) if events else 0.0
    call_cnt = sum(1 for e in events if e["signal"] == "CALL WRITER TRAP")
    put_cnt = len(events) - call_cnt
    events.reverse()  # Most recent first

    return {
        "ok": True,
        "ticker": ticker,
        "strict": bool(strict),
        "total_traps": len(events),
        "wins": wins,
        "losses": losses,
        "win_rate": win_rate,
        "net_points": net_pts,
        "call_traps": call_cnt,
        "put_traps": put_cnt,
        "events": events[:50],
    }
