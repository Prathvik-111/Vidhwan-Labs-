import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

from starlette.requests import Request

from app.modules.tenants import public
from app.modules.tenants.public import EnquiryIn


def _request():
    return Request({
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/v1/public/enquiries",
        "raw_path": b"/api/v1/public/enquiries",
        "query_string": b"",
        "headers": [],
        "client": ("127.0.0.1", 1234),
        "server": ("localhost", 8000),
    })


def test_public_enquiry_uses_frontend_contract_and_notifies_admin(monkeypatch):
    settings = SimpleNamespace(
        env="development",
        corporate_database_url="postgresql://corp:password@localhost/enquiries",
        corporate_enquiry_notification_email="admin@example.com",
    )
    monkeypatch.setattr(public, "get_settings", lambda: settings)
    monkeypatch.setattr(public, "client_ip_hash", lambda _request: "test-ip")
    monkeypatch.setattr(public, "encrypt_blob", lambda _value: "encrypted")

    async def allow_rate_limit(*_args, **_kwargs):
        return None

    monkeypatch.setattr(public.rate_limit, "check", allow_rate_limit)
    inserted = []

    class Connection:
        async def fetchval(self, query, *args):
            inserted.append((query, args))
            return uuid4()

        async def close(self):
            return None

    async def connect(_dsn):
        return Connection()

    monkeypatch.setattr(public.asyncpg, "connect", connect)

    async def no_admins():
        return []
    monkeypatch.setattr(public.notify, "platform_admins", no_admins)
    sent = []
    monkeypatch.setattr(public.mailer, "send_in_background", lambda *args: sent.append(args))

    body = EnquiryIn(**{
        "name": "Test Person",
        "email": "person@example.com",
        "phone": None,
        "organisation": "Example College",
        "enquiryType": "partnership",
        "message": "We would like to discuss a student workshop.",
        "privacyAccepted": True,
        "website": "",
    })
    response = asyncio.run(public.create_enquiry(body, _request()))

    assert response.status_code == 202
    assert json.loads(response.body)["data"]["status"] == "received"
    assert "corporate_web.public_enquiries" in inserted[0][0]
    assert len(sent) == 1
    template, recipient, data = sent[0]
    assert template == "corporate_enquiry"
    assert recipient == "admin@example.com"
    assert data["email"] == "person@example.com"


def test_public_enquiry_honeypot_is_neutral_and_not_notified(monkeypatch):
    sent = []
    monkeypatch.setattr(public.mailer, "send_in_background", lambda *args: sent.append(args))

    body = EnquiryIn(**{
        "name": "Bot",
        "email": "bot@example.com",
        "enquiryType": "other",
        "message": "A message that meets the minimum length.",
        "privacyAccepted": True,
        "website": "https://spam.example",
    })
    response = asyncio.run(public.create_enquiry(body, _request()))

    assert response.status_code == 202
    assert json.loads(response.body)["data"]["status"] == "received"
    assert sent == []
