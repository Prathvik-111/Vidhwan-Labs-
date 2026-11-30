"""Success/error envelopes exactly as the contract's canonical registry defines them."""
from datetime import datetime, timezone
from decimal import Decimal

from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response

from .context import request_id_var
from .errors import CODES

_ENC = {
    datetime: lambda d: d.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
    Decimal: str,  # money/score decimals never become floats on the wire
}


def to_json(obj):
    return jsonable_encoder(obj, custom_encoder=_ENC)


def ok(data=None, status: int = 200, headers: dict | None = None, **meta):
    if status == 204:
        return Response(status_code=204, headers=headers)
    body = {"data": to_json(data), "meta": {"requestId": request_id_var.get(), **to_json(meta)}}
    return JSONResponse(body, status_code=status, headers=headers)


def error_response(code, message=None, status=None, field_errors=None, details=None, headers=None):
    default_status, default_msg = CODES[code]
    err_body: dict = {"code": code, "message": message or default_msg}
    if field_errors:
        err_body["fieldErrors"] = field_errors
    if details:
        err_body["details"] = to_json(details)
    return JSONResponse({"error": err_body, "meta": {"requestId": request_id_var.get()}},
                        status_code=status or default_status, headers=headers)
