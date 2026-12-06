"""
Advanced Trader Toolkit — pure technical-intelligence engine.

The module is deliberately free of broker / Flask / browser concerns.  It
consumes a normalised OHLCV candle list and returns JSON-safe dictionaries:

    candles  ->  market structure  ->  order blocks  ->  FVG  ->  liquidity
             ->  fibonacci         ->  trend          ->  confluence  ->  MTF

Design rules
------------
* No fabricated values.  Missing inputs produce ``None`` / empty lists.
* No look-ahead.  A swing pivot is only *known* on the candle that confirms
  it (``pivot_index + strength``); structure breaks are evaluated on candle
  closes after that confirmation.  Every event carries ``bar_index``.
* Every detection carries a ``basis`` string so the UI can explain *why* it
  exists.  The definitions below are configurable heuristics, not claims of
  reproducing any specific proprietary indicator.
* Calculations are deterministic and therefore unit-testable without a
  network connection.

The companion endpoint (``pro_dashboard./api/pro/toolkit``) supplies candles
from the existing Kite Connect adapter.  That adapter is intentionally
MCP-friendly: the functions map 1:1 to the Kite MCP tools
(``get_ltp`` / ``get_ohlc`` / ``get_historical_data``), so a real MCP
transport can be dropped in without changing this module or the UI.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple

import pro_analytics as pa

ENGINE_VERSION = "1.0.0"

DEFAULT_CONFIG: Dict[str, Any] = {
    # Pivot / swing detection.
    "pivot_strength": 2,
    "swing_lookback": 240,
    # Order blocks.
    "ob_displacement_atr": 0.6,
    "ob_max_zones": 6,
    "ob_min_confidence": 35.0,
    # Fair value gaps.
    "fvg_min_gap_atr": 0.05,
    "fvg_max_zones": 6,
    # Liquidity.
    "equal_tolerance_atr": 0.12,
    "liquidity_max_span": 80,
    "liquidity_lookback": 160,
    "sweep_lookback": 60,
    # Fibonacci.
    "fib_lookback": 120,
    "fib_ratios": (0.236, 0.382, 0.5, 0.618, 0.786, 1.272, 1.618),
    "fib_proximity_atr": 0.35,
    # Trend.
    "ema_fast": 20,
    "ema_slow": 50,
    "ema_trend": 200,
    "rsi_period": 14,
    "atr_period": 14,
    "adx_period": 14,
    # Confluence weights (sum = 100).
    "weights": {
        "trend": 20,
        "structure": 20,
        "order_block": 15,
        "fvg": 10,
        "liquidity": 10,
        "fibonacci": 5,
        "volume": 5,
        "momentum": 5,
        "mtf": 10,
    },
}

# Timeframes shown in the scanner matrix.  The primary card interval can be any
# of them; the others are fetched independently from the same provider.
TIMEFRAMES: Tuple[Tuple[str, str], ...] = (
    ("5minute", "5m"),
    ("15minute", "15m"),
    ("60minute", "1h"),
    ("day", "1D"),
)
MTF_DAYS: Dict[str, int] = {
    "5minute": 5,
    "15minute": 10,
    "60minute": 20,
    "day": 120,
}
INTERVAL_LABELS: Dict[str, str] = {
    "1minute": "1m",
    "3minute": "3m",
    "5minute": "5m",
    "10minute": "10m",
    "15minute": "15m",
    "30minute": "30m",
    "60minute": "1h",
    "day": "1D",
}


# ---------------------------------------------------------------------------
# Small utilities
# ---------------------------------------------------------------------------

def _f(value: Any) -> Optional[float]:
    out = pa.as_float(value)
    if out is None or not math.isfinite(out):
        return None
    return out


def _r(value: Any, digits: int = 2) -> Optional[float]:
    out = _f(value)
    return round(out, digits) if out is not None else None


def _clamp(value: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, value))


def normalize_candles(candles: Optional[Sequence[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    """Validate, sort and de-duplicate the shared normalised candle schema."""
    out: List[Dict[str, Any]] = []
    seen: set = set()
    for raw in candles or []:
        if not isinstance(raw, dict):
            continue
        t = raw.get("time")
        if isinstance(t, bool) or not isinstance(t, (int, float)):
            continue
        t = int(t)
        if t in seen:
            continue
        o, h, l, c = (_f(raw.get(k)) for k in ("open", "high", "low", "close"))
        if None in (o, h, l, c) or h < l:
            continue
        vol = _f(raw.get("volume")) or 0.0
        out.append({
            "time": t,
            "open": round(o, 2),
            "high": round(h, 2),
            "low": round(l, 2),
            "close": round(c, 2),
            "volume": round(vol, 2),
        })
        seen.add(t)
    out.sort(key=lambda c: c["time"])
    return out


def sma_series(values: Sequence[Any], period: int) -> List[Optional[float]]:
    period = max(1, int(period))
    out: List[Optional[float]] = []
    window: List[float] = []
    total = 0.0
    for raw in values or []:
        v = _f(raw)
        if v is None:
            out.append(None)
            continue
        window.append(v)
        total += v
        if len(window) > period:
            total -= window.pop(0)
        out.append(round(total / period, 4) if len(window) == period else None)
    return out


def atr_series(candles: Sequence[Dict[str, Any]], period: int = 14) -> List[Optional[float]]:
    """Wilder Average True Range; ``None`` until a full window exists."""
    period = max(1, int(period))
    n = len(candles)
    out: List[Optional[float]] = [None] * n
    trs: List[float] = []
    prev_atr: Optional[float] = None
    for i, c in enumerate(candles):
        if i == 0:
            tr = c["high"] - c["low"]
        else:
            pc = candles[i - 1]["close"]
            tr = max(c["high"] - c["low"], abs(c["high"] - pc), abs(c["low"] - pc))
        trs.append(tr)
        if i < period:
            continue
        if i == period:
            prev_atr = sum(trs[1: period + 1]) / period
        elif prev_atr is not None:
            prev_atr = ((prev_atr * (period - 1)) + tr) / period
        out[i] = round(prev_atr, 4) if prev_atr is not None else None
    return out


def adx_series(candles: Sequence[Dict[str, Any]], period: int = 14) -> Dict[str, List[Optional[float]]]:
    """Wilder ADX with +DI / −DI.  Missing values stay ``None``."""
    period = max(2, int(period))
    n = len(candles)
    adx: List[Optional[float]] = [None] * n
    plus_di: List[Optional[float]] = [None] * n
    minus_di: List[Optional[float]] = [None] * n
    plus_dm = [0.0] * n
    minus_dm = [0.0] * n
    trs = [0.0] * n
    for i in range(1, n):
        up = candles[i]["high"] - candles[i - 1]["high"]
        down = candles[i - 1]["low"] - candles[i]["low"]
        plus_dm[i] = up if (up > down and up > 0) else 0.0
        minus_dm[i] = down if (down > up and down > 0) else 0.0
        pc = candles[i - 1]["close"]
        trs[i] = max(candles[i]["high"] - candles[i]["low"], abs(candles[i]["high"] - pc), abs(candles[i]["low"] - pc))
    sm_plus = sm_minus = sm_tr = None
    dx_values: List[float] = []
    adx_value: Optional[float] = None
    for i in range(1, n):
        if i <= period:
            if i == period:
                sm_plus = sum(plus_dm[1: period + 1])
                sm_minus = sum(minus_dm[1: period + 1])
                sm_tr = sum(trs[1: period + 1])
            else:
                continue
        else:
            sm_plus = (sm_plus or 0.0) - ((sm_plus or 0.0) / period) + plus_dm[i]
            sm_minus = (sm_minus or 0.0) - ((sm_minus or 0.0) / period) + minus_dm[i]
            sm_tr = (sm_tr or 0.0) - ((sm_tr or 0.0) / period) + trs[i]
        if not sm_tr:
            continue
        pdi = 100.0 * (sm_plus or 0.0) / sm_tr
        mdi = 100.0 * (sm_minus or 0.0) / sm_tr
        plus_di[i] = round(pdi, 2)
        minus_di[i] = round(mdi, 2)
        denom = pdi + mdi
        if denom:
            dx_values.append(100.0 * abs(pdi - mdi) / denom)
        if len(dx_values) == period and adx_value is None:
            adx_value = sum(dx_values[-period:]) / period
            adx[i] = round(adx_value, 2)
        elif adx_value is not None:
            adx_value = ((adx_value * (period - 1)) + dx_values[-1]) / period
            adx[i] = round(adx_value, 2)
    return {"adx": adx, "plus_di": plus_di, "minus_di": minus_di}


def _percentile_rank(series: Sequence[Optional[float]], value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    vals = [v for v in series if v is not None]
    if len(vals) < 5:
        return None
    below = sum(1 for v in vals if v <= value)
    return round(below / len(vals) * 100.0, 1)


# ---------------------------------------------------------------------------
# Swing / market structure
# ---------------------------------------------------------------------------

def find_swings(candles: Sequence[Dict[str, Any]], strength: int = 2) -> List[Dict[str, Any]]:
    """
    Fractal swing pivots.

    A pivot high at ``i`` requires ``strength`` lower highs on both sides.  It
    is only knowable once candle ``i + strength`` has closed, so
    ``confirmed_index`` / ``confirmed_time`` are included and no signal is ever
    emitted before that point.
    """
    strength = max(1, int(strength))
    n = len(candles)
    swings: List[Dict[str, Any]] = []
    for i in range(strength, n - strength):
        hi = candles[i]["high"]
        lo = candles[i]["low"]
        is_high = all(hi > candles[i - k]["high"] and hi > candles[i + k]["high"] for k in range(1, strength + 1))
        is_low = all(lo < candles[i - k]["low"] and lo < candles[i + k]["low"] for k in range(1, strength + 1))
        if is_high:
            swings.append({
                "index": i,
                "time": candles[i]["time"],
                "price": round(hi, 2),
                "kind": "high",
                "confirmed_index": i + strength,
                "confirmed_time": candles[i + strength]["time"],
            })
        if is_low:
            swings.append({
                "index": i,
                "time": candles[i]["time"],
                "price": round(lo, 2),
                "kind": "low",
                "confirmed_index": i + strength,
                "confirmed_time": candles[i + strength]["time"],
            })
    swings.sort(key=lambda s: (s["index"], 0 if s["kind"] == "high" else 1))
    return swings


def label_swings(swings: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Attach HH / HL / LH / LL / EQ labels to successive pivots."""
    last_high: Optional[Dict[str, Any]] = None
    last_low: Optional[Dict[str, Any]] = None
    out: List[Dict[str, Any]] = []
    for s in swings:
        row = dict(s)
        if s["kind"] == "high":
            if last_high is None:
                row["label"] = "H"
            elif s["price"] > last_high["price"]:
                row["label"] = "HH"
            elif s["price"] < last_high["price"]:
                row["label"] = "LH"
            else:
                row["label"] = "EQH"
            last_high = row
        else:
            if last_low is None:
                row["label"] = "L"
            elif s["price"] > last_low["price"]:
                row["label"] = "HL"
            elif s["price"] < last_low["price"]:
                row["label"] = "LL"
            else:
                row["label"] = "EQL"
            last_low = row
        out.append(row)
    return out


