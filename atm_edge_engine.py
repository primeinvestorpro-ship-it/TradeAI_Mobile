"""
atm_edge_engine.py — Intraday NIFTY 50 ATM Option Buying Quantitative Edge Engine.

Evaluates whether ATM CALL, ATM PUT, or ATM LONG STRADDLE has a positive
mathematical expectancy intraday using:
  - Black-76 Implied Volatility solver & Greeks (Gamma, Theta per 15m, Vega)
  - Rolling intraday IV velocity, OI change rate, and bid-ask spread microstructure
  - 5 Hard Filters (A-E) + Time Cut-Off (14:00 IST)
  - Edge Scores (0-100), Probability x Expectancy table, and Regime Probabilities
"""

from __future__ import annotations

import datetime
import math
import time
from typing import Any, Dict, List, Optional, Tuple

_SQRT_2PI = math.sqrt(2.0 * math.pi)
_SNAPSHOTS: Dict[str, List[Dict[str, Any]]] = {}


def is_atm_edge_monitoring_window(now_dt: Optional[datetime.datetime] = None) -> Tuple[bool, str]:
    """
    NIFTY 50 Intraday ATM Option Buying Edge Engine active windows (IST, Mon-Fri):
      - Morning:   09:30 to 11:00 IST
      - Mid-day:   11:00 to 13:15 IST -> PAUSED
      - Afternoon: 13:15 to 14:30 IST
    """
    dt = now_dt or datetime.datetime.now()
    if dt.weekday() >= 5:
        return False, "PAUSED · Weekend (Monitors 09:30–11:00 & 13:15–14:30 IST)"
    hhmm = (dt.hour, dt.minute)
    if (9, 30) <= hhmm < (11, 0):
        return True, "ACTIVE · Morning Window (09:30–11:00 IST)"
    if (13, 15) <= hhmm < (14, 30):
        return True, "ACTIVE · Afternoon Window (13:15–14:30 IST)"
    if (11, 0) <= hhmm < (13, 15):
        return False, "PAUSED · Mid-day Pause (11:00–13:15 IST)"
    return False, "PAUSED · Outside 09:30–11:00 & 13:15–14:30 IST"


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / _SQRT_2PI


def black76_price_and_greeks(
    spot: float,
    strike: float,
    t_years: float,
    sigma: float,
    opt_type: str = "CE",
) -> Tuple[float, float, float]:
    """Returns (price, gamma, theta_per_year) using Black-76 (r=0)."""
    if spot <= 0 or strike <= 0 or t_years <= 0 or sigma <= 0:
        return 0.0, 0.0, 0.0
    sqrt_t = math.sqrt(t_years)
    d1 = (math.log(spot / strike) + 0.5 * sigma * sigma * t_years) / (sigma * sqrt_t)
    d2 = d1 - sigma * sqrt_t
    pdf_d1 = _norm_pdf(d1)

    if opt_type.upper() == "CE":
        price = spot * _norm_cdf(d1) - strike * _norm_cdf(d2)
    else:
        price = strike * _norm_cdf(-d2) - spot * _norm_cdf(-d1)

    gamma = pdf_d1 / (spot * sigma * sqrt_t)
    theta_annual = -(spot * pdf_d1 * sigma) / (2.0 * sqrt_t)
    return price, gamma, theta_annual


def solve_implied_vol_strict(spot: float, strike: float, t_years: float, market_price: float, opt_type: str = "CE"):
    """
    Black-76 implied volatility that returns ``None`` instead of a placeholder.

    The legacy :func:`solve_implied_vol` returns a default (0.14 / 0.08) when
    inputs are unusable, which is fine for a rough estimate but must never be
    presented as an observed IV.  The dashboard uses this strict version so a
    missing/illiquid quote stays N/A.
    """
    if spot <= 0 or strike <= 0 or t_years <= 0 or market_price <= 0:
        return None
    opt = (opt_type or "CE").upper()
    intrinsic = max(0.0, spot - strike) if opt == "CE" else max(0.0, strike - spot)
    if market_price <= intrinsic + 0.05:
        return None
    lo, hi = 0.01, 2.50
    for _ in range(48):
        mid = 0.5 * (lo + hi)
        px, _, _ = black76_price_and_greeks(spot, strike, t_years, mid, opt)
        if px < market_price:
            lo = mid
        else:
            hi = mid
    iv = 0.5 * (lo + hi)
    return round(iv, 4) if iv > 0 else None


