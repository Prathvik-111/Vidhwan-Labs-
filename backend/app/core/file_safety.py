"""MIME/spoof, malware and PDF extraction safety helpers."""
from __future__ import annotations

import socket
from io import BytesIO

import httpx
from pypdf import PdfReader

from .config import get_settings


ALLOWED_FILE_TYPES = {
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "text/plain",
}


def extract_pdf_text(data: bytes, max_chars: int = 100_000) -> str:
    reader = PdfReader(BytesIO(data), strict=True)
    if getattr(reader, "is_encrypted", False):
        raise ValueError("Encrypted PDFs are not supported")
    text = "\n".join((page.extract_text() or "") for page in reader.pages)
    if len(text) > max_chars:
        text = text[:max_chars]
    return text


def _clamd_scan(data: bytes) -> tuple[bool, str]:
    s = get_settings()
    if not s.clamav_host:
        return True, "scanner_not_configured"
    with socket.create_connection((s.clamav_host, s.clamav_port), timeout=10) as sock:
        sock.sendall(b"zINSTREAM\0")
        chunk_size = 8192
        for i in range(0, len(data), chunk_size):
            chunk = data[i:i + chunk_size]
            sock.sendall(len(chunk).to_bytes(4, "big") + chunk)
        sock.sendall(b"\0\0\0\0")
        sock.shutdown(socket.SHUT_WR)
        response = b""
        while True:
            part = sock.recv(4096)
            if not part:
                break
            response += part
    text = response.decode("utf-8", "replace").strip()
    if "FOUND" in text:
        return False, "malware_detected"
    if "OK" not in text:
        return False, "scanner_error"
    return True, "clean"


async def scan_file(data: bytes) -> tuple[bool, str]:
    s = get_settings()
    if s.virus_scan_endpoint:
        try:
            async with httpx.AsyncClient(timeout=15) as client:
                r = await client.post(s.virus_scan_endpoint, content=data)
            if r.status_code == 200:
                d = r.json()
                return bool(d.get("clean")), str(d.get("reason", "clean"))
            return False, "scanner_error"
        except httpx.HTTPError:
            return False, "scanner_error"
    try:
        return _clamd_scan(data)
    except (OSError, TimeoutError):
        if s.env == "production":
            return False, "scanner_unavailable"
        return True, "scanner_not_configured"
