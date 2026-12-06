"""Deterministic tests for the Advanced Trader Toolkit engine.

No network or broker session is used.  The tests verify pivot confirmation
(no look-ahead), structure events, order blocks, FVGs, liquidity sweeps,
Fibonacci levels, trend scoring, confluence and the MTF snapshot builder.
"""

import datetime
import math

import pytest

import trader_toolkit as tt


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def candles_from_closes(closes, start=None, volume=1000, pad=0.5):
    start = start or int(datetime.datetime(2026, 12, 1, 9, 15).timestamp())
    rows = []
    for i, close in enumerate(closes):
        rows.append({
            "time": start + i * 300,
            "open": round(close, 2),
            "high": round(close + pad, 2),
            "low": round(close - pad, 2),
            "close": round(close, 2),
            "volume": volume + i * 10,
        })
    return rows


def flat_candles(n=40, price=100.0, pad=0.5):
    return [{
        "time": int(datetime.datetime(2026, 12, 1, 9, 15).timestamp()) + i * 300,
        "open": price,
        "high": price + pad,
        "low": price - pad,
        "close": price,
        "volume": 1000,
    } for i in range(n)]


# ---------------------------------------------------------------------------
# Normalisation / swings
# ---------------------------------------------------------------------------

def test_normalize_rejects_bad_candles_and_dedupes():
    rows = [
        {"time": 3, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 10},
        {"time": 3, "open": 9, "high": 9, "low": 9, "close": 9, "volume": 1},
        {"time": 1, "open": 1, "high": 1, "low": 2, "close": 1, "volume": 1},  # high < low
        {"time": "x", "open": 1, "high": 2, "low": 1, "close": 1},
    ]
    out = tt.normalize_candles(rows)
    assert len(out) == 1
    assert out[0]["time"] == 3
    assert out[0]["open"] == 1


def test_swing_pivot_is_confirmed_only_after_right_bars():
    closes = [100, 101, 102, 103, 102, 101, 100, 99, 100, 101, 102, 103]
    candles = candles_from_closes(closes)
    swings = tt.find_swings(candles, strength=2)
    high = next(s for s in swings if s["index"] == 3)
    low = next(s for s in swings if s["index"] == 7)
    assert high["kind"] == "high"
    assert high["confirmed_index"] == 5
    assert high["confirmed_time"] == candles[5]["time"]
    assert low["confirmed_index"] == 9
    assert low["confirmed_index"] > low["index"]


def test_swing_labels_hh_hl_lh_ll():
    swings = [
        {"index": 2, "time": 2, "price": 100, "kind": "high", "confirmed_index": 4, "confirmed_time": 4},
        {"index": 5, "time": 5, "price": 95, "kind": "low", "confirmed_index": 7, "confirmed_time": 7},
        {"index": 8, "time": 8, "price": 105, "kind": "high", "confirmed_index": 10, "confirmed_time": 10},
        {"index": 11, "time": 11, "price": 99, "kind": "low", "confirmed_index": 13, "confirmed_time": 13},
        {"index": 14, "time": 14, "price": 103, "kind": "high", "confirmed_index": 16, "confirmed_time": 16},
        {"index": 17, "time": 17, "price": 90, "kind": "low", "confirmed_index": 19, "confirmed_time": 19},
    ]
    labels = tt.label_swings(swings)
    assert [s["label"] for s in labels] == ["H", "L", "HH", "HL", "LH", "LL"]


# ---------------------------------------------------------------------------
# Structure
# ---------------------------------------------------------------------------

def test_bullish_bos_after_confirmed_swing_high():
    closes = [100, 101, 102, 103, 102, 101, 100, 99, 100, 101, 102, 103,
              102, 101, 100, 101, 102, 103, 104, 105, 106, 107]
    candles = candles_from_closes(closes)
    swings = tt.find_swings(candles, strength=2)
    structure = tt.market_structure(candles, swings)
    events = [e for e in structure["events"] if e["direction"] == "bullish"]
    assert events, structure
    first = events[0]
    assert first["kind"] == "BOS"
    # The break cannot happen before the pivot is confirmed.
    pivot = next(s for s in swings if s["index"] == 3)
    assert first["bar_index"] >= pivot["confirmed_index"]
    assert structure["trend"] == "bullish"