def _implied_vol_black76(spot: float, strike: float, t_years: float, market_price: float, opt_type: str = "CE"):
    """Alias used by the option-chain builder; never fabricates a value."""
    return solve_implied_vol_strict(spot, strike, t_years, market_price, opt_type)


def _black76_greeks(spot: float, strike: float, t_years: float, sigma: float, opt_type: str = "CE") -> Dict[str, float]:
    """
    Full Black-76 (r=0) Greeks for a futures option.

    Returned units:
      delta          : per 1.0 change in underlying
      gamma          : per 1.0 change in underlying
      theta_per_day  : option points per calendar day
      vega_per_1pct  : option points per 1 volatility point (1%)
      rho_per_1pct   : option points per 1% rate change (r=0 approximation)
    """
    if spot <= 0 or strike <= 0 or t_years <= 0 or sigma <= 0:
        return {"delta": 0.0, "gamma": 0.0, "theta_per_day": 0.0,
                "vega_per_1pct": 0.0, "rho_per_1pct": 0.0}
    sqrt_t = math.sqrt(t_years)
    d1 = (math.log(spot / strike) + 0.5 * sigma * sigma * t_years) / (sigma * sqrt_t)
    pdf_d1 = _norm_pdf(d1)
    opt = opt_type.upper()

    if opt == "CE":
        delta = _norm_cdf(d1)
        price = spot * _norm_cdf(d1) - strike * _norm_cdf(d1 - sigma * sqrt_t)
    else:
        delta = _norm_cdf(d1) - 1.0
        price = strike * _norm_cdf(-(d1 - sigma * sqrt_t)) - spot * _norm_cdf(-d1)

    gamma = pdf_d1 / (spot * sigma * sqrt_t)
    theta_annual = -(spot * pdf_d1 * sigma) / (2.0 * sqrt_t)
    vega_annual = spot * pdf_d1 * sqrt_t
    rho_annual = -t_years * price
    return {
        "delta": round(delta, 5),
        "gamma": round(gamma, 7),
        "theta_per_day": round(theta_annual / 365.0, 4),
        "vega_per_1pct": round(vega_annual / 100.0, 4),
        "rho_per_1pct": round(rho_annual / 100.0, 4),
    }


def solve_implied_vol(spot: float, strike: float, t_years: float, market_price: float, opt_type: str = "CE") -> float:
    """Bisection solver for Black-76 implied volatility (annualized decimal, e.g. 0.14 = 14%)."""
    if spot <= 0 or strike <= 0 or t_years <= 0 or market_price <= 0:
        return 0.14
    intrinsic = max(0.0, spot - strike) if opt_type.upper() == "CE" else max(0.0, strike - spot)
    if market_price <= intrinsic + 0.05:
        return 0.08
    lo, hi = 0.03, 1.50
    for _ in range(32):
        mid = 0.5 * (lo + hi)
        px, _, _ = black76_price_and_greeks(spot, strike, t_years, mid, opt_type)
        if px < market_price:
            lo = mid
        else:
            hi = mid
    return round(0.5 * (lo + hi), 4)