def market_structure(candles: Sequence[Dict[str, Any]], swings: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Break of Structure / Change of Character.

    A bullish event requires a close above the most recent *confirmed* swing
    high.  If the prior structure was bearish the event is a CHoCH; otherwise
    it is a BOS.  After a break the reference is cleared until a new pivot
    confirms, which prevents duplicate signals on the same level.
    """
    n = len(candles)
    events: List[Dict[str, Any]] = []
    trend = "neutral"
    ref_high: Optional[Dict[str, Any]] = None
    ref_low: Optional[Dict[str, Any]] = None
    pending = sorted(swings, key=lambda s: s["confirmed_index"])
    ptr = 0
    for i, c in enumerate(candles):
        while ptr < len(pending) and pending[ptr]["confirmed_index"] <= i:
            s = pending[ptr]
            if s["kind"] == "high":
                ref_high = s
            else:
                ref_low = s
            ptr += 1

        broke_high = bool(ref_high and c["close"] > ref_high["price"])
        broke_low = bool(ref_low and c["close"] < ref_low["price"])

        if broke_high:
            kind = "CHoCH" if trend == "bearish" else "BOS"
            events.append({
                "bar_index": i,
                "time": c["time"],
                "price": round(c["close"], 2),
                "level": ref_high["price"],
                "kind": kind,
                "direction": "bullish",
                "label": f"{kind} ↑",
                "basis": "Close above the most recent confirmed swing high",
                "age_bars": n - 1 - i,
            })
            trend = "bullish"
            ref_high = None

        if broke_low:
            kind = "CHoCH" if trend == "bullish" else "BOS"
            events.append({
                "bar_index": i,
                "time": c["time"],
                "price": round(c["close"], 2),
                "level": ref_low["price"],
                "kind": kind,
                "direction": "bearish",
                "label": f"{kind} ↓",
                "basis": "Close below the most recent confirmed swing low",
                "age_bars": n - 1 - i,
            })
            trend = "bearish"
            ref_low = None

    labeled = label_swings(swings)
    last_high = next((s for s in reversed(labeled) if s["kind"] == "high"), None)
    last_low = next((s for s in reversed(labeled) if s["kind"] == "low"), None)
    high_label = last_high["label"] if last_high else "—"
    low_label = last_low["label"] if last_low else "—"
    if trend == "bullish":
        summary = f"Bullish · {high_label}/{low_label}"
    elif trend == "bearish":
        summary = f"Bearish · {high_label}/{low_label}"
    else:
        summary = f"Neutral · {high_label}/{low_label}"

    return {
        "trend": trend,
        "bias": trend,
        "summary": summary,
        "last_high": _strip_swing(last_high),
        "last_low": _strip_swing(last_low),
        "events": events[-10:],
        "event_count": len(events),
        "bos_count": sum(1 for e in events if e["kind"] == "BOS"),
        "choch_count": sum(1 for e in events if e["kind"] == "CHoCH"),
        "swings": [_strip_swing(s) for s in labeled[-12:]],
        "basis": "Confirmed fractal pivots + close-based structural breaks",
    }


def _strip_swing(s: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not s:
        return None
    return {
        "index": s["index"],
        "time": s["time"],
        "price": s["price"],
        "kind": s["kind"],
        "label": s.get("label"),
        "confirmed_index": s["confirmed_index"],
        "confirmed_time": s["confirmed_time"],
    }


# ---------------------------------------------------------------------------
# Order blocks
# ---------------------------------------------------------------------------

def _avg_volume(candles: Sequence[Dict[str, Any]], period: int = 20) -> List[Optional[float]]:
    return sma_series([c.get("volume") or 0.0 for c in candles], period)


def detect_order_blocks(
    candles: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    displacement = float(cfg["ob_displacement_atr"])
    max_zones = int(cfg["ob_max_zones"])
    min_confidence = float(cfg["ob_min_confidence"])
    vol_avg = _avg_volume(candles, 20)
    n = len(candles)
    zones: List[Dict[str, Any]] = []
    seq_bull = seq_bear = 0

    for i in range(1, n):
        a = atr[i] if atr[i] is not None else atr[i - 1]
        if not a or a <= 0:
            continue
        prev = candles[i - 1]
        body = abs(candles[i]["close"] - candles[i]["open"])
        if body < displacement * a:
            continue
        direction: Optional[str] = None
        if candles[i]["close"] > prev["high"] and candles[i]["close"] > candles[i]["open"] and prev["close"] < prev["open"]:
            direction = "bullish"
        elif candles[i]["close"] < prev["low"] and candles[i]["close"] < candles[i]["open"] and prev["close"] > prev["open"]:
            direction = "bearish"
        if direction is None:
            continue
        top = prev["high"]
        bottom = prev["low"]
        height = top - bottom
        if height <= 0:
            continue
        vol_ratio = None
        if vol_avg[i] and vol_avg[i] > 0:
            vol_ratio = round((candles[i].get("volume") or 0.0) / vol_avg[i], 2)

        min_low, max_high = math.inf, -math.inf
        touched = False
        invalidated = False
        retests = 0
        first_touch_index: Optional[int] = None
        for j in range(i + 1, n):
            cj = candles[j]
            if direction == "bullish":
                min_low = min(min_low, cj["low"])
                if cj["low"] <= top:
                    if first_touch_index is None:
                        first_touch_index = j
                    else:
                        retests += 1
                    touched = True
                if cj["close"] < bottom:
                    invalidated = True
                    break
            else:
                max_high = max(max_high, cj["high"])
                if cj["high"] >= bottom:
                    if first_touch_index is None:
                        first_touch_index = j
                    else:
                        retests += 1
                    touched = True
                if cj["close"] > top:
                    invalidated = True
                    break

        if direction == "bullish":
            fill_pct = _clamp((top - min_low) / height) * 100.0 if min_low != math.inf else 0.0
        else:
            fill_pct = _clamp((max_high - bottom) / height) * 100.0 if max_high != -math.inf else 0.0
        status = "invalidated" if invalidated else ("mitigated" if touched else "fresh")
        age = n - 1 - i
        confidence = 55.0 + min(25.0, body / a * 20.0)
        confidence += min(10.0, (vol_ratio or 1.0) * 4.0)
        confidence -= min(25.0, age / 25.0)
        if status == "fresh":
            confidence += 8.0
        elif status == "invalidated":
            confidence -= 30.0
        confidence = round(_clamp(confidence, 0.0, 100.0), 1)
        if confidence < min_confidence:
            continue
        if direction == "bullish":
            seq_bull += 1
            zone_id = f"OB-B-{seq_bull}"
        else:
            seq_bear += 1
            zone_id = f"OB-S-{seq_bear}"
        zones.append({
            "id": zone_id,
            "kind": "order_block",
            "direction": direction,
            "top": round(top, 2),
            "bottom": round(bottom, 2),
            "mid": round((top + bottom) / 2.0, 2),
            "height": round(height, 2),
            "origin_index": i - 1,
            "origin_time": prev["time"],
            "confirmed_index": i,
            "confirmed_time": candles[i]["time"],
            "start_time": prev["time"],
            "end_time": candles[-1]["time"] if n else None,
            "status": status,
            "fill_pct": round(fill_pct, 1),
            "retests": retests,
            "age_bars": age,
            "displacement_atr": round(body / a, 2),
            "volume_ratio": vol_ratio,
            "confidence": confidence,
            "basis": "Last opposite candle before a displacement close beyond its range",
        })

    # Keep the newest non-overlapping zones; overlapping duplicates add noise.
    zones.sort(key=lambda z: z["confirmed_index"], reverse=True)
    kept: List[Dict[str, Any]] = []
    for z in zones:
        if any(
            k["direction"] == z["direction"]
            and _overlap_ratio(k, z) > 0.6
            for k in kept
        ):
            continue
        kept.append(z)
        if len(kept) >= max_zones * 2:
            break
    kept.sort(key=lambda z: z["confirmed_index"], reverse=True)
    active = [z for z in kept if z["status"] != "invalidated"]
    close = candles[-1]["close"] if candles else None
    bullish = sorted(
        [z for z in active if z["direction"] == "bullish"],
        key=lambda z: abs((close or z["top"]) - z["top"]),
    )[:3]
    bearish = sorted(
        [z for z in active if z["direction"] == "bearish"],
        key=lambda z: abs((close or z["bottom"]) - z["bottom"]),
    )[:3]
    return {
        "zones": kept[: max_zones * 2],
        "active_bullish": bullish,
        "active_bearish": bearish,
        "fresh": sum(1 for z in active if z["status"] == "fresh"),
        "mitigated": sum(1 for z in active if z["status"] == "mitigated"),
        "invalidated": sum(1 for z in kept if z["status"] == "invalidated"),
        "basis": "Displacement + last opposite candle; configurable ATR multiple",
    }


def _overlap_ratio(a: Dict[str, Any], b: Dict[str, Any]) -> float:
    top = min(a["top"], b["top"])
    bottom = max(a["bottom"], b["bottom"])
    if top <= bottom:
        return 0.0
    inter = top - bottom
    return inter / max(1e-9, min(a["height"], b["height"]))


# ---------------------------------------------------------------------------
# Fair value gaps
# ---------------------------------------------------------------------------

def detect_fvgs(
    candles: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    min_gap_atr = float(cfg["fvg_min_gap_atr"])
    max_zones = int(cfg["fvg_max_zones"])
    n = len(candles)
    zones: List[Dict[str, Any]] = []
    seq_bull = seq_bear = 0

    for i in range(2, n):
        a = atr[i] if atr[i] is not None else atr[i - 1]
        if not a or a <= 0:
            continue
        direction: Optional[str] = None
        top = bottom = 0.0
        if candles[i]["low"] > candles[i - 2]["high"]:
            bottom = candles[i - 2]["high"]
            top = candles[i]["low"]
            direction = "bullish"
        elif candles[i]["high"] < candles[i - 2]["low"]:
            bottom = candles[i]["high"]
            top = candles[i - 2]["low"]
            direction = "bearish"
        if direction is None:
            continue
        gap = top - bottom
        if gap < min_gap_atr * a:
            continue

        extreme = math.inf if direction == "bullish" else -math.inf
        touched = False
        invalidated = False
        retests = 0
        first_touch: Optional[int] = None
        for j in range(i + 1, n):
            cj = candles[j]
            if direction == "bullish":
                extreme = min(extreme, cj["low"])
                if cj["low"] <= top:
                    if first_touch is None:
                        first_touch = j
                    else:
                        retests += 1
                    touched = True
                if cj["close"] < bottom:
                    invalidated = True
                    break
            else:
                extreme = max(extreme, cj["high"])
                if cj["high"] >= bottom:
                    if first_touch is None:
                        first_touch = j
                    else:
                        retests += 1
                    touched = True
                if cj["close"] > top:
                    invalidated = True
                    break
        if direction == "bullish":
            fill_pct = _clamp((top - extreme) / gap) * 100.0 if extreme != math.inf else 0.0
        else:
            fill_pct = _clamp((extreme - bottom) / gap) * 100.0 if extreme != -math.inf else 0.0
        status = "invalidated" if invalidated else ("mitigated" if touched else "unmitigated")
        age = n - 1 - i
        confidence = round(_clamp(55.0 + min(30.0, gap / a * 50.0) - min(20.0, age / 30.0), 0.0, 100.0), 1)
        if direction == "bullish":
            seq_bull += 1
            zone_id = f"FVG-B-{seq_bull}"
        else:
            seq_bear += 1
            zone_id = f"FVG-S-{seq_bear}"
        zones.append({
            "id": zone_id,
            "kind": "fvg",
            "direction": direction,
            "top": round(top, 2),
            "bottom": round(bottom, 2),
            "mid": round((top + bottom) / 2.0, 2),
            "height": round(gap, 2),
            "origin_index": i - 2,
            "origin_time": candles[i - 2]["time"],
            "confirmed_index": i,
            "confirmed_time": candles[i]["time"],
            "start_time": candles[i - 2]["time"],
            "end_time": candles[-1]["time"] if n else None,
            "status": status,
            "fill_pct": round(fill_pct, 1),
            "retests": retests,
            "age_bars": age,
            "gap_atr": round(gap / a, 2),
            "confidence": confidence,
            "basis": "Three-candle imbalance: candle low above / high below candle two back",
        })

    zones.sort(key=lambda z: z["confirmed_index"], reverse=True)
    kept: List[Dict[str, Any]] = []
    for z in zones:
        if any(k["direction"] == z["direction"] and _overlap_ratio(k, z) > 0.6 for k in kept):
            continue
        kept.append(z)
        if len(kept) >= max_zones * 2:
            break
    active = [z for z in kept if z["status"] != "invalidated"]
    close = candles[-1]["close"] if candles else None
    bullish = sorted(
        [z for z in active if z["direction"] == "bullish"],
        key=lambda z: abs((close or z["top"]) - z["top"]),
    )[:3]
    bearish = sorted(
        [z for z in active if z["direction"] == "bearish"],
        key=lambda z: abs((close or z["bottom"]) - z["bottom"]),
    )[:3]
    return {
        "zones": kept[: max_zones * 2],
        "active_bullish": bullish,
        "active_bearish": bearish,
        "unmitigated": sum(1 for z in active if z["status"] == "unmitigated"),
        "mitigated": sum(1 for z in active if z["status"] == "mitigated"),
        "invalidated": sum(1 for z in kept if z["status"] == "invalidated"),
        "basis": "Three-candle imbalance; fill measured from subsequent penetration",
    }


# ---------------------------------------------------------------------------
# Liquidity (equal highs/lows + sweeps)
# ---------------------------------------------------------------------------

def detect_liquidity(
    candles: Sequence[Dict[str, Any]],
    swings: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    tol_atr = float(cfg["equal_tolerance_atr"])
    max_span = int(cfg["liquidity_max_span"])
    lookback = int(cfg["liquidity_lookback"])
    sweep_lookback = int(cfg["sweep_lookback"])
    n = len(candles)
    if not n:
        return {"pools": [], "sweeps": [], "basis": "Equal highs/lows + wick-close sweeps"}

    def cluster(kind: str) -> List[Dict[str, Any]]:
        pools: List[Dict[str, Any]] = []
        subset = [s for s in swings if s["kind"] == kind and s["index"] >= n - lookback]
        for s in subset:
            a = atr[s["index"]] if atr[s["index"]] is not None else atr[-1]
            tol = (a or 0.0) * tol_atr
            matched = None
            for pool in reversed(pools):
                if abs(s["price"] - pool["level"]) <= max(tol, 0.01) and s["index"] - pool["last_index"] <= max_span:
                    matched = pool
                    break
            if matched is None:
                pools.append({
                    "level": s["price"],
                    "touches": [s],
                    "last_index": s["index"],
                })
            else:
                matched["touches"].append(s)
                matched["level"] = sum(t["price"] for t in matched["touches"]) / len(matched["touches"])
                matched["last_index"] = s["index"]
        out = []
        for idx, pool in enumerate(pools, 1):
            if len(pool["touches"]) < 2:
                continue
            out.append({
                "id": idx,
                "level": round(pool["level"], 2),
                "touches": [
                    {"index": t["index"], "time": t["time"], "price": t["price"], "label": t.get("label")}
                    for t in pool["touches"]
                ],
                "last_index": pool["last_index"],
                "last_time": pool["touches"][-1]["time"],
            })
        return out

    highs = cluster("high")
    lows = cluster("low")
    pools: List[Dict[str, Any]] = []
    sweeps: List[Dict[str, Any]] = []
    for side, items in (("buy-side", highs), ("sell-side", lows)):
        for pool in items:
            a = atr[-1] or 0.0
            tol = max((a or 0.0) * tol_atr, 0.01)
            swept_index: Optional[int] = None
            sweep_direction: Optional[str] = None
            sweep_price: Optional[float] = None
            start = max(pool["last_index"] + 1, n - sweep_lookback)
            for j in range(start, n):
                c = candles[j]
                if side == "buy-side":
                    if c["high"] > pool["level"] + tol and c["close"] < pool["level"]:
                        swept_index = j
                        sweep_direction = "bearish"
                        sweep_price = c["close"]
                else:
                    if c["low"] < pool["level"] - tol and c["close"] > pool["level"]:
                        swept_index = j
                        sweep_direction = "bullish"
                        sweep_price = c["close"]
            row = {
                "id": f"LIQ-{'BS' if side == 'buy-side' else 'SS'}-{pool['id']}",
                "side": side,
                "level": pool["level"],
                "touches": pool["touches"],
                "touch_count": len(pool["touches"]),
                "last_time": pool["last_time"],
                "status": "swept" if swept_index is not None else "intact",
                "distance_atr": round(abs(candles[-1]["close"] - pool["level"]) / a, 2) if a else None,
                "basis": "Two or more swing pivots within the equal-level tolerance",
            }
            if swept_index is not None and sweep_direction is not None:
                row["swept_time"] = candles[swept_index]["time"]
                row["swept_index"] = swept_index
                row["sweep_direction"] = sweep_direction
                sweeps.append({
                    "bar_index": swept_index,
                    "time": candles[swept_index]["time"],
                    "side": side,
                    "direction": sweep_direction,
                    "level": pool["level"],
                    "price": round(sweep_price or candles[swept_index]["close"], 2),
                    "label": f"{'Buy' if side == 'buy-side' else 'Sell'}-side sweep {'↓' if sweep_direction == 'bearish' else '↑'}",
                    "age_bars": n - 1 - swept_index,
                    "basis": "Wick beyond equal highs/lows, close back inside (stop-run rejection)",
                })
            pools.append(row)

    pools.sort(key=lambda p: p.get("touch_count", 0), reverse=True)
    sweeps.sort(key=lambda s: s["bar_index"], reverse=True)
    return {
        "pools": pools[:8],
        "sweeps": sweeps[:6],
        "equal_highs": [p for p in pools if p["side"] == "buy-side"][:3],
        "equal_lows": [p for p in pools if p["side"] == "sell-side"][:3],
        "intact": sum(1 for p in pools if p["status"] == "intact"),
        "swept": sum(1 for p in pools if p["status"] == "swept"),
        "basis": "Equal highs/lows within ATR tolerance; sweep = wick through, close back",
    }


# ---------------------------------------------------------------------------
# Fibonacci
# ---------------------------------------------------------------------------

def fibonacci_levels(
    candles: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    lookback = int(cfg["fib_lookback"])
    ratios = tuple(cfg["fib_ratios"])
    proximity = float(cfg["fib_proximity_atr"])
    if not candles:
        return {"ok": False, "levels": [], "nearest": None, "basis": "Swing range retracement/extension"}
    window = candles[-min(len(candles), lookback):]
    highs = [c["high"] for c in window]
    lows = [c["low"] for c in window]
    high = max(highs)
    low = min(lows)
    if high <= low:
        return {"ok": False, "levels": [], "nearest": None, "basis": "Flat swing range"}
    high_index = len(window) - 1 - highs[::-1].index(high)
    low_index = len(window) - 1 - lows[::-1].index(low)
    direction = "up" if high_index > low_index else "down"
    span = high - low
    close = candles[-1]["close"]
    a = atr[-1] or 0.0
    levels: List[Dict[str, Any]] = []
    for ratio in ratios:
        if ratio <= 1.0:
            price = high - span * ratio if direction == "up" else low + span * ratio
            kind = "retracement"
        else:
            price = high + span * (ratio - 1.0) if direction == "up" else low - span * (ratio - 1.0)
            kind = "extension"
        levels.append({
            "ratio": ratio,
            "label": f"{ratio * 100:.1f}%",
            "kind": kind,
            "price": round(price, 2),
        })
    nearest = min(levels, key=lambda lv: abs(lv["price"] - close)) if levels else None
    if nearest:
        nearest = dict(nearest)
        nearest["distance"] = round(abs(nearest["price"] - close), 2)
        nearest["distance_atr"] = round(abs(nearest["price"] - close) / a, 2) if a else None
    position_pct = round((close - low) / span * 100.0, 1)
    if direction == "up":
        bias = "bullish" if close >= (high - span * 0.5) else "bearish"
    else:
        bias = "bearish" if close <= (low + span * 0.5) else "bullish"
    near_level = bool(nearest and a and abs(nearest["price"] - close) <= proximity * a)
    return {
        "ok": True,
        "direction": direction,
        "swing_high": round(high, 2),
        "swing_low": round(low, 2),
        "swing_high_time": window[high_index]["time"],
        "swing_low_time": window[low_index]["time"],
        "position_pct": position_pct,
        "levels": levels,
        "nearest": nearest,
        "near_level": near_level,
        "proximity_atr": proximity,
        "bias": bias,
        "basis": "High/low of the configurable lookback; retracement and extension ratios",
    }


# ---------------------------------------------------------------------------
# Trend intelligence
# ---------------------------------------------------------------------------

def trend_snapshot(
    candles: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    adx: Dict[str, List[Optional[float]]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    n = len(candles)
    if not n:
        return {"direction": "neutral", "label": "Neutral", "score": 0, "strength": 0,
                "overlays": {"ema20": [], "ema50": []}, "alignment": [], "warnings": []}
    closes = [c["close"] for c in candles]
    ema_fast = pa.ema_series(closes, int(cfg["ema_fast"]))
    ema_slow = pa.ema_series(closes, int(cfg["ema_slow"]))
    ema_trend = pa.ema_series(closes, int(cfg["ema_trend"]))
    rsi = pa.rsi_series(closes, int(cfg["rsi_period"]))
    macd = pa.macd_series(closes)
    close = closes[-1]
    ef, es, et = ema_fast[-1], ema_slow[-1], ema_trend[-1]
    rsi_last = rsi[-1] if rsi else None
    hist = macd["histogram"][-1] if macd.get("histogram") else None
    hist_prev = macd["histogram"][-2] if len(macd.get("histogram") or []) > 1 else None
    adx_last = adx["adx"][-1] if adx.get("adx") else None

    slope_pct = None
    if len(ema_fast) > 6 and ema_fast[-1] is not None and ema_fast[-6]:
        slope_pct = (ema_fast[-1] - ema_fast[-6]) / ema_fast[-6] * 100.0

    bull = bear = 0.0
    total = 0.0
    alignment: List[str] = []

    def vote(bull_cond: bool, bear_cond: bool, weight: float, bull_text: str, bear_text: str) -> None:
        nonlocal bull, bear, total
        total += weight
        if bull_cond:
            bull += weight
            alignment.append(bull_text)
        elif bear_cond:
            bear += weight
            alignment.append(bear_text)

    if ef is not None:
        vote(close > ef, close < ef, 15, "Price above EMA20", "Price below EMA20")
    if es is not None:
        vote(close > es, close < es, 15, "Price above EMA50", "Price below EMA50")
    if ef is not None and es is not None:
        vote(ef > es, ef < es, 15, "EMA20 above EMA50", "EMA20 below EMA50")
    if es is not None and et is not None:
        vote(es > et, es < et, 10, "EMA50 above EMA200", "EMA50 below EMA200")
    if slope_pct is not None:
        vote(slope_pct > 0, slope_pct < 0, 10, "EMA20 rising", "EMA20 falling")
    if hist is not None:
        vote(hist > 0, hist < 0, 10, "MACD histogram positive", "MACD histogram negative")
    if rsi_last is not None:
        vote(rsi_last >= 55, rsi_last <= 45, 10, f"RSI {rsi_last:.1f} bullish", f"RSI {rsi_last:.1f} bearish")

    net = bull - bear
    score = round((net / total * 100.0) if total else 0.0, 1)
    if score >= 15:
        direction = "bullish"
        label = "Bullish"
    elif score <= -15:
        direction = "bearish"
        label = "Bearish"
    else:
        direction = "neutral"
        label = "Sideways"
    strength = round(abs(net) / total * 100.0, 1) if total else 0.0

    if rsi_last is None:
        momentum_label = "Unavailable"
        momentum_score = 0
    else:
        momentum_score = 0.0
        if rsi_last >= 60:
            momentum_score += 1.0
        elif rsi_last >= 55:
            momentum_score += 0.5
        elif rsi_last <= 40:
            momentum_score -= 1.0
        elif rsi_last <= 45:
            momentum_score -= 0.5
        if hist is not None and hist_prev is not None:
            if hist > 0 and hist >= hist_prev:
                momentum_score += 1.0
            elif hist < 0 and hist <= hist_prev:
                momentum_score -= 1.0
        if momentum_score >= 1.2:
            momentum_label = "Strong Bullish"
        elif momentum_score >= 0.3:
            momentum_label = "Bullish"
        elif momentum_score <= -1.2:
            momentum_label = "Strong Bearish"
        elif momentum_score <= -0.3:
            momentum_label = "Bearish"
        else:
            momentum_label = "Neutral"
        momentum_score = round(momentum_score, 2)

    vol_avg = _avg_volume(candles, 20)
    volume_ratio = None
    if vol_avg[-1] and vol_avg[-1] > 0:
        volume_ratio = round((candles[-1].get("volume") or 0.0) / vol_avg[-1], 2)
    last_bull = candles[-1]["close"] >= candles[-1]["open"]
    volume_confirmation = bool(volume_ratio and volume_ratio >= 1.2 and (
        (direction == "bullish" and last_bull) or (direction == "bearish" and not last_bull)
    ))

    a = atr[-1]
    atr_pct = round(a / close * 100.0, 3) if a and close else None
    atr_pct_rank = _percentile_rank([v / c["close"] * 100.0 if v and c["close"] else None for v, c in zip(atr, candles)], atr_pct)
    if atr_pct_rank is None:
        volatility = "Unavailable"
    elif atr_pct_rank >= 75:
        volatility = "High"
    elif atr_pct_rank <= 25:
        volatility = "Low"
    else:
        volatility = "Normal"

    if adx_last is None:
        adx_label = "Unavailable"
    elif adx_last >= 30:
        adx_label = "Strong"
    elif adx_last >= 20:
        adx_label = "Moderate"
    else:
        adx_label = "Weak"

    warnings: List[str] = []
    if rsi_last is not None and rsi_last >= 75:
        warnings.append("RSI overbought — continuation risk is elevated")
    if rsi_last is not None and rsi_last <= 25:
        warnings.append("RSI oversold — bounce risk is elevated")
    if a and ef is not None and abs(close - ef) > 2.5 * a:
        warnings.append("Price is extended more than 2.5 ATR from EMA20")
    if adx_last is not None and adx_last < 20:
        warnings.append("ADX below 20 — range/choppy conditions")
    if atr_pct_rank is not None and atr_pct_rank >= 85:
        warnings.append("Volatility is in the top 15% of the lookback")
    if direction == "neutral":
        warnings.append("EMA/MACD/RSI are not aligned — no directional edge")

    return {
        "direction": direction,
        "label": label,
        "score": score,
        "strength": strength,
        "alignment": alignment,
        "warnings": warnings,
        "momentum": momentum_label,
        "momentum_score": momentum_score,
        "rsi": rsi_last,
        "macd_histogram": hist,
        "macd_histogram_prev": hist_prev,
        "adx": adx_last,
        "adx_label": adx_label,
        "plus_di": adx["plus_di"][-1] if adx.get("plus_di") else None,
        "minus_di": adx["minus_di"][-1] if adx.get("minus_di") else None,
        "ema20": ef,
        "ema50": es,
        "ema200": et,
        "ema20_slope_pct": round(slope_pct, 3) if slope_pct is not None else None,
        "atr": a,
        "atr_pct": atr_pct,
        "atr_percentile": atr_pct_rank,
        "volatility": volatility,
        "volume_ratio": volume_ratio,
        "volume_confirmation": volume_confirmation,
        "cloud": {
            "state": direction,
            "label": label,
            "bullish_cloud": direction == "bullish",
            "bearish_cloud": direction == "bearish",
            "neutral_cloud": direction == "neutral",
        },
        "overlays": {
            "ema20": ema_fast,
            "ema50": ema_slow,
        },
        "basis": "EMA alignment + slope + RSI + MACD + ADX + volume confirmation",
    }


# ---------------------------------------------------------------------------
# Levels (support / resistance)
# ---------------------------------------------------------------------------

def _levels_snapshot(
    candles: Sequence[Dict[str, Any]],
    atr: Sequence[Optional[float]],
    structure: Dict[str, Any],
    obs: Dict[str, Any],
    fvgs: Dict[str, Any],
    fib: Dict[str, Any],
) -> Dict[str, Any]:
    if not candles:
        return {"support": [], "resistance": [], "nearest_support": None, "nearest_resistance": None}
    close = candles[-1]["close"]
    a = atr[-1] or 0.0
    candidates: List[Dict[str, Any]] = []

    for z in obs.get("active_bullish") or []:
        candidates.append({"price": z["top"], "source": f"Bullish OB {z['id']}", "kind": "order_block", "strength": z["confidence"]})
    for z in obs.get("active_bearish") or []:
        candidates.append({"price": z["bottom"], "source": f"Bearish OB {z['id']}", "kind": "order_block", "strength": z["confidence"]})
    for z in fvgs.get("active_bullish") or []:
        candidates.append({"price": z["bottom"], "source": f"Bullish FVG {z['id']}", "kind": "fvg", "strength": z["confidence"]})
    for z in fvgs.get("active_bearish") or []:
        candidates.append({"price": z["top"], "source": f"Bearish FVG {z['id']}", "kind": "fvg", "strength": z["confidence"]})
    if structure.get("last_low"):
        candidates.append({"price": structure["last_low"]["price"], "source": f"Swing low ({structure['last_low'].get('label') or 'L'})", "kind": "swing", "strength": 60})
    if structure.get("last_high"):
        candidates.append({"price": structure["last_high"]["price"], "source": f"Swing high ({structure['last_high'].get('label') or 'H'})", "kind": "swing", "strength": 60})
    for lv in fib.get("levels") or []:
        candidates.append({"price": lv["price"], "source": f"Fib {lv['label']} {lv['kind']}", "kind": "fibonacci", "strength": 50})

    def enrich(row: Dict[str, Any]) -> Dict[str, Any]:
        out = dict(row)
        out["distance"] = round(abs(out["price"] - close), 2)
        out["distance_atr"] = round(abs(out["price"] - close) / a, 2) if a else None
        return out

    support = sorted([enrich(c) for c in candidates if c["price"] <= close], key=lambda c: c["price"], reverse=True)
    resistance = sorted([enrich(c) for c in candidates if c["price"] > close], key=lambda c: c["price"])
    return {
        "support": support[:6],
        "resistance": resistance[:6],
        "nearest_support": support[0] if support else None,
        "nearest_resistance": resistance[0] if resistance else None,
    }


# ---------------------------------------------------------------------------
# Confluence
# ---------------------------------------------------------------------------

def _component(key: str, label: str, weight: float, bull: float, bear: float, detail: str) -> Dict[str, Any]:
    return {
        "key": key,
        "label": label,
        "weight": weight,
        "bull": round(_clamp(bull / weight) * weight if weight else 0.0, 1),
        "bear": round(_clamp(bear / weight) * weight if weight else 0.0, 1),
        "detail": detail,
    }


def score_confluence(
    analysis: Dict[str, Any],
    mtf: Optional[Dict[str, Any]] = None,
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    weights = dict(cfg["weights"])
    components: List[Dict[str, Any]] = []
    trend = analysis.get("trend") or {}
    structure = analysis.get("structure") or {}
    obs = analysis.get("order_blocks") or {}
    fvgs = analysis.get("fvg") or {}
    liquidity = analysis.get("liquidity") or {}
    fib = analysis.get("fibonacci") or {}
    levels = analysis.get("levels") or {}
    atr = trend.get("atr") or 0.0
    close = analysis.get("close")

    # Trend ---------------------------------------------------------------
    t_strength = (trend.get("strength") or 0.0) / 100.0
    t_dir = trend.get("direction")
    components.append(_component(
        "trend", "Trend", weights["trend"],
        t_strength if t_dir == "bullish" else 0.0,
        t_strength if t_dir == "bearish" else 0.0,
        f"{trend.get('label', 'Neutral')} · {trend.get('strength', 0)}% strength",
    ))

    # Structure -----------------------------------------------------------
    s_dir = structure.get("trend")
    latest_event = (structure.get("events") or [None])[-1]
    s_bull = s_bear = 0.0
    if s_dir == "bullish":
        s_bull += 0.75
    elif s_dir == "bearish":
        s_bear += 0.75
    if latest_event and latest_event.get("age_bars", 99) <= 10:
        if latest_event.get("direction") == "bullish":
            s_bull += 0.25
        elif latest_event.get("direction") == "bearish":
            s_bear += 0.25
    components.append(_component(
        "structure", "Market structure", weights["structure"], s_bull, s_bear,
        structure.get("summary", "Neutral"),
    ))

    # Order block proximity ----------------------------------------------
    ob_bull = ob_bear = 0.0
    ob_detail = "No active order block near price"
    for z in obs.get("active_bullish") or []:
        if close is None:
            continue
        dist = max(0.0, close - z["top"])
        if atr and dist <= atr * 0.9:
            ob_bull = max(ob_bull, 1.0 - dist / (atr * 0.9))
            ob_detail = f"Price above bullish OB {z['id']}"
    for z in obs.get("active_bearish") or []:
        if close is None:
            continue
        dist = max(0.0, z["bottom"] - close)
        if atr and dist <= atr * 0.9:
            ob_bear = max(ob_bear, 1.0 - dist / (atr * 0.9))
            ob_detail = f"Price below bearish OB {z['id']}"
    components.append(_component("order_block", "Order block proximity", weights["order_block"], ob_bull, ob_bear, ob_detail))

    # FVG -----------------------------------------------------------------
    fvg_bull = fvg_bear = 0.0
    fvg_detail = "No active FVG near price"
    for z in fvgs.get("active_bullish") or []:
        if close is None:
            continue
        dist = max(0.0, close - z["top"])
        if atr and dist <= atr * 1.2:
            fvg_bull = max(fvg_bull, 1.0 - dist / (atr * 1.2))
            fvg_detail = f"Bullish FVG {z['id']} below price"
    for z in fvgs.get("active_bearish") or []:
        if close is None:
            continue
        dist = max(0.0, z["bottom"] - close)
        if atr and dist <= atr * 1.2:
            fvg_bear = max(fvg_bear, 1.0 - dist / (atr * 1.2))
            fvg_detail = f"Bearish FVG {z['id']} above price"
    components.append(_component("fvg", "Fair value gap", weights["fvg"], fvg_bull, fvg_bear, fvg_detail))

    # Liquidity ------------------------------------------------------------
    liq_bull = liq_bear = 0.0
    liq_detail = "No recent sweep"
    sweep = (liquidity.get("sweeps") or [None])[0]
    if sweep and sweep.get("age_bars", 99) <= 12:
        if sweep.get("direction") == "bullish":
            liq_bull = 1.0
            liq_detail = "Sell-side liquidity swept, close reclaimed"
        else:
            liq_bear = 1.0
            liq_detail = "Buy-side liquidity swept, close rejected"
    else:
        for pool in liquidity.get("pools") or []:
            if atr and pool.get("distance_atr") is not None and pool["distance_atr"] <= 0.6:
                if pool["side"] == "sell-side":
                    liq_bull = max(liq_bull, 0.35)
                    liq_detail = "Price near intact sell-side liquidity"
                else:
                    liq_bear = max(liq_bear, 0.35)
                    liq_detail = "Price near intact buy-side liquidity"
    components.append(_component("liquidity", "Liquidity", weights["liquidity"], liq_bull, liq_bear, liq_detail))

    # Fibonacci ------------------------------------------------------------
    fib_bull = fib_bear = 0.0
    fib_detail = "Price away from the nearest Fib level"
    if fib.get("near_level") and fib.get("nearest"):
        if fib.get("bias") == "bullish":
            fib_bull = 1.0
        elif fib.get("bias") == "bearish":
            fib_bear = 1.0
        fib_detail = f"Near {fib['nearest']['label']} ({fib['nearest']['kind']}) · {fib['direction']} leg"
    components.append(_component("fibonacci", "Fibonacci confluence", weights["fibonacci"], fib_bull, fib_bear, fib_detail))

    # Volume ---------------------------------------------------------------
    vol_bull = vol_bear = 0.0
    vol_detail = "Volume confirmation absent"
    if trend.get("volume_confirmation"):
        last = analysis.get("last_candle") or {}
        if last.get("close", 0) >= last.get("open", 0):
            vol_bull = 1.0
        else:
            vol_bear = 1.0
        vol_detail = f"Volume {trend.get('volume_ratio')}× 20-bar average"
    components.append(_component("volume", "Volume", weights["volume"], vol_bull, vol_bear, vol_detail))

    # Momentum -------------------------------------------------------------
    m_score = trend.get("momentum_score") or 0.0
    m_bull = max(0.0, m_score / 2.0)
    m_bear = max(0.0, -m_score / 2.0)
    components.append(_component("momentum", "Momentum", weights["momentum"], m_bull, m_bear, trend.get("momentum", "Neutral")))

    # Multi-timeframe ------------------------------------------------------
    mtf_bull = mtf_bear = 0.0
    mtf_detail = "MTF data unavailable"
    if mtf:
        rows = mtf.get("rows") or []
        valid = [r for r in rows if r.get("trend")]
        bull = sum(1 for r in valid if r["trend"] == "Bullish")
        bear = sum(1 for r in valid if r["trend"] == "Bearish")
        if valid:
            mtf_bull = bull / len(valid)
            mtf_bear = bear / len(valid)
            mtf_detail = f"{bull} bullish / {bear} bearish across {len(valid)} timeframes"
    components.append(_component("mtf", "Multi-timeframe alignment", weights["mtf"], mtf_bull, mtf_bear, mtf_detail))

    bull_score = round(sum(c["bull"] for c in components), 1)
    bear_score = round(sum(c["bear"] for c in components), 1)
    net = round(bull_score - bear_score, 1)
    if net >= 15:
        verdict = "Bullish"
        tone = "bullish"
    elif net <= -15:
        verdict = "Bearish"
        tone = "bearish"
    else:
        verdict = "Neutral"
        tone = "neutral"
    contributing = [c["label"] for c in components if max(c["bull"], c["bear"]) >= c["weight"] * 0.55]
    conflicting = [c["label"] for c in components if c["bull"] >= c["weight"] * 0.3 and c["bear"] >= c["weight"] * 0.3]
    missing = [c["label"] for c in components if max(c["bull"], c["bear"]) < c["weight"] * 0.3]
    age_candidates = []
    for e in (structure.get("events") or [])[-1:]:
        age_candidates.append(e.get("age_bars"))
    for s in (liquidity.get("sweeps") or [])[:1]:
        age_candidates.append(s.get("age_bars"))
    for z in (obs.get("zones") or [])[:3] + (fvgs.get("zones") or [])[:3]:
        age_candidates.append(z.get("age_bars"))
    age = min([a for a in age_candidates if a is not None], default=None)
    if age is None:
        freshness = "No recent event"
    elif age <= 3:
        freshness = "Fresh (≤3 bars)"
    elif age <= 10:
        freshness = "Recent (≤10 bars)"
    else:
        freshness = f"Stale ({age} bars)"
    confidence = 0.0 if (bull_score == 0 and bear_score == 0) else _clamp(
        45.0 + abs(net) * 0.55 + (8.0 if not conflicting else -10.0) + (5.0 if mtf else 0.0),
        0.0, 100.0,
    )
    return {
        "bull_score": bull_score,
        "bear_score": bear_score,
        "net_score": net,
        "max_score": 100.0,
        "verdict": verdict,
        "tone": tone,
        "confidence": round(confidence, 1),
        "components": components,
        "supporting": contributing,
        "conflicting": conflicting,
        "missing": missing,
        "freshness": freshness,
        "freshness_bars": age,
        "limitations": [
            "Scores are confluence heuristics, not a probability of profit.",
            "A high score can still fail; always define a stop and position size.",
            "The last candle of a live session is still forming and may change.",
        ],
        "basis": "Weighted multi-factor confluence; weights are configurable",
    }


# ---------------------------------------------------------------------------
# Main analysis
# ---------------------------------------------------------------------------

def analyze(
    candles: Sequence[Dict[str, Any]],
    interval: str = "5minute",
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    candles = normalize_candles(candles)
    n = len(candles)
    if n < 20:
        return {
            "ok": False,
            "error": f"At least 20 candles are required for SMC analysis (received {n})",
            "interval": interval,
            "candle_count": n,
        }
    closes = [c["close"] for c in candles]
    atr = atr_series(candles, int(cfg["atr_period"]))
    adx = adx_series(candles, int(cfg["adx_period"]))
    swings = find_swings(candles, int(cfg["pivot_strength"]))
    structure = market_structure(candles, swings)
    ob = detect_order_blocks(candles, atr, cfg)
    fvg = detect_fvgs(candles, atr, cfg)
    liquidity = detect_liquidity(candles, swings, atr, cfg)
    fib = fibonacci_levels(candles, atr, cfg)
    trend = trend_snapshot(candles, atr, adx, cfg)
    levels = _levels_snapshot(candles, atr, structure, ob, fvg, fib)
    analysis: Dict[str, Any] = {
        "ok": True,
        "interval": interval,
        "interval_label": INTERVAL_LABELS.get(interval, interval),
        "candle_count": n,
        "close": round(closes[-1], 2),
        "last_candle": dict(candles[-1]),
        "first_time": candles[0]["time"],
        "last_time": candles[-1]["time"],
        "structure": structure,
        "order_blocks": ob,
        "fvg": fvg,
        "liquidity": liquidity,
        "fibonacci": fib,
        "trend": trend,
        "levels": levels,
        "notes": [],
    }
    analysis["confluence"] = score_confluence(analysis, None, cfg)
    return analysis


# ---------------------------------------------------------------------------
# Multi-timeframe scanner
# ---------------------------------------------------------------------------

def _smc_label(a: Dict[str, Any]) -> str:
    trend = (a.get("trend") or {}).get("direction")
    obs = a.get("order_blocks") or {}
    fvgs = a.get("fvg") or {}
    liquidity = a.get("liquidity") or {}
    if trend == "bullish" and obs.get("active_bullish"):
        return "Bullish OB"
    if trend == "bearish" and obs.get("active_bearish"):
        return "Bearish OB"
    if trend == "bullish" and fvgs.get("active_bullish"):
        return "Bullish FVG"
    if trend == "bearish" and fvgs.get("active_bearish"):
        return "Bearish FVG"
    sweep = (liquidity.get("sweeps") or [None])[0]
    if sweep:
        return f"{sweep['side'].title()} sweep"
    return "—"


def multi_timeframe(
    snapshots: Dict[str, Dict[str, Any]],
    primary_direction: str,
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    rows: List[Dict[str, Any]] = []
    for interval, label in TIMEFRAMES:
        snap = snapshots.get(interval) or {}
        if not snap.get("ok"):
            rows.append({
                "interval": interval,
                "timeframe": label,
                "trend": None,
                "structure": "Unavailable",
                "smc": "—",
                "momentum": "—",
                "status": "Unavailable",
                "error": snap.get("error") or "No candles",
            })
            continue
        a = analyze(snap.get("candles") or [], interval, config)
        if not a.get("ok"):
            rows.append({
                "interval": interval,
                "timeframe": label,
                "trend": None,
                "structure": "Insufficient history",
                "smc": "—",
                "momentum": "—",
                "status": "Unavailable",
                "error": a.get("error"),
            })
            continue
        t = a["trend"]["direction"]
        trend_label = {"bullish": "Bullish", "bearish": "Bearish", "neutral": "Neutral"}.get(t, "Neutral")
        if primary_direction == "neutral" or t == "neutral":
            status = "Neutral"
        elif t == primary_direction:
            status = "Confirming"
        else:
            status = "Conflicting"
        rows.append({
            "interval": interval,
            "timeframe": label,
            "trend": trend_label,
            "trend_score": a["trend"].get("score"),
            "structure": a["structure"].get("summary"),
            "smc": _smc_label(a),
            "momentum": a["trend"].get("momentum"),
            "status": status,
            "close": a.get("close"),
            "as_of": snap.get("as_of"),
            "source": snap.get("source"),
            "data_mode": snap.get("data_mode"),
            "session": snap.get("session"),
        })
    valid = [r for r in rows if r.get("trend") in ("Bullish", "Bearish")]
    bull = sum(1 for r in valid if r["trend"] == "Bullish")
    bear = sum(1 for r in valid if r["trend"] == "Bearish")
    if not valid:
        dominant = "Neutral"
        alignment_score = 0
    else:
        alignment_score = round((bull - bear) / len(valid) * 100.0, 1)
        dominant = "Bullish" if alignment_score >= 20 else "Bearish" if alignment_score <= -20 else "Mixed"
    return {
        "rows": rows,
        "bull_count": bull,
        "bear_count": bear,
        "valid_count": len(valid),
        "alignment_score": alignment_score,
        "dominant": dominant,
        "basis": "Independent trend/structure/SMC read per timeframe; no forced agreement",
    }


# ---------------------------------------------------------------------------
# Public snapshot builder
# ---------------------------------------------------------------------------

def _markers(analysis: Dict[str, Any], candles: Sequence[Dict[str, Any]], limit: int = 8) -> List[Dict[str, Any]]:
    events = list((analysis.get("structure") or {}).get("events") or [])
    sweeps = list((analysis.get("liquidity") or {}).get("sweeps") or [])
    rows: List[Dict[str, Any]] = []
    for e in events:
        rows.append({
            "time": e["time"],
            "position": "belowBar" if e["direction"] == "bullish" else "aboveBar",
            "color": "#10B981" if e["direction"] == "bullish" else "#EF4444",
            "shape": "arrowUp" if e["direction"] == "bullish" else "arrowDown",
            "text": e["label"],
            "kind": e["kind"],
            "bar_index": e["bar_index"],
        })
    for s in sweeps:
        rows.append({
            "time": s["time"],
            "position": "belowBar" if s["direction"] == "bullish" else "aboveBar",
            "color": "#F59E0B" if s["direction"] == "bullish" else "#A78BFA",
            "shape": "circle",
            "text": "Sweep",
            "kind": "sweep",
            "bar_index": s["bar_index"],
        })
    rows.sort(key=lambda r: r["time"])
    return rows[-limit:]


def build_toolkit(
    ticker: str,
    primary_snapshot: Dict[str, Any],
    timeframe_snapshots: Dict[str, Dict[str, Any]],
    config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(config or {})
    primary_candles = normalize_candles(primary_snapshot.get("candles") or [])
    if not primary_snapshot.get("ok"):
        return {
            "ok": False,
            "ticker": ticker.upper(),
            "error": primary_snapshot.get("error") or "Chart data unavailable",
            "source": primary_snapshot.get("source"),
            "as_of": primary_snapshot.get("as_of"),
        }
    analysis = analyze(primary_candles, primary_snapshot.get("interval") or "5minute", cfg)
    if not analysis.get("ok"):
        return {
            "ok": False,
            "ticker": ticker.upper(),
            "error": analysis.get("error"),
            "interval": primary_snapshot.get("interval"),
            "source": primary_snapshot.get("source"),
            "as_of": primary_snapshot.get("as_of"),
        }
    mtf = multi_timeframe(timeframe_snapshots, analysis["trend"]["direction"], cfg)
    analysis["confluence"] = score_confluence(analysis, mtf, cfg)
    analysis["mtf"] = mtf
    analysis["ok"] = True
    analysis["ticker"] = ticker.upper()
    analysis["candles"] = primary_candles
    analysis["markers"] = _markers(analysis, primary_candles)
    analysis["source"] = primary_snapshot.get("source") or "Kite Connect historical"
    analysis["as_of"] = primary_snapshot.get("as_of")
    analysis["session"] = primary_snapshot.get("session")
    analysis["is_previous_session"] = bool(primary_snapshot.get("is_previous_session"))
    analysis["data_mode"] = primary_snapshot.get("data_mode") or "historical"
    analysis["engine_version"] = ENGINE_VERSION
    analysis["timeframes"] = [{"interval": k, "label": v} for k, v in TIMEFRAMES]
    if analysis["data_mode"] == "live" and primary_candles:
        for e in analysis["structure"]["events"]:
            if e.get("bar_index") == len(primary_candles) - 1:
                e["developing"] = True
        analysis["notes"].append(
            "The most recent live candle is still forming; signals on it are provisional until the close."
        )
    return analysis
