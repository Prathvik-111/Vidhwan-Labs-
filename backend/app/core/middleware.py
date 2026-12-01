"""Request id + security headers + body-size cap + opaque 500s."""
import logging
import re
import uuid
import time

from starlette.middleware.base import BaseHTTPMiddleware

from .context import request_id_var
from .envelope import error_response
from .metrics import observe_request

log = logging.getLogger("api")
_RID = re.compile(r"^[A-Za-z0-9._-]{8,128}$")
MAX_BODY = 1_000_000
_DOCS = ("/docs", "/redoc", "/openapi.json")


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        rid = request.headers.get("x-request-id", "")
        started = time.perf_counter()
        if not _RID.fullmatch(rid):
            rid = str(uuid.uuid4())
        token = request_id_var.set(rid)
        try:
            cl = request.headers.get("content-length", "")
            if cl.isdigit() and int(cl) > MAX_BODY:
                response = error_response("VALIDATION_ERROR", "Request body is too large.", status=413)
            else:
                try:
                    response = await call_next(request)
                except Exception:
                    log.exception("unhandled error request_id=%s path=%s", rid, request.url.path)
                    response = error_response("INTERNAL_ERROR")  # never leaks SQL / stack traces
        finally:
            request_id_var.reset(token)
        route = getattr(request.scope.get("route"), "path", request.url.path)
        observe_request(request.method, route, response.status_code, time.perf_counter() - started)
        h = response.headers
        h["X-Request-Id"] = rid
        h["X-Content-Type-Options"] = "nosniff"
        h["Referrer-Policy"] = "no-referrer"
        h["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        h.setdefault("Cache-Control", "no-store")
        if not request.url.path.startswith(_DOCS):
            h.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")   # web pages set their own
        return response
