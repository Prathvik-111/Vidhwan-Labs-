"""Transactional email via the internal Nodemailer service (mail-service/).

Requests are signed exactly as mail-service/src/signature.js verifies them:
    X-Mail-Timestamp: <unix seconds>
    X-Mail-Signature: hex(HMAC-SHA256(MAIL_SERVICE_SECRET, "<timestamp>.<raw body>"))

Auth endpoints call ``send_in_background`` so the HTTP response never waits on (or reveals, through timing)
whether an email was sent. Delivery failures are logged without the recipient address or the email content.
"""
import asyncio
import hashlib
import hmac
import json
import logging
import time
from collections.abc import Awaitable, Callable

import httpx

from .config import get_settings
from .context import request_id_var

log = logging.getLogger(__name__)

Sender = Callable[[str, str, dict], Awaitable[None]]


def sign(secret: str, timestamp: str, body: bytes) -> str:
    return hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()


_client: httpx.AsyncClient | None = None


def _http() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=3.0))
    return _client


async def _send_via_service(template: str, to: str, data: dict) -> None:
    s = get_settings()
    if not s.mail_service_url or not s.mail_service_secret:
        # Development without the mail service: say so loudly, but never print the token/code.
        log.warning("mail service not configured; '%s' email was not sent", template)
        return
    body = json.dumps({"template": template, "to": to, "data": data}, separators=(",", ":")).encode()
    ts = str(int(time.time()))
    headers = {"content-type": "application/json", "x-mail-timestamp": ts,
               "x-mail-signature": sign(s.mail_service_secret, ts, body)}
    rid = request_id_var.get()
    if rid and rid != "-":
        headers["x-request-id"] = rid
    url = s.mail_service_url.rstrip("/") + "/v1/send"
    for attempt in range(2):            # one retry for a transient failure; never a retry storm
        try:
            r = await _http().post(url, content=body, headers=headers)
        except httpx.HTTPError as e:
            log.warning("mail service unreachable (%s), template=%s attempt=%d", type(e).__name__, template, attempt + 1)
            continue
        if r.status_code == 200:
            return
        if r.status_code < 500:          # 4xx = our request is wrong; retrying will not help
            log.error("mail service rejected '%s': %s %s", template, r.status_code, r.text[:200])
            return
        log.warning("mail service error %s for '%s', attempt=%d", r.status_code, template, attempt + 1)
    log.error("email '%s' not delivered after retry", template)


_sender: Sender = _send_via_service
_pending: set[asyncio.Task] = set()     # strong refs: asyncio only keeps weak references to tasks


def set_sender(sender: Sender | None) -> None:
    """Tests replace delivery with a capture function; None restores the real sender."""
    global _sender
    _sender = sender or _send_via_service


async def send(template: str, to: str, data: dict) -> None:
    try:
        await _sender(template, to, data)
    except Exception:  # noqa: BLE001 - email must never break the request that triggered it
        log.exception("unexpected error sending '%s' email", template)


def send_in_background(template: str, to: str, data: dict) -> None:
    task = asyncio.get_running_loop().create_task(send(template, to, data))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


async def drain() -> None:
    """Wait for queued emails (tests, and graceful shutdown)."""
    if _pending:
        await asyncio.gather(*list(_pending), return_exceptions=True)
