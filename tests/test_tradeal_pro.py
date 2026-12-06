"""
Tradeal Pro analytics + API tests.

These tests intentionally avoid live broker connectivity.  They verify that:
  * formulas are deterministic and documented,
  * missing inputs produce ``None`` / N/A rather than invented numbers,
  * the dashboard API degrades cleanly without a Kite session,
  * settings persistence is isolated from the real data directory.
"""

import datetime
import json
import os

import pytest

import pro_analytics as pa
import pro_dashboard


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def chain_rows():
    return [
        {"strike": 90, "is_atm": False, "ce": {"oi": 100, "volume": 10, "ltp": 22.0, "iv": 24.0, "change_oi": 5},
         "pe": {"oi": 40, "volume": 5, "ltp": 1.0, "iv": 30.0, "change_oi": -2}},
        {"strike": 100, "is_atm": False, "ce": {"oi": 180, "volume": 20, "ltp": 13.0, "iv": 20.0, "change_oi": 12},
         "pe": {"oi": 120, "volume": 12, "ltp": 2.0, "iv": 24.0, "change_oi": 4}},
        {"strike": 110, "is_atm": True, "ce": {"oi": 260, "volume": 40, "ltp": 6.0, "iv": 18.0, "change_oi": 20},
         "pe": {"oi": 240, "volume": 35, "ltp": 6.0, "iv": 19.0, "change_oi": 8}},
        {"strike": 120, "is_atm": False, "ce": {"oi": 150, "volume": 18, "ltp": 2.0, "iv": 21.0, "change_oi": None},
         "pe": {"oi": 300, "volume": 30, "ltp": 12.0, "iv": 22.0, "change_oi": None}},
        {"strike": 130, "is_atm": False, "ce": {"oi": 80, "volume": 8, "ltp": 1.0, "iv": 25.0, "change_oi": -3},
         "pe": {"oi": 420, "volume": 42, "ltp": 21.0, "iv": 26.0, "change_oi": 15}},
    ]


# ---------------------------------------------------------------------------
# Primitive / chain formulas
# ---------------------------------------------------------------------------

def test_as_float_rejects_bad_input():
    assert pa.as_float(None) is None
    assert pa.as_float("") is None
    assert pa.as_float("abc") is None
    assert pa.as_float(True) is None
    assert pa.as_float("12.5") == 12.5
    assert pa.as_float(float("nan")) is None


def test_pcr_and_missing_denominator():
    assert pa.calculate_pcr(340, 340) == 1.0
    assert pa.calculate_pcr(120, 0) is None
    assert pa.calculate_pcr(None, 100) is None


def test_max_pain_picks_lowest_writer_payout(chain_rows):
    # Total writer payout is minimised at 120 for this asymmetric chain.
    assert pa.calculate_max_pain(chain_rows) == 120.0
    assert pa.calculate_max_pain([]) is None


def test_atm_straddle_and_expected_move():
    assert pa.calculate_atm([100, 110, 120], 112) == 110
    assert pa.calculate_atm([100, 110], None) is None
    assert pa.calculate_straddle(6, 6) == 12
    assert pa.calculate_straddle(None, 6) is None
    move = pa.calculate_expected_move(12, 240)
    assert move["points"] == 12.0
    assert move["pct"] == 5.0
    assert move["upper"] == 252.0
    assert move["lower"] == 228.0
    assert pa.calculate_expected_move(None, 240) is None


def test_greeks_snapshot_marks_missing_values(chain_rows):
    snap = pa.greeks_snapshot(chain_rows, 110)
    assert snap["atm_strike"] == 110.0
    assert snap["delta"] is None
    assert snap["ce"]["iv"] == 18.0
    assert snap["pe"]["iv"] == 19.0


def test_greeks_snapshot_averages_when_present(chain_rows):
    rows = json.loads(json.dumps(chain_rows))
    rows[2]["ce"].update({"delta": 0.5, "gamma": 0.001, "theta": -2.0, "vega": 8.0, "rho": 0.1})
    rows[2]["pe"].update({"delta": -0.5, "gamma": 0.001, "theta": -2.2, "vega": 8.2, "rho": -0.1})
    snap = pa.greeks_snapshot(rows, 110)
    assert snap["delta"] == 0.0
    assert snap["theta"] == -2.1
    assert snap["vega"] == 8.1


def test_atm_iv_snapshot(chain_rows):
    snap = pa.atm_iv_snapshot(chain_rows, 110)
    assert snap["atm_iv"] == 18.5
    assert snap["ce_iv"] == 18.0
    assert snap["pe_iv"] == 19.0


