import asyncio
import hashlib
import hmac
import json
from types import SimpleNamespace

import app.services.webhook as webhook_service
from app.services.webhook import build_webhook_payload, serialize_payload, sign_payload


def test_sign_payload_deterministic():
    payload = '{"event":"payment.success"}'
    secret = "testsecret123"

    sig1 = sign_payload(payload, secret)
    sig2 = sign_payload(payload, secret)

    expected = hmac.new(
        secret.encode(), payload.encode(), hashlib.sha256
    ).hexdigest()

    assert sig1 == sig2 == expected
    assert len(sig1) == 64


def test_sign_payload_different_secret_differs():
    payload = '{"event":"payment.success"}'
    assert sign_payload(payload, "secret-a") != sign_payload(payload, "secret-b")


def test_build_webhook_payload_shape():
    data = {"checkoutRequestId": "ws_CO_123", "status": "SUCCESS"}
    payload = build_webhook_payload("payment.success", data)

    assert payload["event"] == "payment.success"
    assert "timestamp" in payload
    assert payload["data"] == data


def test_serialize_payload_is_compact_and_preserves_unicode():
    serialized = serialize_payload({"event": "payment.success", "data": {"note": "café"}})
    assert serialized == '{"event":"payment.success","data":{"note":"café"}}'


def test_serialize_payload_roundtrip_matches_for_replay():
    payload = build_webhook_payload("payment.success", {"reference": "DLV-ORD-7"})
    serialized = serialize_payload(payload)
    assert serialize_payload(json.loads(serialized)) == serialized


def test_send_webhook_signs_the_exact_bytes_it_sends(monkeypatch):
    captured = {}

    class FakeResponse:
        status_code = 200
        text = "ok"

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, url, **kwargs):
            captured["url"] = url
            captured["kwargs"] = kwargs
            return FakeResponse()

    monkeypatch.setattr(webhook_service.httpx, "AsyncClient", FakeClient)

    secret = "testsecret123"
    payload_string = serialize_payload(
        build_webhook_payload("payment.success", {"reference": "DLV-ORD-7"})
    )
    webhook = SimpleNamespace(secret=secret, url="https://example.test/hook")

    result = asyncio.run(
        webhook_service._send_webhook(webhook, payload_string, "payment.success")
    )

    assert result["success"] is True
    raw = captured["kwargs"]["content"]
    assert raw == payload_string.encode("utf-8")
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    assert captured["kwargs"]["headers"]["X-Webhook-Signature"] == expected