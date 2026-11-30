"""Public corporate enquiry intake. Isolated from learner and tenant tables."""
from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import db, rate_limit
from ...core.config import get_settings
from ...core.crypto import encrypt_blob
from ...core.deps import client_ip_hash
from ...core.envelope import ok
from ...core.errors import err
from ...core.config import get_settings
import asyncpg

router = APIRouter(prefix="/api/v1/public", tags=["public"])


class EnquiryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=120)
    companyName: str | None = Field(default=None, min_length=1, max_length=200)
    contactName: str | None = Field(default=None, min_length=1, max_length=120)
    organisation: str | None = Field(default=None, min_length=1, max_length=200)
    enquiryType: str | None = Field(default=None, max_length=100)
    privacyAccepted: bool | None = None
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    message: str = Field(min_length=10, max_length=5000)


@router.post("/enquiries", status_code=202)
async def create_enquiry(body: EnquiryIn, request: Request):
    if body.privacyAccepted is False:
        raise err("VALIDATION_ERROR", field_errors={"privacyAccepted": "Consent is required."})
    if body.privacyAccepted is None and body.companyName is None and body.contactName is None:
        raise err("VALIDATION_ERROR", field_errors={"privacyAccepted": "Consent is required."})
    company = body.organisation or body.companyName or "Website enquiry"
    contact = body.contactName or body.name
    if not contact:
        raise err("VALIDATION_ERROR", field_errors={"name": "Name is required."})
    if body.enquiryType and body.enquiryType not in (
        "institution_pilot", "hr_consulting", "labs_waitlist", "learning_programs", "general"):
        raise err("VALIDATION_ERROR", field_errors={"enquiryType": "Unknown enquiry type."})
    ip = client_ip_hash(request)
    await rate_limit.check(f"enquiry:ip:{ip}", 5, 3600)
    s = get_settings()
    dsn = s.corporate_database_url
    if dsn:
        conn = await asyncpg.connect(dsn)
        try:
            eid = await conn.fetchval(
                "INSERT INTO corporate_web.public_enquiries"
                "(name,email_encrypted,phone_encrypted,organisation,enquiry_type,message_encrypted,consent_at)"
                " VALUES($1,$2,$3,$4,$5,$6,now()) RETURNING id",
                contact, encrypt_blob(body.email.lower().encode()),
                encrypt_blob(body.phone.encode()) if body.phone else None,
                company, body.enquiryType or "general",
                encrypt_blob(body.message.encode()))
        finally:
            await conn.close()
    else:
        async with db.tx(role="system") as conn:
            eid = await conn.fetchval(
                "INSERT INTO corporate_enquiries(company_name,contact_name,email_normalized,phone,message)"
                " VALUES($1,$2,$3,$4,$5) RETURNING id",
                company, contact, body.email.lower(), body.phone, body.message)
    return ok({"id": eid, "status": "received"}, 201)