def test_oi_summary_walls_and_changes(chain_rows):
    oi = pa.oi_summary(chain_rows)
    assert oi["total_call_oi"] == 770
    assert oi["total_put_oi"] == 1120
    assert oi["highest_call_oi"]["strike"] == 110
    assert oi["highest_put_oi"]["strike"] == 130
    assert oi["change_call_oi"] == 34
    assert oi["change_put_oi"] == 25
    assert oi["change_oi_basis"] == "previous server snapshot"


def test_oi_summary_marks_unknown_changes():
    rows = [{"strike": 100, "ce": {"oi": 10}, "pe": {"oi": 20}}]
    oi = pa.oi_summary(rows)
    assert oi["change_call_oi"] is None
    assert oi["change_put_oi"] is None
    assert oi["change_oi_basis"] == "unavailable"


def test_buildup_quadrants():
    assert pa.buildup_label(1.2, 4.0) == "Long Buildup"
    assert pa.buildup_label(-1.2, 4.0) == "Short Buildup"
    assert pa.buildup_label(1.2, -4.0) == "Short Covering"
    assert pa.buildup_label(-1.2, -4.0) == "Long Unwinding"
    assert pa.buildup_label(None, 4.0) is None


def test_iv_smile_and_skew(chain_rows):
    smile = pa.iv_smile(chain_rows)
    assert len(smile) == 5
    assert smile[2]["is_atm"] is True
    skew = pa.skew_snapshot(chain_rows, 110)
    assert skew["put_strike"] == 90
    assert skew["call_strike"] == 130
    assert skew["skew_points"] == 5.0


def test_iv_rank_requires_real_history():
    assert pa.iv_rank(18, [])["iv_rank"] is None
    assert pa.iv_rank(18, [12, 14, 16])["iv_percentile"] is None
    stats = pa.iv_rank(18, [10, 12, 14, 16, 18, 20, 22])
    assert stats["iv_rank"] == 66.7
    assert stats["iv_percentile"] == 71.4


# ---------------------------------------------------------------------------
# Breadth / portfolio / payoff
# ---------------------------------------------------------------------------

def test_breadth_classification():
    quotes = {
        "A": {"last_price": 110, "ohlc": {"close": 100}},
        "B": {"last_price": 90, "ohlc": {"close": 100}},
        "C": {"last_price": 100, "ohlc": {"close": 100}},
    }
    b = pa.calculate_breadth(quotes)
    assert b["advances"] == 1
    assert b["declines"] == 1
    assert b["unchanged"] == 1
    assert b["advance_ratio"] == pytest.approx(33.3, abs=0.1)
    assert b["top_gainers"][0]["symbol"] == "A"


def test_portfolio_metrics_and_mtm():
    assert pa.calculate_mtm(10, 100, 105) == 50
    m = pa.portfolio_metrics([
        {"quantity": 10, "average_price": 100, "last_price": 105},
        {"quantity": -5, "average_price": 200, "last_price": 190},
    ], cash=1000)
    assert m["invested"] == 2000
    assert m["unrealised_pnl"] == 100
    assert m["total_value"] == 1100


def test_payoff_long_straddle_uses_real_premiums(chain_rows):
    res = pa.payoff_curve("long_straddle", 110, 110, 10, 6, 6, lot_size=75, chain_rows=chain_rows)
    assert res["ok"] is True
    assert res["max_profit"] is None
    assert res["max_profit_label"] == "Unlimited"
    assert res["max_loss"] == -900
    assert res["breakevens"] == [98.0, 122.0]


def test_payoff_rejects_missing_wing_premiums(chain_rows):
    # Only ATM rows -> no 4-strike wings for an iron condor.
    res = pa.payoff_curve("iron_condor", 110, 110, 10, 6, 6, chain_rows=chain_rows[:1])
    assert res["ok"] is False
    assert "premium" in res["error"].lower()


def test_payoff_does_not_estimate_wings(chain_rows):
    res = pa.payoff_curve("short_strangle", 110, 110, 10, 6, 6, lot_size=75, chain_rows=chain_rows)
    assert res["ok"] is True
    # Real premiums at 130 CE (1) and 90 PE (1), not 0.55 * ATM.
    assert res["max_profit"] == pytest.approx(150.0)