def evaluate_atm_edge(
    spot_price: float,
    atm_strike: float,
    nearest_expiry: str,
    ce_ltp: float,
    pe_ltp: float,
    ce_oi: int,
    pe_oi: int,
    ce_vol: int,
    pe_vol: int,
    india_vix: float = 13.5,
    ce_spread_pct: float = 0.4,
    pe_spread_pct: float = 0.4,
    pcr: float = 1.0,
    upside_prob: float = 0.5,
    lot_size: int = 65,
    candles_5m: Optional[List[Dict[str, Any]]] = None,
    now_ist: Optional[datetime.datetime] = None,
    last_entry_hhmm: Tuple[int, int] = (14, 0),
) -> Dict[str, Any]:
    """Computes full quantitative ATM option buying edge report."""
    now_dt = now_ist or datetime.datetime.now()
    today_dt = now_dt.date()

    try:
        exp_dt = datetime.date.fromisoformat(str(nearest_expiry).strip())
    except Exception:
        exp_dt = today_dt

    # Remaining trading time to 15:30 IST on expiry day (in years; floor at 30 min)
    exp_close = datetime.datetime.combine(exp_dt, datetime.time(15, 30))
    rem_minutes = max(30.0, (exp_close - now_dt).total_seconds() / 60.0)
    t_years = rem_minutes / (365.0 * 24.0 * 60.0)

    ce_mid = max(0.5, float(ce_ltp or 0.0))
    pe_mid = max(0.5, float(pe_ltp or 0.0))
    straddle_price = round(ce_mid + pe_mid, 2)

    iv_ce = solve_implied_vol(spot_price, atm_strike, t_years, ce_mid, "CE")
    iv_pe = solve_implied_vol(spot_price, atm_strike, t_years, pe_mid, "PE")
    iv_now = round(0.5 * (iv_ce + iv_pe) * 100.0, 2)  # %

    _, g_ce, th_ce = black76_price_and_greeks(spot_price, atm_strike, t_years, max(0.05, iv_ce), "CE")
    _, g_pe, th_pe = black76_price_and_greeks(spot_price, atm_strike, t_years, max(0.05, iv_pe), "PE")
    atm_gamma = round(0.5 * (g_ce + g_pe), 5)

    # Theta burn per 15 minutes (pts per leg & ₹ per lot)
    mins_per_year = 365.0 * 24.0 * 60.0
    theta_15m_leg_pts = round(abs(0.5 * (th_ce + th_pe)) * (15.0 / mins_per_year), 2)
    theta_15m_straddle_pts = round(theta_15m_leg_pts * 2.0, 2)
    theta_15m_leg_inr = round(theta_15m_leg_pts * lot_size, 2)

    # Record rolling snapshot for IV velocity & OI change rate
    snap_key = f"NIFTY:{nearest_expiry}:{int(atm_strike)}"
    snaps = _SNAPSHOTS.setdefault(snap_key, [])
    now_ts = time.time()
    total_oi = int((ce_oi or 0) + (pe_oi or 0))
    total_vol = int((ce_vol or 0) + (pe_vol or 0))
    avg_spread = round(0.5 * (float(ce_spread_pct or 0.4) + float(pe_spread_pct or 0.4)), 3)

    if not snaps or (now_ts - snaps[-1]["ts"] >= 120.0):
        snaps.append({
            "ts": now_ts,
            "iv": iv_now,
            "oi": total_oi,
            "vol": total_vol,
            "spread": avg_spread,
        })
        if len(snaps) > 30:
            del snaps[:-30]

    # Look back ~15 min (or oldest available sample)
    ref = snaps[0]
    for s in snaps:
        if now_ts - s["ts"] >= 900.0:
            ref = s
    dt_min = max(1.0, (now_ts - ref["ts"]) / 60.0) if len(snaps) > 1 else 15.0
    delta_iv = round(iv_now - ref["iv"], 3)
    iv_velocity = round((delta_iv / dt_min) * 15.0, 3)  # % IV change per 15m

    oi_change_rate = round(((total_oi - ref["oi"]) / max(1, ref["oi"])) * 100.0, 3) if len(snaps) > 1 else 0.0
    vol_rate = round(((total_vol - ref["vol"]) / max(1, ref["vol"])) * 100.0, 2) if len(snaps) > 1 else 0.0
    spread_tightened = (avg_spread <= snaps[0]["spread"] * 1.05) and (avg_spread <= 0.65)

    # 5m momentum & expected move in T = 45 min
    time_window_min = 45.0
    mom_pts = 0.0
    if candles_5m and len(candles_5m) >= 3:
        recent_3 = candles_5m[-3:]
        avg_5m_range = sum(float(c.get("high", 0) - c.get("low", 0)) for c in recent_3) / len(recent_3)
        mom_pts = avg_5m_range * math.sqrt(time_window_min / 5.0)

    iv_expected_move = spot_price * (iv_now / 100.0) * math.sqrt(time_window_min / mins_per_year)
    expected_move_pts = round(max(iv_expected_move, mom_pts * 0.85), 2)
    required_move_pts = round(straddle_price, 2)

    # ── Evaluate 5 Hard Filters (A–E) + Time Cut-Off ─────────────────────────
    # A) IV Velocity Filter
    cond_a = iv_velocity > (theta_15m_leg_pts * 0.6 * 0.1)  # scaled IV% vs theta decay pressure
    # B) Straddle-Math Filter
    cond_b = expected_move_pts >= (0.9 * required_move_pts) if required_move_pts > 0 else False
    # C) OI-Micro Filter
    cond_c = abs(oi_change_rate) >= 0.20 or (total_vol > 0 and vol_rate >= 5.0)
    # D) Gamma-Amplification Filter (median NIFTY weekly ATM gamma ~0.0012)
    dte_days = max(0.25, (exp_dt - today_dt).days + 0.5)
    gamma_median = 0.0011 if dte_days >= 2 else 0.0018
    cond_d = atm_gamma >= gamma_median
    # E) Microstructure Filter
    cond_e = spread_tightened and (total_vol > 50000 or vol_rate > 0)

    in_window, window_status = is_atm_edge_monitoring_window(now_dt)
    time_cutoff_violated = not in_window

    filters = {
        "A_iv_velocity": {"pass": cond_a, "value": f"ΔIV={delta_iv:+.2f}% ({iv_velocity:+.2f}%/15m)"},
        "B_straddle_math": {"pass": cond_b, "value": f"Exp={expected_move_pts:.1f} vs 0.9×Req={0.9*required_move_pts:.1f}"},
        "C_oi_micro": {"pass": cond_c, "value": f"OI_rate={oi_change_rate:+.2f}% | Vol+={vol_rate:.1f}%"},
        "D_gamma_amp": {"pass": cond_d, "value": f"Gamma={atm_gamma:.5f} (med {gamma_median:.5f})"},
        "E_microstructure": {"pass": cond_e, "value": f"Spread={avg_spread:.2f}%"},
        "time_cutoff": {"violated": time_cutoff_violated, "paused": time_cutoff_violated, "cutoff": window_status},
    }
    passed_count = sum(1 for k in ("A_iv_velocity", "B_straddle_math", "C_oi_micro", "D_gamma_amp", "E_microstructure") if filters[k]["pass"])

    # ── Edge Scores (0–100) ───────────────────────────────────────────────────
    base_edge = passed_count * 16 + (10 if india_vix >= 13.0 else 4) + (8 if cond_b else 0)
    up_p = max(0.15, min(0.85, float(upside_prob or 0.5)))
    dn_p = 1.0 - up_p

    call_score = int(max(0, min(100, round(base_edge + (up_p - 0.5) * 40))))
    put_score = int(max(0, min(100, round(base_edge + (dn_p - 0.5) * 40))))
    straddle_score = int(max(0, min(100, round(base_edge + (12 if cond_a and cond_d else -6)))))
    if time_cutoff_violated:
        call_score = min(call_score, 35)
        put_score = min(put_score, 35)
        straddle_score = min(straddle_score, 35)

    # ── Expectancy Table ──────────────────────────────────────────────────────
    req_leg = round(required_move_pts * 0.55, 2)
    exp_rows = []
    for name, win_p, req_m, th_cost in (
        ("ATM CALL BUY", round(up_p * (55 if cond_b else 42), 1), req_leg, theta_15m_leg_pts * 2),
        ("ATM PUT BUY", round(dn_p * (55 if cond_b else 42), 1), req_leg, theta_15m_leg_pts * 2),
        ("ATM LONG STRADDLE", round((54 if cond_a and cond_b else 38), 1), required_move_pts, theta_15m_straddle_pts * 2),
    ):
        wp = win_p / 100.0
        avg_win = max(expected_move_pts * 0.75, req_m * 0.9)
        avg_loss = th_cost + req_m * 0.45
        net_exp_pts = round(wp * avg_win - (1.0 - wp) * avg_loss, 2)
        net_exp_inr = round(net_exp_pts * lot_size, 2)
        exp_rows.append({
            "structure": name,
            "win_prob_pct": win_p,
            "required_move_pts": req_m,
            "time_window_min": int(time_window_min),
            "expected_move_pts": expected_move_pts,
            "net_expectancy_pts": net_exp_pts,
            "net_expectancy_inr": net_exp_inr,
        })

    # ── Time-Adjusted Regime Probs (Total 100%) ───────────────────────────────
    if cond_a and cond_d:
        reg_comp, reg_fast, reg_slow, reg_chop = 35, 35, 15, 15
    elif cond_b:
        reg_comp, reg_fast, reg_slow, reg_chop = 25, 30, 25, 20
    else:
        reg_comp, reg_fast, reg_slow, reg_chop = 15, 15, 40, 30

    # ── Trade Decision (ONE ONLY) ─────────────────────────────────────────────
    best_score = max(call_score, put_score, straddle_score)
    should_buy = (not time_cutoff_violated) and (passed_count >= 4) and (best_score >= 60)
    if not should_buy:
        choice = "NO TRADE"
        chosen_row = max(exp_rows, key=lambda r: r["net_expectancy_pts"])
    else:
        if straddle_score >= call_score and straddle_score >= put_score:
            choice = "ATM LONG STRADDLE"
            chosen_row = exp_rows[2]
        elif call_score >= put_score:
            choice = "ATM CALL BUY"
            chosen_row = exp_rows[0]
        else:
            choice = "ATM PUT BUY"
            chosen_row = exp_rows[1]

    failed_list = [k for k in ("A_iv_velocity", "B_straddle_math", "C_oi_micro", "D_gamma_amp", "E_microstructure") if not filters[k]["pass"]]
    if time_cutoff_violated:
        failed_list.append("time_cutoff")

    one_liner = (
        f"Should ATM options be BOUGHT today? {'YES' if should_buy else 'NO'} — "
        f"({chosen_row['win_prob_pct']}% probability, Expectancy {chosen_row['net_expectancy_pts']:+.2f} pts / ₹{chosen_row['net_expectancy_inr']:+,.0f})."
    )

    return {
        "date": str(today_dt),
        "time_ist": now_dt.strftime("%H:%M:%S IST"),
        "spot_price": round(spot_price, 2),
        "atm_strike": atm_strike,
        "nearest_expiry": str(nearest_expiry),
        "india_vix": round(india_vix, 2),
        "iv_now_pct": iv_now,
        "iv_samples": [s["iv"] for s in snaps[-3:]],
        "atm_straddle_price": straddle_price,
        "theta_15m_pts": theta_15m_leg_pts,
        "theta_15m_inr": theta_15m_leg_inr,
        "atm_gamma": atm_gamma,
        "oi_change_rate_pct": oi_change_rate,
        "filters": filters,
        "filters_passed": passed_count,
        "edge_scores": {
            "call": call_score,
            "put": put_score,
            "straddle": straddle_score,
        },
        "expectancy_table": exp_rows,
        "regime_probs": {
            "slow_range": reg_slow,
            "compression_expansion": reg_comp,
            "fast_trend": reg_fast,
            "erratic_chop": reg_chop,
        },
        "decision": {
            "buy_today": should_buy,
            "choice": choice,
            "strike": f"{int(atm_strike)} {'CE/PE' if 'STRADDLE' in choice else ('CE' if 'CALL' in choice else ('PE' if 'PUT' in choice else '—'))}",
            "entry_window": window_status,
            "max_hold_min": 45,
            "size_rule": "1.5% risk capital (2–4 lots)" if should_buy else "0% (Stand Aside)",
            "stop_rule": f"Hard SL -15% or {theta_15m_leg_pts * 2:.1f} pts | Trail @ +20%",
            "failed_filters": failed_list,
        },
        "risk_metrics": {
            "theta_burn_15m_inr": theta_15m_leg_inr,
            "iv_expansion_prob_pct": 62 if cond_a else 32,
            "iv_crush_risk_pct": 25 if cond_a else 58,
            "invalidation": f"Spot stalls inside ±{0.4 * required_move_pts:.0f} pts for 20m OR IV drops >0.8%",
        },
        "one_liner": one_liner,
    }
