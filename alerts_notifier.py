"""
alerts_notifier.py — Non-blocking WhatsApp Alert Notifier (CallMeBot & Meta Cloud API).

Runs a background daemon worker queue so WhatsApp HTTP calls never block
order execution or PositionGuardian polling.
"""

from __future__ import annotations

import datetime
import queue
import secrets
import threading
import time
from typing import Any, Callable, Dict, Optional
from urllib.parse import quote_plus

import requests

DEFAULT_WHATSAPP_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "provider": "telegram",  # "telegram" | "openwa" | "callmebot" | "meta_cloud"
    "phone": "",             # WhatsApp number or Telegram Chat ID
    "api_key": "",           # Telegram Bot Token, OpenWA X-API-Key, CallMeBot apikey, or Meta Bearer Token
    "phone_number_id": "",   # Meta Cloud API only
    "openwa_url": "http://127.0.0.1:2785",
    "openwa_session": "tradeai-6302033569",
    "openwa_session_id": "",
    "openwa_enabled": False,
    "openwa_phone": "916302033569",
    "openwa_key": "",
    "events": {
        "scanner_signal": True,
        "order_placed": True,
        "guardian_alert": True,
        "chartink": True,
        "pro_alert": True,
    },
}


def _ist_alert_window_open() -> bool:
    """Stop automated market/regime/toolkit alerts after 15:45 IST on weekdays."""
    now_ist = datetime.datetime.utcnow() + datetime.timedelta(hours=5, minutes=30)
    if now_ist.weekday() >= 5:
        return False
    return (9, 0) <= (now_ist.hour, now_ist.minute) <= (15, 45)