def test_alerts_are_observational():
    alerts = pa.evaluate_alerts(
        indices=[{"label": "NIFTY", "change_pct": 1.4}],
        chain={"ticker": "NIFTY", "pcr": 1.35, "iv_percentile": None},
        breadth={"advance_ratio": 25, "advances": 10, "declines": 40},
        feed_age_seconds=120,
    )
    categories = {a["category"] for a in alerts}
    assert "Price movement" in categories
    assert "OI changes" in categories
    assert "Market breadth" in categories
    assert "Data-feed interruption" in categories
    assert all(a["status"] in ("observed", "stale") for a in alerts)


def test_indicator_series_do_not_invent_values():
    assert pa.ema_series([], 20) == []
    assert pa.ema_series([1, 2], 20)[-1] is None
    assert pa.rsi_series([1, 2, 3], 14)[-1] is None
    assert pa.vwap_series([]) == []
    assert pa.macd_series([1, 2, 3])["macd"][0] is None


# ---------------------------------------------------------------------------
# API behaviour without a broker session
# ---------------------------------------------------------------------------

@pytest.fixture()
def client(tmp_path, monkeypatch):
    import app as flask_app
    monkeypatch.setattr(pro_dashboard, "PRO_SETTINGS_PATH", str(tmp_path / "pro_settings.json"))
    monkeypatch.setattr(pro_dashboard, "FII_DII_PATH", str(tmp_path / "fii_dii.json"))
    monkeypatch.setattr(pro_dashboard, "HISTORY_PATH", str(tmp_path / "pro_history.json"))
    monkeypatch.setitem(flask_app.STATE, "logged_in", False)
    monkeypatch.setitem(flask_app.STATE, "kite_client", None)
    flask_app.app.config.update(TESTING=True)
    return flask_app.app.test_client()


def test_dashboard_template_contains_every_module(client):
    html = client.get("/").data.decode("utf-8")
    for marker in (
        "option-chain-card", "oi-intelligence", "market-analytics", "iv-analytics",
        "greeks-analytics", "strategy-analytics", "charts-analytics", "portfolio-snapshot",
        "multi-account", "alerts-center", "tpGuardianSection", "tpEfgSection",
        "chainTbody", "tpSettingsDrawer", "tpAlertsModal",
        "trader-toolkit", "ttkChart", "ttkMtfBody", "ttk-evidence",
    ):
        assert marker in html, marker
    assert "No live orders" in html or "read-only" in html


def test_legacy_desk_is_preserved(client):
    html = client.get("/classic").data.decode("utf-8")
    assert "signalChartModalOverlay" in html
    assert "positionGuardianCard" in html


def test_health_endpoint(client):
    data = client.get("/api/pro/health").get_json()
    assert data["ok"] is True
    assert data["connection"] in ("offline", "connected", "live", "delayed")
    assert "ist_time" in data


def test_market_and_chain_degrade_cleanly(client):
    market = client.get("/api/pro/market").get_json()
    assert market["ok"] is False
    assert market["indices"] == []
    chain = client.get("/api/pro/chain?ticker=NIFTY").get_json()
    assert chain["ok"] is False
    assert "error" in chain


def test_toolkit_api_degrades_cleanly_without_kite(client):
    data = client.get("/api/pro/toolkit?ticker=NIFTY&interval=5minute&days=5").get_json()
    assert data["ok"] is False
    assert "Kite" in data["error"]
    assert data["ticker"] == "NIFTY"
    assert data["interval"] == "5minute"
    assert "candles" not in data


def test_toolkit_api_builds_payload_from_stubbed_provider(client, monkeypatch):
    import math

    base = int(datetime.datetime(2026, 12, 1, 9, 15).timestamp())

    def candles(up):
        rows = []
        for i in range(140):
            drift = 100 + i * 0.4 if up else 220 - i * 0.4
            close = drift + 5 * math.sin(i / 5.0)
            rows.append({
                "time": base + i * 300,
                "open": round(close, 2),
                "high": round(close + 0.6, 2),
                "low": round(close - 0.6, 2),
                "close": round(close, 2),
                "volume": 1000 + i * 7,
            })
        return rows

    def fake_chart(ticker, interval, days, force):
        return {
            "ok": True,
            "ticker": ticker.upper(),
            "interval": interval,
            "candles": candles(up=interval != "60minute"),
            "as_of": "2026-12-06 10:00:00 IST",
            "source": "stub provider",
            "session": "stub session",
            "is_previous_session": False,
            "data_mode": "live",
        }

    monkeypatch.setattr(pro_dashboard, "_client_and_login", lambda: (object(), True))
    monkeypatch.setattr(pro_dashboard, "_chart_snapshot", fake_chart)
    monkeypatch.setattr(pro_dashboard, "_TOOLKIT_CACHE", {})

    data = client.get(
        "/api/pro/toolkit?ticker=NIFTY&interval=5minute&days=5&force=1"
    ).get_json()
    assert data["ok"] is True
    assert data["ticker"] == "NIFTY"
    assert len(data["candles"]) == 140
    assert data["engine_version"]
    assert len(data["mtf"]["rows"]) == 4
    assert any(r["status"] == "Conflicting" for r in data["mtf"]["rows"])
    assert data["confluence"]["verdict"] in ("Bullish", "Bearish", "Neutral")
    assert data["markers"]


