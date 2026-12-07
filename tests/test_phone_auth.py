import app as app_mod


class _FakeTelegramNotifier:
    def __init__(self):
        self.sent = []

    def get_config(self):
        return {"provider": "telegram", "api_key": "bot123:xyz", "phone": "999999"}

    def send_sync(self, text, cfg=None):
        self.sent.append(text)
        return {"ok": True}


def test_phone_auth_blocks_unauthenticated_and_allows_verified_otp(monkeypatch):
    monkeypatch.setenv("AUTH_PHONE_NUMBERS", "919876543210")
    monkeypatch.setenv("AUTH_PASSCODE", "")
    fake_tg = _FakeTelegramNotifier()
    app_mod.PHONE_AUTH.notifier_getter = lambda: fake_tg
    app_mod.PHONE_AUTH._otps.clear()
    app_mod.app.config["FORCE_PHONE_AUTH"] = True
    try:
        client = app_mod.app.test_client()

        # Unauthenticated HTML request redirects to /auth/login
        r_html = client.get("/", follow_redirects=False)
        assert r_html.status_code == 302
        assert "/auth/login" in r_html.headers["Location"]

        # Unauthenticated API request returns 401
        r_api = client.get("/api/pro/health")
        assert r_api.status_code == 401

        # Unauthorized phone is rejected
        r_bad = client.post("/auth/send-otp", json={"phone": "911111111111"})
        assert r_bad.status_code == 403

        # Authorized 10-digit phone matches 91-prefixed allowed number
        r_send = client.post("/auth/send-otp", json={"phone": "9876543210"})
        assert r_send.status_code == 200
        assert r_send.get_json()["channel"] == "telegram"
        assert len(fake_tg.sent) == 1

        # Extract OTP from Telegram message and verify
        otp = [tok.strip("*") for tok in fake_tg.sent[0].split() if tok.strip("*").isdigit() and len(tok.strip("*")) == 6][0]

        # Wrong OTP fails
        r_wrong = client.post("/auth/verify-otp", json={"phone": "9876543210", "code": "000000"})
        assert r_wrong.status_code == 400

        # Correct OTP unlocks session
        r_ok = client.post("/auth/verify-otp", json={"phone": "9876543210", "code": otp})
        assert r_ok.status_code == 200
        assert client.get("/api/pro/health").status_code == 200

        # Logout re-locks
        client.post("/auth/logout")
        assert client.get("/api/pro/health").status_code == 401
    finally:
        app_mod.app.config["FORCE_PHONE_AUTH"] = False
        app_mod.PHONE_AUTH.notifier_getter = lambda: getattr(app_mod, "WHATSAPP_NOTIFIER", None)
        app_mod.PHONE_AUTH._otps.clear()
