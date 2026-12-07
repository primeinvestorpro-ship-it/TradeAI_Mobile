"""
phone_auth.py — Phone-number + OTP authentication gate for TradeAi Pro.

Protects the web UI and all /api/* routes when AUTH_PHONE_NUMBERS is configured.
Delivers 6-digit cryptographic OTPs via Telegram (using the configured bot) or
SMS (Fast2SMS / Twilio if configured), with optional AUTH_PASSCODE backup.
"""

from __future__ import annotations

import hmac
import os
import secrets
import threading
import time
from typing import Any, Callable, Dict, List, Optional

import requests


def normalize_phone(raw: str) -> str:
    """Return digits-only phone string."""
    return "".join(ch for ch in str(raw or "") if ch.isdigit())


def _phone_matches(candidate: str, allowed: str) -> bool:
    c = normalize_phone(candidate)
    a = normalize_phone(allowed)
    if not c or not a:
        return False
    if c == a:
        return True
    # Allow 10-digit Indian mobile number to match 91XXXXXXXXXX and vice versa
    if len(c) == 10 and len(a) == 12 and a.startswith("91") and a[2:] == c:
        return True
    if len(a) == 10 and len(c) == 12 and c.startswith("91") and c[2:] == a:
        return True
    return False


def get_or_create_secret_key(data_dir: str) -> str:
    env_key = (os.environ.get("FLASK_SECRET_KEY") or "").strip()
    if env_key:
        return env_key
    os.makedirs(data_dir, exist_ok=True)
    path = os.path.join(data_dir, ".flask_secret")
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as fh:
                val = fh.read().strip()
            if len(val) >= 32:
                return val
        except Exception:
            pass
    val = secrets.token_hex(32)
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(val)
    except Exception:
        pass
    return val