def test_choch_when_direction_flips():
    closes = [100, 101, 102, 103, 102, 101, 100, 99, 100, 101, 102, 103,
              104, 103, 102, 101, 100, 99, 98, 97, 96, 95, 94, 93, 92]
    candles = candles_from_closes(closes, pad=0.4)
    swings = tt.find_swings(candles, strength=2)
    structure = tt.market_structure(candles, swings)
    # The initial high break is a BOS; the later low break must be a CHoCH.
    assert any(e["kind"] == "CHoCH" and e["direction"] == "bearish"
               for e in structure["events"]), structure


# ---------------------------------------------------------------------------
# Order blocks / FVG
# ---------------------------------------------------------------------------

def test_bullish_order_block_detected_and_tracked():
    candles = flat_candles(28, 100.0)
    # Bearish origin candle then a displacement candle.
    candles[25].update({"open": 100.2, "high": 100.4, "low": 99.0, "close": 99.3})
    candles[26].update({"open": 99.4, "high": 101.8, "low": 99.3, "close": 101.6})
    atr = tt.atr_series(candles, 14)
    obs = tt.detect_order_blocks(candles, atr)
    bullish = [z for z in obs["zones"] if z["direction"] == "bullish"]
    assert bullish, obs
    zone = next(z for z in bullish if z["origin_index"] == 25)
    assert zone["top"] == 100.4
    assert zone["bottom"] == 99.0
    assert zone["status"] in ("fresh", "mitigated", "invalidated")
    assert zone["basis"]


def test_fvg_requires_real_three_candle_gap():
    candles = flat_candles(30, 100.0)
    candles[25].update({"open": 100, "high": 100.5, "low": 99.5, "close": 100})
    candles[26].update({"open": 100.2, "high": 103.0, "low": 100.1, "close": 102.8})
    candles[27].update({"open": 102.5, "high": 104.0, "low": 102.0, "close": 103.5})
    atr = tt.atr_series(candles, 14)
    fvg = tt.detect_fvgs(candles, atr)
    bullish = [z for z in fvg["zones"] if z["direction"] == "bullish"]
    assert bullish, fvg
    zone = bullish[0]
    assert zone["bottom"] == 100.5
    assert zone["top"] == 102.0
    assert zone["height"] == pytest.approx(1.5)


def test_fvg_fill_percentage_is_bounded():
    candles = flat_candles(32, 100.0)
    candles[25].update({"open": 100, "high": 100.5, "low": 99.5, "close": 100})
    candles[26].update({"open": 100.2, "high": 103.0, "low": 100.1, "close": 102.8})
    candles[27].update({"open": 102.5, "high": 104.0, "low": 102.0, "close": 103.5})
    candles[28].update({"open": 103.0, "high": 103.2, "low": 101.0, "close": 101.5})
    atr = tt.atr_series(candles, 14)
    fvg = tt.detect_fvgs(candles, atr)
    zone = next(z for z in fvg["zones"] if z["direction"] == "bullish")
    assert 0 <= zone["fill_pct"] <= 100


# ---------------------------------------------------------------------------
# Liquidity / Fibonacci
# ---------------------------------------------------------------------------