def test_fii_dii_unavailable_is_explicit(client):
    data = client.get("/api/pro/fii_dii").get_json()
    assert data["ok"] is True
    assert data["status"] == "unavailable"
    assert data["fii"]["net"] is None
    assert data["dii"]["net"] is None


def test_fii_dii_reads_authorised_file(client, tmp_path, monkeypatch):
    path = tmp_path / "fii_dii.json"
    today = datetime.date.today().isoformat()
    path.write_text(json.dumps({
        "as_of": today,
        "source": "Licensed vendor",
        "fii": {"buy": 1000, "sell": 800, "net": 200},
        "dii": {"buy": 500, "sell": 650, "net": -150},
    }), encoding="utf-8")
    monkeypatch.setattr(pro_dashboard, "FII_DII_PATH", str(path))
    data = client.get("/api/pro/fii_dii").get_json()
    assert data["status"] == "current"
    assert data["fii"]["net"] == 200
    assert data["dii"]["net"] == -150


def test_pro_settings_round_trip(client):
    r = client.post("/api/pro/settings", json={
        "refresh_seconds": 30,
        "density": "expanded",
        "thresholds": {"pcr_high": 1.35},
    })
    settings = r.get_json()["settings"]
    assert settings["refresh_seconds"] == 30
    assert settings["density"] == "expanded"
    assert settings["thresholds"]["pcr_high"] == 1.35
    again = client.get("/api/pro/settings").get_json()["settings"]
    assert again["refresh_seconds"] == 30


def test_intraday_bounds_uses_previous_session_before_open():
    # Friday 2026-12-04 06:00 IST -> Thursday 2026-12-03 09:15–15:30.
    start, end, note, historical = pro_dashboard._intraday_bounds(
        datetime.datetime(2026, 12, 4, 6, 0), 1)
    assert end == datetime.datetime(2026, 12, 3, 15, 30)
    assert start == datetime.datetime(2026, 12, 3, 9, 15)
    assert note == "previous trading session"
    assert historical is True


def test_intraday_bounds_skips_weekends():
    # Saturday -> Friday window.
    start, end, note, historical = pro_dashboard._intraday_bounds(
        datetime.datetime(2026, 12, 5, 11, 0), 1)
    assert end == datetime.datetime(2026, 12, 4, 15, 30)
    assert historical is True
    # Monday pre-market -> Friday, not Sunday.
    _, end, _, _ = pro_dashboard._intraday_bounds(datetime.datetime(2026, 12, 7, 8, 0), 1)
    assert end == datetime.datetime(2026, 12, 4, 15, 30)


def test_intraday_bounds_live_and_after_close():
    start, end, note, historical = pro_dashboard._intraday_bounds(
        datetime.datetime(2026, 12, 4, 10, 0), 1)
    assert start == datetime.datetime(2026, 12, 4, 9, 15)
    assert end == datetime.datetime(2026, 12, 4, 10, 0)
    assert note == "live session"
    assert historical is False

    _, end, note, historical = pro_dashboard._intraday_bounds(
        datetime.datetime(2026, 12, 4, 16, 0), 1)
    assert end == datetime.datetime(2026, 12, 4, 15, 30)
    assert note == "last completed session"
    assert historical is True


def test_history_series_has_numeric_timestamps(client, monkeypatch):
    monkeypatch.setattr(pro_dashboard, "_HISTORY", [
        {"ts": 1.0, "time": "09:20:00", "ticker": "NIFTY", "expiry": "2026-12-10", "atm_iv": 14.0},
        {"ts": 2.0, "time": "09:25:00", "ticker": "NIFTY", "expiry": "2026-12-10", "atm_iv": 14.4},
    ])
    monkeypatch.setattr(pro_dashboard, "_HISTORY_LOADED", True)
    data = client.get("/api/pro/history?ticker=NIFTY").get_json()
    assert data["ok"] is True
    assert [row["ts"] for row in data["history"]] == [1.0, 2.0]
