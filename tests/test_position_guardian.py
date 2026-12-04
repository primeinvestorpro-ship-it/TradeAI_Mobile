"""
Unit tests for PositionGuardian (MTM Stop Loss, Trailing SL, Per-Position SL,
manual Kite positions, and interaction panel order registration).
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from position_guardian import PositionGuardian


class MockKite:
    def __init__(self):
        self.net_positions = []
        self.orders_placed = []
        self.quotes = {}

    def positions(self):
        return {"net": list(self.net_positions)}


class MockKiteClient:
    def __init__(self, dry_run=False):
        self.kite = MockKite()
        self.settings = {"dry_run": dry_run}

    def get_quote(self, keys):
        return {k: self.kite.quotes.get(k, {"last_price": 0.0}) for k in keys}

    def get_actual_position_qty(self, tradingsymbol, exchange="NFO", product="MIS", expected_qty=None):
        for p in self.kite.net_positions:
            if p["tradingsymbol"] == tradingsymbol and p["exchange"] == exchange and p["product"] == product:
                return p["quantity"]
        return 0

    def place_market_order(self, tradingsymbol, exchange, transaction_type, quantity, product=None):
        self.kite.orders_placed.append({
            "tradingsymbol": tradingsymbol,
            "exchange": exchange,
            "transaction_type": transaction_type,
            "quantity": quantity,
            "product": product,
        })
        # Simulate closing the position in Kite
        for p in self.kite.net_positions:
            if p["tradingsymbol"] == tradingsymbol:
                p["quantity"] = 0
        return {"dry_run": False, "order_id": "MOCK_EXIT_123"}


def test_manual_kite_position_mtm_stop_loss():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 3000.0,
        "trailing_sl_enabled": False,
        "per_pos_sl_enabled": False,
        "wick_filter_enabled": False,
    }
    # Existing manual Kite position: Long 60 qty @ 200, LTP drops to 140 => MTM = -3600 (<= -3000)
    client.kite.net_positions = [{
        "tradingsymbol": "FINNIFTY26DEC28850CE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 60,
        "average_price": 200.0,
        "last_price": 140.0,
        "pnl": -3600.0,
    }]

    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    st = guardian.poll_once()

    assert len(client.kite.orders_placed) == 1
    assert client.kite.orders_placed[0]["transaction_type"] == "SELL"
    assert client.kite.orders_placed[0]["quantity"] == 60
    assert st["last_trigger"]["type"] == "MTM_SL_HIT"


def test_mtm_trailing_stop_loss_ratchet_and_trigger():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 4000.0,
        "trailing_sl_enabled": True,
        "trailing_activation": 1500.0,
        "trailing_gap": 750.0,
        "per_pos_sl_enabled": False,
        "wick_filter_enabled": False,
    }
    # Open Long 30 qty BANKNIFTY @ 400
    pos = {
        "tradingsymbol": "BANKNIFTY26NOV62400CE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 30,
        "average_price": 400.0,
        "last_price": 460.0,  # +1800 MTM -> activates Trailing SL (floor = 1800 - 750 = +1050)
        "pnl": 1800.0,
    }
    client.kite.net_positions = [pos]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)

    st1 = guardian.poll_once()
    assert st1["trailing_active"] is True
    assert st1["peak_mtm"] == 1800.0
    assert st1["trailing_sl_level"] == 1050.0
    assert len(client.kite.orders_placed) == 0

    # Profit rises to +3000 (LTP 500) -> floor ratchets up to +2250
    pos["last_price"] = 500.0
    st2 = guardian.poll_once()
    assert st2["peak_mtm"] == 3000.0
    assert st2["trailing_sl_level"] == 2250.0
    assert len(client.kite.orders_placed) == 0

    # Profit pulls back to +2100 (LTP 470) <= 2250 -> Trailing SL triggers!
    pos["last_price"] = 470.0
    st3 = guardian.poll_once()
    assert len(client.kite.orders_placed) == 1
    assert client.kite.orders_placed[0]["transaction_type"] == "SELL"
    assert st3["last_trigger"]["type"] == "TRAILING_SL_HIT"


def test_per_position_sl_pct_trigger():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 10000.0,  # High combined limit so per-pos SL triggers first
        "trailing_sl_enabled": False,
        "per_pos_sl_enabled": True,
        "per_pos_sl_pct": 25.0,
    }
    # Long 30 qty @ 200 (cost 6000), drops to 145 (-27.5% loss, -1650 MTM)
    client.kite.net_positions = [{
        "tradingsymbol": "NIFTY26NOV25800PE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 30,
        "average_price": 200.0,
        "last_price": 145.0,
        "pnl": -1650.0,
    }]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    st = guardian.poll_once()

    assert len(client.kite.orders_placed) == 1
    assert client.kite.orders_placed[0]["tradingsymbol"] == "NIFTY26NOV25800PE"
    assert st["last_trigger"]["type"] == "POSITION_EXITED"


def test_dry_run_interaction_panel_order_protection():
    client = MockKiteClient(dry_run=True)
    client.kite.quotes = {"NFO:FINNIFTY26DEC28850CE": {"last_price": 200.0}}
    settings = {
        "dry_run": True,
        "mtm_sl_enabled": True,
        "max_loss": 2000.0,
        "trailing_sl_enabled": True,
        "trailing_activation": 1000.0,
        "trailing_gap": 500.0,
        "per_pos_sl_enabled": True,
        "per_pos_sl_pct": 20.0,
    }
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    guardian.register_order("FINNIFTY26DEC28850CE", "NFO", "BUY", 60, "MIS", dry_run=True, entry_price=200.0)

    st1 = guardian.get_state()
    assert st1["open_count"] == 1
    assert st1["positions"][0]["sl_price"] == 160.0  # 20% below 200

    # Price drops to 150 (-25% <= -20% per-pos SL and -3000 <= -2000 MTM SL) -> simulated exit
    client.kite.quotes = {"NFO:FINNIFTY26DEC28850CE": {"last_price": 150.0}}
    st2 = guardian.poll_once()
    assert st2["last_trigger"] is not None
    # Simulated position should be closed and appear in closed_positions
    st3 = guardian.poll_once()
    assert st3["open_count"] == 0
    assert st3["closed_count"] == 1
    assert st3["closed_positions"][0]["tradingsymbol"] == "FINNIFTY26DEC28850CE"
    assert st3["closed_positions"][0]["status"] == "CLOSED"


def test_closed_kite_positions_displayed():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 2500.0,
    }
    client.kite.net_positions = [
        {
            "tradingsymbol": "INFY26DEC1140CE",
            "exchange": "NFO",
            "product": "NRML",
            "quantity": 0,
            "buy_quantity": 400,
            "sell_quantity": 400,
            "buy_price": 49.0,
            "sell_price": 55.0,
            "last_price": 56.0,
            "pnl": 2400.0,
        }
    ]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    st = guardian.poll_once()

    assert st["open_count"] == 0
    assert st["closed_count"] == 1
    assert st["day_total_pnl"] == 2400.0
    cp = st["closed_positions"][0]
    assert cp["tradingsymbol"] == "INFY26DEC1140CE"
    assert cp["status"] == "CLOSED"
    assert cp["traded_qty"] == 400
    assert cp["average_price"] == 49.0
    assert cp["exit_price"] == 55.0
    assert cp["pnl"] == 2400.0
    assert len(client.kite.orders_placed) == 0


def test_day_total_pnl_uses_live_ltp_with_buy_sell_values():
    client = MockKiteClient(dry_run=False)
    settings = {"dry_run": False, "mtm_sl_enabled": False}
    # Earlier closed loss on same contract (-27378.17), plus 455 open qty @ 185.971
    # Kite positions().pnl is stale at 185.25 (based on stale last_price 246.55),
    # while live quote LTP is 250.00.
    client.kite.net_positions = [{
        "tradingsymbol": "NIFTY26D0125800PE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 455,
        "average_price": 185.97,
        "last_price": 246.55,
        "pnl": 185.25,
        "buy_value": 229674.25,
        "sell_value": 117679.25,
        "multiplier": 1,
    }]
    client.kite.quotes = {"NFO:NIFTY26D0125800PE": {"last_price": 250.00}}
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    st = guardian.poll_once()

    expected_open_mtm = round((250.00 - 185.97) * 455, 2)
    expected_day_pnl = round((117679.25 - 229674.25) + (455 * 250.00), 2)
    assert st["current_mtm"] == expected_open_mtm
    assert st["day_total_pnl"] == expected_day_pnl


def test_reentry_fifo_open_entry_price_ignores_prior_closed_trades():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 8000.0,
        "trailing_sl_enabled": True,
        "trailing_activation": 5000.0,
        "trailing_gap": 5000.0,
        "per_pos_sl_enabled": True,
        "per_pos_sl_pct": 50.0,
    }
    # Earlier closed trades lost 4956.25; current open 455 qty bought @ 235.25.
    # Kite net_positions reports all-day weighted average_price = 185.97!
    client.kite.net_positions = [{
        "tradingsymbol": "NIFTY26D0125800PE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 455,
        "buy_quantity": 1235,
        "sell_quantity": 780,
        "average_price": 185.97,
        "last_price": 235.20,
        "pnl": -4979.00,
        "buy_value": 229674.25,
        "sell_value": 117679.25,
        "multiplier": 1,
    }]
    client.kite.quotes = {"NFO:NIFTY26D0125800PE": {"last_price": 235.20}}
    client.kite.trades = lambda: [
        {"tradingsymbol": "NIFTY26D0125800PE", "transaction_type": "BUY", "quantity": 260, "average_price": 165.275, "fill_timestamp": "2026-11-27 09:28:37"},
        {"tradingsymbol": "NIFTY26D0125800PE", "transaction_type": "SELL", "quantity": 260, "average_price": 152.825, "fill_timestamp": "2026-11-27 09:33:14"},
        {"tradingsymbol": "NIFTY26D0125800PE", "transaction_type": "BUY", "quantity": 520, "average_price": 153.20, "fill_timestamp": "2026-11-27 09:55:24"},
        {"tradingsymbol": "NIFTY26D0125800PE", "transaction_type": "SELL", "quantity": 520, "average_price": 149.89375, "fill_timestamp": "2026-11-27 09:57:56"},
        {"tradingsymbol": "NIFTY26D0125800PE", "transaction_type": "BUY", "quantity": 455, "average_price": 235.25, "fill_timestamp": "2026-11-27 13:56:12"},
    ]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)
    st = guardian.poll_once()

    pos = st["positions"][0]
    assert pos["average_price"] == 235.25
    assert pos["pnl"] == round((235.20 - 235.25) * 455, 2)  # -22.75, NOT +22,399!
    assert st["current_mtm"] == -22.75
    assert st["trailing_active"] is False  # Must NOT falsely trigger trailing SL!
    assert pos["sl_price"] == round(235.25 * 0.5, 2)


def test_runner_target_autosteps_and_partial_books():
    client = MockKiteClient(dry_run=False)
    client.kite.instruments = lambda exch: [{"tradingsymbol": "NIFTY26D0125950PE", "lot_size": 65}]
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 8000.0,
        "trailing_sl_enabled": True,
        "trailing_activation": 4000.0,
        "trailing_gap": 1500.0,
        "per_pos_sl_enabled": False,
        "target_enabled": True,
        "target_profit": 10000.0,
        "runner_target_enabled": True,
        "partial_book_enabled": True,
        "wick_filter_enabled": False,
    }
    # Long 650 qty (10 lots) @ 100 -> LTP 116 => +10,400 MTM (>= 10,000 target)
    pos = {
        "tradingsymbol": "NIFTY26D0125950PE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 650,
        "average_price": 100.0,
        "last_price": 116.0,
        "pnl": 10400.0,
    }
    client.kite.net_positions = [pos]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)

    st1 = guardian.poll_once()
    assert st1["trailing_active"] is True
    assert st1["trailing_sl_level"] >= 8500.0
    assert st1["effective_target"] == 15000.0
    assert st1["partial_booked"] is True
    # 50% of 10 lots = 5 lots = 325 qty booked, 325 qty left running!
    assert len(client.kite.orders_placed) == 1
    assert client.kite.orders_placed[0]["quantity"] == 325
    assert client.kite.orders_placed[0]["transaction_type"] == "SELL"


def test_wick_filter_requires_two_polls_for_mild_breach():
    client = MockKiteClient(dry_run=False)
    settings = {
        "dry_run": False,
        "mtm_sl_enabled": True,
        "max_loss": 5000.0,
        "trailing_sl_enabled": True,
        "trailing_activation": 2000.0,
        "trailing_gap": 1000.0,
        "per_pos_sl_enabled": False,
        "wick_filter_enabled": True,
    }
    pos = {
        "tradingsymbol": "NIFTY26D0125950PE",
        "exchange": "NFO",
        "product": "MIS",
        "quantity": 100,
        "average_price": 100.0,
        "last_price": 130.0,  # +3000 MTM -> floor = +2000
        "pnl": 3000.0,
    }
    client.kite.net_positions = [pos]
    guardian = PositionGuardian(kite_client=client, settings_loader=lambda: settings, log=lambda m: None)

    guardian.poll_once()
    # Mild wick to +1900 (below 2000, above 2000 - 500 = 1500) -> 1st poll should NOT exit
    pos["last_price"] = 119.0
    guardian.poll_once()
    assert len(client.kite.orders_placed) == 0

    # 2nd consecutive poll still <= 2000 -> NOW exits
    guardian.poll_once()
    assert len(client.kite.orders_placed) == 1


def test_market_regime_flags_expiry_high_vol_and_range_bound():
    import datetime
    import futures_engine
    today = datetime.date(2026, 12, 1)
    # High range (1.5%), low net move (efficiency < 0.28), expiry today -> all 3 flags True
    res = futures_engine.compute_market_regime(
        ticker="NIFTY",
        nearest_expiry="2026-12-01",
        spot_price=26020.0,
        ohlc={"open": 26000.0, "high": 26250.0, "low": 25850.0},
        candles=None,
        pcr=0.98,
        today=today,
    )
    assert res["is_expiry_day"] is True
    assert res["is_high_volatility"] is True
    assert res["is_range_bound"] is True
    assert res["severity"] == "danger"
    assert len(res["warnings"]) == 3


def test_daily_journal_pairing_and_review(tmp_path, monkeypatch):
    import trade_journal
    monkeypatch.setattr(trade_journal, "JOURNAL_DIR", str(tmp_path))
    accounts_raw = [{
        "account_id": "acc_2",
        "user_name": "Sathish Inturi",
        "orders": [
            {"status": "COMPLETE", "tradingsymbol": "NIFTY26D0126050CE", "transaction_type": "BUY", "quantity": 650, "average_price": 100.0, "order_timestamp": "2026-12-01 09:30:57", "order_type": "LIMIT"},
            {"status": "COMPLETE", "tradingsymbol": "NIFTY26D0126050CE", "transaction_type": "SELL", "quantity": 650, "average_price": 80.0, "order_timestamp": "2026-12-01 09:32:42", "order_type": "LIMIT"},
        ],
        "net_positions": [{"tradingsymbol": "NIFTY26D0126050CE", "pnl": -13000.0}],
        "events": [{"type": "MTM_SL_HIT", "message": "MTM SL Hit"}],
    }]
    entry = trade_journal.build_daily_journal_entry("2026-12-01", accounts_raw, user_notes="Wait until 09:35")
    assert entry["combined_pnl"] == -13000.0
    assert entry["total_trades"] == 1
    assert any("before 09:35" in x for x in entry["what_to_do"])
    jpath, mpath = trade_journal.save_daily_journal(entry)
    assert trade_journal.load_daily_journal("2026-12-01")["user_notes"] == "Wait until 09:35"
    assert len(trade_journal.list_journal_dates()) == 1


def test_whatsapp_notifier_dedup_and_chartink_parser():
    import alerts_notifier
    import chartink_handler

    store = {}
    notifier = alerts_notifier.WhatsAppNotifier(
        settings_loader=lambda: store,
        settings_saver=lambda s: store.update(s),
        log=lambda m: None,
        min_interval_sec=0.0,
    )
    notifier.update_config({"enabled": True, "provider": "callmebot", "phone": "919876543210", "api_key": "123456"})
    assert notifier.get_config()["enabled"] is True

    # Chartink parser
    parsed = chartink_handler.parse_chartink_payload({
        "stocks": "RELIANCE, INFY",
        "trigger_prices": "1380.5, 1520.0",
        "scan_name": "Breakout Scan",
    })
    assert len(parsed) == 2
    assert parsed[0]["symbol"] == "RELIANCE"
    assert parsed[0]["trigger_price"] == 1380.5
    assert parsed[1]["symbol"] == "INFY"
    assert chartink_handler.check_and_mark_cooldown("s1", "RELIANCE", cooldown_sec=60) is True
    assert chartink_handler.check_and_mark_cooldown("s1", "RELIANCE", cooldown_sec=60) is False


def test_telegram_detect_and_send(monkeypatch):
    import alerts_notifier

    class _Resp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)
        def json(self):
            return self._payload

    monkeypatch.setattr(
        alerts_notifier.requests,
        "get",
        lambda url, params=None, timeout=10: _Resp(200, {"ok": True, "result": [{"message": {"chat": {"id": 99887766, "first_name": "Ramesh"}}}]}),
    )
    monkeypatch.setattr(
        alerts_notifier.requests,
        "post",
        lambda url, json=None, timeout=10: _Resp(200, {"ok": True}),
    )

    store = {}
    notifier = alerts_notifier.WhatsAppNotifier(
        settings_loader=lambda: store,
        settings_saver=lambda s: store.update(s),
        log=lambda m: None,
    )
    det = notifier.detect_telegram_chat_id("123:BOTTOKEN")
    assert det["ok"] is True
    assert det["chat_id"] == "99887766"

    res = notifier.send_sync("Test", cfg={"provider": "telegram", "api_key": "123:BOTTOKEN", "phone": ""})
    assert res["ok"] is True
    assert res["chat_id"] == "99887766"
    assert notifier.get_config()["phone"] == "99887766"


def test_atm_edge_engine_evaluates_filters_and_time_cutoff():
    import datetime
    import atm_edge_engine

    # Past 14:30 IST -> auto NO TRADE; 11:00-13:15 IST -> PAUSED
    assert atm_edge_engine.is_atm_edge_monitoring_window(datetime.datetime(2026, 12, 3, 10, 0))[0] is True
    assert atm_edge_engine.is_atm_edge_monitoring_window(datetime.datetime(2026, 12, 3, 12, 0))[0] is False
    assert atm_edge_engine.is_atm_edge_monitoring_window(datetime.datetime(2026, 12, 3, 13, 30))[0] is True
    late = datetime.datetime(2026, 12, 3, 14, 30)
    res_late = atm_edge_engine.evaluate_atm_edge(
        spot_price=25650.0,
        atm_strike=25650.0,
        nearest_expiry="2026-12-08",
        ce_ltp=140.0,
        pe_ltp=130.0,
        ce_oi=5000000,
        pe_oi=5500000,
        ce_vol=200000,
        pe_vol=220000,
        now_ist=late,
    )
    assert res_late["decision"]["buy_today"] is False
    assert res_late["decision"]["choice"] == "NO TRADE"
    assert res_late["filters"]["time_cutoff"]["violated"] is True
    assert sum(res_late["regime_probs"].values()) == 100
    assert len(res_late["expectancy_table"]) == 3
