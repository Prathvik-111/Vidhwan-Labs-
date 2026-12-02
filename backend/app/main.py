"""App factory: wires middleware, error handlers and module routers. Run: uvicorn app.main:app"""
import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import APIRouter, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .core import db, mailer
from .core.config import get_settings
from .core.envelope import error_response
from .core.errors import AppError
from .core.metrics import render as render_metrics
from .core.middleware import RequestContextMiddleware
from .modules.appapi.activities import router as app_activities_router
from .modules.appapi.assessments import router as app_assessments_router
from .modules.appapi.enquiries import router as app_enquiries_router
from .modules.appapi.notifications import router as app_notifications_router
from .modules.appapi.files import router as app_files_router
from .modules.appapi.learner import router as app_learner_router
from .modules.appapi.people import router as app_people_router
from .modules.appapi.staff import router as app_staff_router
from .modules.auth.router import router as auth_router
from .modules.gateway.conversations import router as conversations_router
from .modules.gateway.router import router as gateway_router
from .modules.learning.activities import router as activities_router
from .modules.learning.assessments import router as assessments_router
from .modules.learning.code import router as code_router
from .modules.learning.plans import router as plans_router
from .modules.learning.progress import router as progress_router
from .modules.packs.router import router as packs_router
from .modules.tenants.coach import router as coach_router
from .modules.tenants.public import router as public_router
from .modules.tenants.router import router as tenants_router
from .modules.users.router import router as users_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")


log = logging.getLogger(__name__)


def create_app() -> FastAPI:
    s = get_settings()
    prod = s.env == "production"

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await db.init_pool()
        yield
        await mailer.drain()          # let queued auth emails finish before shutting down
        await db.close_pool()

    app = FastAPI(title="Vidhwan Labs Coaching API", version="1.0.0", lifespan=lifespan,
                  docs_url=None if prod else "/docs", redoc_url=None, openapi_url=None if prod else "/openapi.json")
    app.add_middleware(RequestContextMiddleware)
    if s.cors_list:  # added last => outermost, so preflight and error responses carry CORS headers
        app.add_middleware(CORSMiddleware, allow_origins=s.cors_list, allow_credentials=True,
                           allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                           allow_headers=["Authorization", "Content-Type", "X-Request-Id", "Idempotency-Key", "X-Tenant-Id"],
                           expose_headers=["X-Request-Id", "Retry-After"])

    @app.exception_handler(AppError)
    async def _app_error(_: Request, e: AppError):
        return error_response(e.code, e.message, e.status, e.field_errors, e.details, e.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, e: RequestValidationError):
        fe = {}
        for x in e.errors():
            key = ".".join(str(p) for p in x["loc"][1:]) or str(x["loc"][0])
            fe[key] = str(x["msg"]).removeprefix("Value error, ")   # never echo the submitted value back
        return error_response("VALIDATION_ERROR", field_errors=fe)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, e: StarletteHTTPException):
        code = {401: "UNAUTHENTICATED", 403: "FORBIDDEN", 404: "NOT_FOUND"}.get(e.status_code, "VALIDATION_ERROR")
        return error_response(code, status=e.status_code)

    api = APIRouter(prefix="/api/v1")
    # app_learner_router first: where the app contract and older routes share a path, the contract wins (ADR 12)
    for r in (app_learner_router, app_assessments_router, app_activities_router, app_staff_router, app_files_router, app_people_router, app_enquiries_router, app_notifications_router, auth_router, users_router, tenants_router, coach_router, packs_router, assessments_router, activities_router,
              code_router, conversations_router, plans_router, progress_router, gateway_router):
        api.include_router(r)
    app.include_router(api)
    app.include_router(public_router)

    @app.get("/healthz", include_in_schema=False)   # liveness: process is up (no dependencies, no data)
    async def healthz():
        return {"status": "ok"}

    @app.get("/readyz", include_in_schema=False)    # readiness: critical database dependency is reachable
    async def readyz():
        up = await db.ping()
        return error_response("INTERNAL_ERROR", "Not ready.", 503) if not up else {"status": "ready"}

    @app.get("/metrics", include_in_schema=False)
    async def metrics():
        if not s.metrics_enabled:
            raise StarletteHTTPException(status_code=404)
        body = render_metrics()
        return PlainTextResponse(body, media_type="text/plain; version=0.0.4")

    if getattr(s, "static_dir", ""):
        _mount_website(app, Path(s.static_dir))
    return app


# Same policy as public/_headers, with the API on the same origin.
WEB_CSP = ("default-src 'self'; script-src 'self' https://www.googletagmanager.com; "
           "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
           "img-src 'self' data: https://www.google-analytics.com https://www.googletagmanager.com; "
           "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com; "
           "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")


def _mount_website(app: FastAPI, root: Path) -> None:
    """Serve the static build (website + learning app) for every path the API does not own. Registered last, so
    API routes, /healthz and /readyz always win. Unknown paths get index.html (the client router handles them)."""
    root = root.resolve()
    index = root / "index.html"
    if not index.is_file():
        log.warning("STATIC_DIR %s has no index.html; website not served", root)
        return

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def website(path: str):
        if path == "api" or path.startswith("api/"):
            return error_response("NOT_FOUND")
        target = (root / path).resolve() if path else index
        if not (target.is_file() and target.is_relative_to(root)):
            target = index
        immutable = target.parent.name == "assets"
        headers = {"Content-Security-Policy": WEB_CSP, "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
                   "Referrer-Policy": "strict-origin-when-cross-origin",
                   "Cache-Control": "public, max-age=31536000, immutable" if immutable else "no-cache"}
        return FileResponse(target, headers=headers)


app = create_app()