def test_equal_highs_and_bearish_sweep():
    candles = flat_candles(30, 100.0)
    swings = [
        {"index": 5, "time": candles[5]["time"], "price": 105.0, "kind": "high", "confirmed_index": 7, "confirmed_time": candles[7]["time"]},
        {"index": 10, "time": candles[10]["time"], "price": 105.05, "kind": "high", "confirmed_index": 12, "confirmed_time": candles[12]["time"]},
        {"index": 6, "time": candles[6]["time"], "price": 95.0, "kind": "low", "confirmed_index": 8, "confirmed_time": candles[8]["time"]},
    ]
    candles[20].update({"open": 100, "high": 106.0, "low": 99.8, "close": 100.2})
    atr = tt.atr_series(candles, 14)
    liq = tt.detect_liquidity(candles, swings, atr)
    buy_pool = next(p for p in liq["pools"] if p["side"] == "buy-side")
    assert buy_pool["touch_count"] == 2
    assert buy_pool["status"] == "swept"
    assert buy_pool["sweep_direction"] == "bearish"
    assert liq["sweeps"][0]["side"] == "buy-side"


def test_fibonacci_retracement_and_extension():
    closes = [100 + i * 2.5 for i in range(40)]
    candles = candles_from_closes(closes, pad=0.2)
    atr = tt.atr_series(candles, 14)
    fib = tt.fibonacci_levels(candles, atr)
    assert fib["ok"] is True
    assert fib["direction"] == "up"
    levels = {lv["label"]: lv["price"] for lv in fib["levels"]}
    assert levels["50.0%"] == pytest.approx(fib["swing_low"] + (fib["swing_high"] - fib["swing_low"]) * 0.5, abs=0.01)
    assert levels["161.8%"] > fib["swing_high"]


# ---------------------------------------------------------------------------
# Trend / analysis / confluence / MTF
# ---------------------------------------------------------------------------

def test_trend_bullish_on_aligned_uptrend():
    closes = [100 + i * 1.2 + math.sin(i / 3.0) for i in range(160)]
    candles = candles_from_closes(closes, pad=0.4)
    a = tt.analyze(candles, "5minute")
    assert a["ok"] is True
    assert a["trend"]["direction"] == "bullish"
    assert a["trend"]["ema20"] > a["trend"]["ema50"]
    assert a["trend"]["strength"] > 0


def test_analysis_rejects_short_history():
    a = tt.analyze(candles_from_closes([100] * 10), "5minute")
    assert a["ok"] is False
    assert "At least 20" in a["error"]


def test_confluence_is_bounded_and_has_components():
    closes = [100 + i * 1.2 for i in range(160)]
    a = tt.analyze(candles_from_closes(closes, pad=0.4), "5minute")
    c = a["confluence"]
    assert 0 <= c["bull_score"] <= 100
    assert 0 <= c["bear_score"] <= 100
    assert c["verdict"] in ("Bullish", "Bearish", "Neutral")
    assert {x["key"] for x in c["components"]} == {
        "trend", "structure", "order_block", "fvg", "liquidity",
        "fibonacci", "volume", "momentum", "mtf",
    }
    assert c["limitations"]


def test_build_toolkit_populates_mtf_matrix_without_forcing_agreement():
    closes = [100 + i * 0.5 + 6 * math.sin(i / 5.0) for i in range(160)]
    primary = {
        "ok": True,
        "interval": "5minute",
        "candles": candles_from_closes(closes, pad=0.4),
        "source": "test",
        "as_of": "2026-12-06 10:00:00 IST",
        "data_mode": "live",
        "session": "live session",
        "is_previous_session": False,
    }
    down = [200 - i * 1.2 for i in range(160)]
    snapshots = {
        "5minute": primary,
        "15minute": dict(primary, interval="15minute"),
        "60minute": dict(primary, interval="60minute", candles=candles_from_closes(down, pad=0.4)),
        "day": dict(primary, interval="day"),
    }
    out = tt.build_toolkit("NIFTY", primary, snapshots)
    assert out["ok"] is True
    assert len(out["mtf"]["rows"]) == 4
    assert any(r["status"] == "Conflicting" for r in out["mtf"]["rows"])
    assert out["confluence"]["components"][-1]["key"] == "mtf"
    assert out["markers"]
    assert out["candles"] == primary["candles"]


def test_build_toolkit_propagates_provider_error():
    out = tt.build_toolkit("NIFTY", {"ok": False, "error": "Kite session not connected"}, {})
    assert out["ok"] is False
    assert "Kite" in out["error"]
