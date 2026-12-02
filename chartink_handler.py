"""
chartink_handler.py — Chartink Webhook Strategy Manager & Signal Builder.

Parses Chartink.com webhook payloads (`stocks`, `trigger_prices`, `scan_name`,
`alert_name`, `triggered_at`), enforces per-symbol cooldowns, and converts
alerts into TradeAI popup signals (default: Alert + WhatsApp + 1-Click Confirm).
"""

from __future__ import annotations

import datetime
import json
import os
import secrets
import time
from typing import Any, Dict, List, Optional

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CHARTINK_CONFIG_PATH = os.path.join(BASE_DIR, "chartink_strategies.json")

_COOLDOWN_TRACKER: Dict[str, float] = {}


def _default_strategies() -> List[Dict[str, Any]]:
    return [
        {
            "id": "chartink_default",
            "name": "Chartink Bullish Scanner",
            "token": secrets.token_hex(8),
            "direction": "BULLISH",  # BULLISH -> ATM CE, BEARISH -> ATM PE
            "execution_mode": "confirm",  # "confirm" (Alert + WhatsApp + 1-Click Confirm) | "auto"
            "account_id": "primary",
            "lots": 1,
            "cooldown_sec": 300,
            "enabled": True,
        }
    ]


def load_strategies() -> List[Dict[str, Any]]:
    if not os.path.exists(CHARTINK_CONFIG_PATH):
        strategies = _default_strategies()
        save_strategies(strategies)
        return strategies
    try:
        with open(CHARTINK_CONFIG_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, list) and data:
                return data
    except Exception:
        pass
    strategies = _default_strategies()
    save_strategies(strategies)
    return strategies


def save_strategies(strategies: List[Dict[str, Any]]) -> None:
    with open(CHARTINK_CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(strategies, f, indent=2, ensure_ascii=False)


def get_strategy(strategy_id: str) -> Optional[Dict[str, Any]]:
    for s in load_strategies():
        if s.get("id") == strategy_id:
            return s
    return None


def upsert_strategy(incoming: Dict[str, Any]) -> Dict[str, Any]:
    strategies = load_strategies()
    sid = (incoming.get("id") or "").strip() or f"ci_{secrets.token_hex(3)}"
    existing = next((s for s in strategies if s.get("id") == sid), None)

    if existing:
        for k in ("name", "direction", "execution_mode", "account_id", "lots", "cooldown_sec", "enabled"):
            if k in incoming:
                if k == "lots":
                    existing[k] = max(1, int(incoming[k] or 1))
                elif k == "cooldown_sec":
                    existing[k] = max(10, int(incoming[k] or 300))
                elif k == "enabled":
                    existing[k] = bool(incoming[k])
                else:
                    existing[k] = str(incoming[k]).strip()
        save_strategies(strategies)
        return existing

    new_strat = {
        "id": sid,
        "name": str(incoming.get("name") or sid).strip(),
        "token": str(incoming.get("token") or secrets.token_hex(8)).strip(),
        "direction": str(incoming.get("direction") or "BULLISH").upper(),
        "execution_mode": str(incoming.get("execution_mode") or "confirm").lower(),
        "account_id": str(incoming.get("account_id") or "primary").strip(),
        "lots": max(1, int(incoming.get("lots") or 1)),
        "cooldown_sec": max(10, int(incoming.get("cooldown_sec") or 300)),
        "enabled": bool(incoming.get("enabled", True)),
    }
    strategies.append(new_strat)
    save_strategies(strategies)
    return new_strat


def parse_chartink_payload(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Parses Chartink webhook JSON (`stocks` + `trigger_prices`) into per-stock items."""
    raw_stocks = str(payload.get("stocks") or payload.get("symbol") or "").strip()
    raw_prices = str(payload.get("trigger_prices") or payload.get("price") or "").strip()
    if not raw_stocks:
        return []

    stocks = [s.strip().upper() for s in raw_stocks.split(",") if s.strip()]
    prices_str = [p.strip() for p in raw_prices.split(",")] if raw_prices else []

    items = []
    for idx, sym in enumerate(stocks):
        px = 0.0
        if idx < len(prices_str):
            try:
                px = float(prices_str[idx])
            except ValueError:
                px = 0.0
        items.append({
            "symbol": sym,
            "trigger_price": px,
            "scan_name": str(payload.get("scan_name") or payload.get("alert_name") or "Chartink Alert").strip(),
            "triggered_at": str(payload.get("triggered_at") or datetime.datetime.now().strftime("%H:%M:%S")).strip(),
        })
    return items


def check_and_mark_cooldown(strategy_id: str, symbol: str, cooldown_sec: int = 300) -> bool:
    """Returns True if allowed (not in cooldown), False if duplicate within cooldown."""
    key = f"{strategy_id}:{symbol}"
    now = time.time()
    prev = _COOLDOWN_TRACKER.get(key, 0.0)
    if now - prev < cooldown_sec:
        return False
    _COOLDOWN_TRACKER[key] = now
    return True