class PhoneAuthManager:
    """Thread-safe OTP + passcode authentication manager."""

    def __init__(
        self,
        notifier_getter: Optional[Callable[[], Any]] = None,
        otp_ttl_sec: int = 300,
        resend_cooldown_sec: int = 30,
        max_attempts: int = 5,
    ) -> None:
        self.notifier_getter = notifier_getter
        self.otp_ttl_sec = otp_ttl_sec
        self.resend_cooldown_sec = resend_cooldown_sec
        self.max_attempts = max_attempts
        self._lock = threading.Lock()
        self._otps: Dict[str, Dict[str, Any]] = {}

    def allowed_phones(self) -> List[str]:
        raw = os.environ.get("AUTH_PHONE_NUMBERS") or ""
        return [normalize_phone(p) for p in raw.split(",") if normalize_phone(p)]

    def is_enabled(self) -> bool:
        return len(self.allowed_phones()) > 0

    def is_phone_authorized(self, phone: str) -> bool:
        return any(_phone_matches(phone, allowed) for allowed in self.allowed_phones())

    def _canonical_phone(self, phone: str) -> str:
        for allowed in self.allowed_phones():
            if _phone_matches(phone, allowed):
                return allowed
        return normalize_phone(phone)

    def _deliver_otp(self, phone: str, otp: str) -> Dict[str, Any]:
        # 1. Fast2SMS (if configured)
        f2s_key = (os.environ.get("FAST2SMS_API_KEY") or "").strip()
        if f2s_key:
            try:
                num10 = phone[-10:]
                resp = requests.post(
                    "https://www.fast2sms.com/dev/bulkV2",
                    headers={"authorization": f2s_key},
                    json={"route": "otp", "variables_values": otp, "numbers": num10},
                    timeout=10,
                )
                if resp.status_code < 400 and resp.json().get("return"):
                    return {"ok": True, "channel": "sms"}
            except Exception:
                pass

        # 2. Twilio (if configured)
        tw_sid = (os.environ.get("TWILIO_ACCOUNT_SID") or "").strip()
        tw_tok = (os.environ.get("TWILIO_AUTH_TOKEN") or "").strip()
        tw_from = (os.environ.get("TWILIO_FROM_NUMBER") or "").strip()
        if tw_sid and tw_tok and tw_from:
            try:
                to_num = f"+{phone}" if not phone.startswith("+") else phone
                resp = requests.post(
                    f"https://api.twilio.com/2010-04-01/Accounts/{tw_sid}/Messages.json",
                    auth=(tw_sid, tw_tok),
                    data={"From": tw_from, "To": to_num, "Body": f"TradeAi Pro Login OTP: {otp} (valid 5 min)"},
                    timeout=10,
                )
                if resp.status_code < 400:
                    return {"ok": True, "channel": "sms"}
            except Exception:
                pass

        # 3. Telegram Bot (already configured in TradeAi Pro)
        notifier = self.notifier_getter() if self.notifier_getter else None
        if notifier is not None:
            try:
                cfg = notifier.get_config()
                if cfg.get("provider") == "telegram" and cfg.get("api_key") and cfg.get("phone"):
                    res = notifier.send_sync(
                        f"🔐 *TradeAi Pro Login OTP*\nPhone: `+{phone}`\nOTP: *{otp}*\nValid for 5 minutes.",
                        cfg=cfg,
                    )
                    if res.get("ok"):
                        return {"ok": True, "channel": "telegram"}
            except Exception:
                pass

        # 4. If AUTH_PASSCODE is set in .env, user can verify with passcode
        if (os.environ.get("AUTH_PASSCODE") or "").strip():
            return {"ok": True, "channel": "passcode"}

        return {
            "ok": False,
            "error": "No OTP delivery channel configured. Configure Telegram Bot, SMS API, or AUTH_PASSCODE in .env.",
        }

    def request_otp(self, raw_phone: str) -> Dict[str, Any]:
        if not self.is_phone_authorized(raw_phone):
            return {"ok": False, "error": "Unauthorized phone number."}

        canon = self._canonical_phone(raw_phone)
        now = time.time()
        with self._lock:
            existing = self._otps.get(canon)
            if existing and (now - existing["created_at"] < self.resend_cooldown_sec):
                wait = int(self.resend_cooldown_sec - (now - existing["created_at"])) + 1
                return {"ok": False, "error": f"Please wait {wait}s before requesting another OTP."}

            otp = str(secrets.randbelow(900000) + 100000)
            self._otps[canon] = {
                "otp": otp,
                "created_at": now,
                "expires_at": now + self.otp_ttl_sec,
                "attempts": 0,
            }

        delivery = self._deliver_otp(canon, otp)
        if not delivery.get("ok"):
            return delivery
        return {"ok": True, "channel": delivery.get("channel", "otp"), "expires_in": self.otp_ttl_sec}

    def verify(self, raw_phone: str, code: str) -> Dict[str, Any]:
        if not self.is_phone_authorized(raw_phone):
            return {"ok": False, "error": "Unauthorized phone number."}

        canon = self._canonical_phone(raw_phone)
        submitted = str(code or "").strip()
        if not submitted:
            return {"ok": False, "error": "Enter the 6-digit OTP or passcode."}

        # Optional static backup passcode from .env
        backup_pass = (os.environ.get("AUTH_PASSCODE") or "").strip()
        if backup_pass and hmac.compare_digest(submitted, backup_pass):
            with self._lock:
                self._otps.pop(canon, None)
            return {"ok": True, "phone": canon, "method": "passcode"}

        now = time.time()
        with self._lock:
            rec = self._otps.get(canon)
            if not rec:
                return {"ok": False, "error": "No active OTP. Request a new OTP first."}
            if now > rec["expires_at"]:
                self._otps.pop(canon, None)
                return {"ok": False, "error": "OTP expired. Request a new OTP."}
            if rec["attempts"] >= self.max_attempts:
                self._otps.pop(canon, None)
                return {"ok": False, "error": "Too many failed attempts. Request a new OTP."}
            rec["attempts"] += 1
            if not hmac.compare_digest(submitted, rec["otp"]):
                rem = self.max_attempts - rec["attempts"]
                return {"ok": False, "error": f"Invalid OTP ({rem} attempt(s) left)."}
            self._otps.pop(canon, None)
            return {"ok": True, "phone": canon, "method": "otp"}