class WhatsAppNotifier:
    """Thread-safe background WhatsApp notifier with rate limiting & dedup."""

    def __init__(
        self,
        settings_loader: Callable[[], Dict[str, Any]],
        settings_saver: Optional[Callable[[Dict[str, Any]], None]] = None,
        log: Callable[[str], None] = print,
        min_interval_sec: float = 2.0,
    ) -> None:
        self.settings_loader = settings_loader
        self.settings_saver = settings_saver
        self.log = log
        self.min_interval_sec = min_interval_sec

        self._queue: queue.Queue = queue.Queue(maxsize=100)
        self._dedup: Dict[str, float] = {}
        self._lock = threading.Lock()
        self._last_sent_ts = 0.0
        self._last_error: Optional[str] = None
        self._sent_count = 0

        self._worker = threading.Thread(target=self._run, name="WhatsAppNotifier", daemon=True)
        self._worker.start()

    def get_config(self) -> Dict[str, Any]:
        settings = self.settings_loader() or {}
        raw = settings.get("whatsapp") or {}
        cfg = {
            **DEFAULT_WHATSAPP_CONFIG,
            **{k: v for k, v in raw.items() if k != "events"},
            "events": {**DEFAULT_WHATSAPP_CONFIG["events"], **(raw.get("events") or {})},
        }
        return cfg

    def update_config(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        settings = dict(self.settings_loader() or {})
        cur = self.get_config()
        bool_keys = ("enabled", "openwa_enabled")
        str_keys = ("provider", "phone", "api_key", "phone_number_id", "openwa_url", "openwa_session", "openwa_session_id", "openwa_phone", "openwa_key")
        for k in bool_keys + str_keys:
            if k in updates:
                cur[k] = bool(updates[k]) if k in bool_keys else str(updates[k] or "").strip()
        if isinstance(updates.get("events"), dict):
            for ek, ev in updates["events"].items():
                if ek in cur["events"]:
                    cur["events"][ek] = bool(ev)
        settings["whatsapp"] = cur
        if self.settings_saver:
            self.settings_saver(settings)
        return cur

    def get_status(self) -> Dict[str, Any]:
        cfg = self.get_config()
        return {
            "enabled": cfg["enabled"],
            "provider": cfg["provider"],
            "configured": bool(cfg["phone"] and cfg["api_key"]),
            "sent_count": self._sent_count,
            "last_error": self._last_error,
            "config": {
                **cfg,
                "api_key_masked": ("***" + cfg["api_key"][-4:]) if len(cfg.get("api_key", "")) > 4 else ("***" if cfg.get("api_key") else ""),
            },
        }

    def detect_telegram_chat_id(self, bot_token: str) -> Dict[str, Any]:
        """Calls Telegram getUpdates to auto-detect the latest private chat_id."""
        tok = str(bot_token or "").strip()
        if not tok:
            return {"ok": False, "error": "Telegram Bot Token is required."}
        try:
            resp = requests.get(f"https://api.telegram.org/bot{tok}/getUpdates", params={"limit": 20}, timeout=10)
            data = resp.json()
            if not data.get("ok"):
                return {"ok": False, "error": data.get("description") or f"HTTP {resp.status_code}"}
            updates = data.get("result") or []
            for upd in reversed(updates):
                msg = upd.get("message") or upd.get("edited_message") or {}
                chat = msg.get("chat") or {}
                if chat.get("id") is not None:
                    cid = str(chat["id"])
                    uname = chat.get("username") or chat.get("first_name") or "User"
                    return {"ok": True, "chat_id": cid, "user": uname}
            return {"ok": False, "error": "No messages found yet. Open your bot in Telegram and send /start or Hi first."}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def send_sync(self, text: str, cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Sends an alert message synchronously via Telegram, CallMeBot, or Meta Cloud API."""
        cfg = cfg or self.get_config()
        provider = str(cfg.get("provider") or "telegram").strip().lower()
        api_key = str(cfg.get("api_key") or "").strip()
        raw_target = str(cfg.get("phone") or "").strip()

        if provider == "telegram":
            if not api_key:
                return {"ok": False, "error": "Telegram Bot Token is required."}
            chat_id = raw_target
            if not chat_id:
                det = self.detect_telegram_chat_id(api_key)
                if not det.get("ok"):
                    return det
                chat_id = det["chat_id"]
                # Persist detected chat_id
                try:
                    self.update_config({"phone": chat_id, "api_key": api_key, "provider": "telegram"})
                except Exception:
                    pass
            try:
                resp = requests.post(
                    f"https://api.telegram.org/bot{api_key}/sendMessage",
                    json={"chat_id": chat_id, "text": text[:4096], "parse_mode": "Markdown"},
                    timeout=10,
                )
                if resp.status_code >= 400:
                    # Retry without Markdown parse_mode in case of special characters
                    resp = requests.post(
                        f"https://api.telegram.org/bot{api_key}/sendMessage",
                        json={"chat_id": chat_id, "text": text[:4096]},
                        timeout=10,
                    )
                if resp.status_code >= 400:
                    err = f"HTTP {resp.status_code}: {resp.text[:200]}"
                    self._last_error = err
                    return {"ok": False, "error": err}
                self._last_error = None
                self._sent_count += 1
                return {"ok": True, "provider": "telegram", "chat_id": chat_id}
            except Exception as exc:  # noqa: BLE001
                self._last_error = str(exc)
                return {"ok": False, "error": str(exc)}

        if provider == "openwa":
            base_url = str(cfg.get("openwa_url") or "http://127.0.0.1:2785").rstrip("/")
            owa_key = str(cfg.get("openwa_key") or api_key or "").strip()
            sess_id = str(cfg.get("openwa_session_id") or cfg.get("openwa_session") or "tradeai-6302033569").strip()
            digits = "".join(ch for ch in (cfg.get("openwa_phone") or raw_target or "916302033569") if ch.isdigit())
            if len(digits) == 10:
                digits = "91" + digits
            if not owa_key or not digits:
                return {"ok": False, "error": "OpenWA API Key and WhatsApp number are required."}
            try:
                resp = requests.post(
                    f"{base_url}/api/sessions/{sess_id}/messages/send-text",
                    headers={"X-API-Key": owa_key, "Content-Type": "application/json"},
                    json={"chatId": f"{digits}@c.us", "text": text[:4096]},
                    timeout=10,
                )
                if resp.status_code >= 400:
                    err = f"HTTP {resp.status_code}: {resp.text[:200]}"
                    self._last_error = err
                    return {"ok": False, "error": err}
                self._last_error = None
                self._sent_count += 1
                return {"ok": True, "provider": "openwa", "chat_id": f"{digits}@c.us"}
            except Exception as exc:  # noqa: BLE001
                self._last_error = str(exc)
                return {"ok": False, "error": str(exc)}

        phone = "".join(ch for ch in raw_target if ch.isdigit())
        if not phone or not api_key:
            return {"ok": False, "error": "Phone number and API Key/Token are required."}

        try:
            if provider == "meta_cloud":
                pn_id = str(cfg.get("phone_number_id") or "").strip()
                if not pn_id:
                    return {"ok": False, "error": "Meta Phone Number ID is required."}
                url = f"https://graph.facebook.com/v20.0/{pn_id}/messages"
                headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
                body = {
                    "messaging_product": "whatsapp",
                    "to": phone,
                    "type": "text",
                    "text": {"body": text[:4096]},
                }
                resp = requests.post(url, json=body, headers=headers, timeout=10)
            else:
                url = f"https://api.callmebot.com/whatsapp.php?phone={phone}&text={quote_plus(text[:1500])}&apikey={quote_plus(api_key)}"
                resp = requests.get(url, timeout=10)

            if resp.status_code >= 400:
                err = f"HTTP {resp.status_code}: {resp.text[:200]}"
                self._last_error = err
                return {"ok": False, "error": err}

            self._last_error = None
            self._sent_count += 1
            return {"ok": True, "provider": provider}
        except Exception as exc:  # noqa: BLE001
            self._last_error = str(exc)
            return {"ok": False, "error": str(exc)}

    def enqueue(self, event_key: str, text: str, dedup_key: Optional[str] = None, cooldown_sec: float = 60.0) -> bool:
        if event_key == "pro_alert" and not _ist_alert_window_open():
            return False
        cfg = self.get_config()
        tg_ok = bool(cfg.get("enabled") and cfg.get("phone") and cfg.get("api_key"))
        owa_ok = bool(cfg.get("openwa_enabled") and cfg.get("openwa_key") and cfg.get("openwa_phone"))
        if not tg_ok and not owa_ok:
            return False
        if not cfg.get("events", {}).get(event_key, True):
            return False

        now = time.time()
        if dedup_key:
            with self._lock:
                prev = self._dedup.get(dedup_key, 0.0)
                if now - prev < cooldown_sec:
                    return False
                self._dedup[dedup_key] = now

        try:
            self._queue.put_nowait(text)
            return True
        except queue.Full:
            return False

    def _run(self) -> None:
        while True:
            text = self._queue.get()
            try:
                now = time.time()
                wait = self.min_interval_sec - (now - self._last_sent_ts)
                if wait > 0:
                    time.sleep(wait)
                cfg = self.get_config()
                if cfg.get("enabled") and cfg.get("phone") and cfg.get("api_key"):
                    res = self.send_sync(text, cfg=cfg)
                    if not res.get("ok"):
                        self.log(f"[whatsapp] Alert send failed: {res.get('error')}")
                if cfg.get("openwa_enabled") and cfg.get("openwa_key") and cfg.get("openwa_phone"):
                    owa_cfg = {**cfg, "provider": "openwa"}
                    res_owa = self.send_sync(text, cfg=owa_cfg)
                    if not res_owa.get("ok"):
                        self.log(f"[openwa] Alert send failed: {res_owa.get('error')}")
            except Exception as exc:  # noqa: BLE001
                self.log(f"[whatsapp] Worker error: {exc!r}")
            finally:
                self._queue.task_done()

    # ── Formatted Event Helpers ──────────────────────────────────────────────

    def notify_scanner_signal(self, sig: Dict[str, Any]) -> bool:
        sym = str(sig.get("symbol") or "NIFTY").upper()
        direction = str(sig.get("direction") or (sig.get("signal") or {}).get("direction") or "").upper()
        spot = sig.get("spot_price")
        atm = sig.get("atm_option") or {}
        atm_sym = atm.get("tradingsymbol") or atm.get("symbol") or ""
        atm_ltp = atm.get("ltp")
        strat = sig.get("strategy_label") or sig.get("strategy") or sig.get("source") or "Scanner"
        score = sig.get("confluence_score") or sig.get("score")

        lines = [f"📊 *TradeAI Signal: {sym} ({direction})*", f"Strategy: {strat}"]
        if spot is not None:
            lines.append(f"Spot LTP: ₹{spot}")
        if atm_sym:
            lines.append(f"Option: {atm_sym}" + (f" @ ₹{atm_ltp}" if atm_ltp is not None else ""))
        if score is not None:
            lines.append(f"Score: {score}/100")
        return self.enqueue("scanner_signal", "\n".join(lines), dedup_key=f"sig:{sym}:{direction}", cooldown_sec=120.0)

    def notify_order_placed(self, info: Dict[str, Any]) -> bool:
        sym = info.get("tradingsymbol") or ""
        side = info.get("transaction_type") or ""
        qty = info.get("quantity") or ""
        acc = info.get("label") or info.get("account_id") or ""
        mode = "DRY RUN" if info.get("dry_run") else "LIVE"
        oid = info.get("order_id") or ""
        text = f"⚡ *Order {mode}*\n{side} {qty} × {sym}\nAccount: {acc}\nOrder ID: {oid}"
        return self.enqueue("order_placed", text)

    def notify_guardian_alert(self, alert: Dict[str, Any], account_id: str = "") -> bool:
        atype = alert.get("type") or "RISK_ALERT"
        reason = alert.get("reason") or ""
        text = f"🛡️ *Guardian Alert [{account_id or 'primary'}]*\nType: {atype}\n{reason}"
        return self.enqueue("guardian_alert", text, dedup_key=f"gd:{account_id}:{atype}:{reason[:30]}", cooldown_sec=15.0)

    def notify_chartink_alert(self, payload: Dict[str, Any]) -> bool:
        sym = payload.get("symbol") or ""
        px = payload.get("spot_price") or ""
        scan = payload.get("scan_name") or "Chartink Scan"
        direction = payload.get("direction") or "BULLISH"
        atm = payload.get("atm_option") or {}
        atm_txt = f"\nATM Option: {atm.get('tradingsymbol')} @ ₹{atm.get('ltp')}" if atm.get("tradingsymbol") else ""
        text = f"📡 *Chartink Alert ({direction})*\nScan: {scan}\nStock: {sym} @ ₹{px}{atm_txt}\n👉 Open dashboard for 1-Click Confirm"
        return self.enqueue("chartink", text, dedup_key=f"ci:{scan}:{sym}", cooldown_sec=60.0)
