"""One error type for the whole API. Codes + statuses come from the contract's error registry."""

CODES: dict[str, tuple[int, str]] = {
    "VALIDATION_ERROR": (422, "One or more fields are invalid."),
    "UNAUTHENTICATED": (401, "Authentication required."),
    "INVALID_CREDENTIALS": (401, "Invalid email or password."),
    "ACCOUNT_SUSPENDED": (403, "This account cannot be used right now."),
    "EMAIL_NOT_VERIFIED": (403, "Confirm your email address to sign in."),
    "FORBIDDEN": (403, "You do not have access to this action."),
    "NOT_FOUND": (404, "Resource not found."),
    "CONFLICT": (409, "The request conflicts with the current state."),
    "IDEMPOTENCY_KEY_REUSED": (409, "This idempotency key was used with a different request."),
    "STALE_WRITE": (409, "A newer version of this data exists."),
    "INVALID_STATE_TRANSITION": (409, "This status change is not allowed."),
    "CONSENT_REQUIRED": (409, "Required consent is missing."),
    "PACK_DISABLED": (409, "This pack is not available."),
    "PACK_VERSION_CONFLICT": (409, "The pack version has changed."),
    "ASSESSMENT_CLOSED": (409, "This assessment is closed."),
    "RATE_LIMITED": (429, "Too many requests. Please try again later."),
    "QUOTA_EXCEEDED": (429, "Usage budget is currently unavailable."),
    "INVALID_INVITE": (400, "This invitation is not valid."),
    "INVALID_CURSOR": (400, "Invalid pagination cursor."),
    "PLAN_CONFIGURATION_INVALID": (422, "Plan configuration is not valid for this pack."),
    "UNSUPPORTED_MEDIA": (422, "Unsupported file type or size."),
    "SANDBOX_UNAVAILABLE": (503, "Code runner is unavailable."),
    "AI_UNAVAILABLE": (503, "AI help is unavailable right now."),
    "INTERNAL_ERROR": (500, "Something went wrong."),
}


class AppError(Exception):
    def __init__(self, code, message=None, *, status=None, field_errors=None, details=None, headers=None):
        default_status, default_msg = CODES[code]
        self.code = code
        self.status = status or default_status
        self.message = message or default_msg
        self.field_errors = field_errors
        self.details = details
        self.headers = headers
        super().__init__(self.message)


def err(code: str, message: str | None = None, **kw) -> AppError:
    return AppError(code, message, **kw)
