"""Public corporate enquiry intake. Isolated from learner and tenant tables."""
from uuid import uuid4
from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field

from ...core import db, rate_limit
from ...core.config import get_settings
from ...core.crypto import encrypt_blob
from ...core.deps import client_ip_hash
from ...core.envelope import ok
from ...core.errors import err
from ...core import mailer, notify
import asyncpg

router = APIRouter(prefix="/api/v1/public", tags=["public"])


class EnquiryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=120)
    companyName: str | None = Field(default=None, min_length=1, max_length=200)
    contactName: str | None = Field(default=None, min_length=1, max_length=120)
    organisation: str | None = Field(default=None, min_length=1, max_length=200)
    enquiryType: str | None = Field(default=None, max_length=100)
    privacyAccepted: bool = False
    website: str | None = Field(default=None, max_length=200)
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=254)
    phone: str | None = Field(default=None, max_length=40)
    message: str = Field(min_length=10, max_length=5000)


@router.post("/enquiries", status_code=202)
async def create_enquiry(body: EnquiryIn, request: Request):
    if body.website:
        return ok({"status": "received"}, 202)
    if not body.privacyAccepted:
        raise err("VALIDATION_ERROR", field_errors={"privacyAccepted": "Consent is required."})
    company = body.organisation or body.companyName or "Website enquiry"
    contact = body.name or body.contactName
    if not contact:
        raise err("VALIDATION_ERROR", field_errors={"name": "Name is required."})
    if body.enquiryType and body.enquiryType not in (
        "ai_solutions", "student_training", "hr_consulting", "partnership", "other",
        "institution_pilot", "labs_waitlist", "learning_programs", "general"):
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
        if s.env == "production":
            raise err("SERVICE_UNAVAILABLE")
        async with db.tx(role="system") as conn:
            eid = uuid4()   # no RETURNING: only platform admins may read enquiries back (row-level security)
            await conn.execute(
                "INSERT INTO corporate_enquiries(id,company_name,contact_name,email_normalized,phone,message,enquiry_type)"
                " VALUES($1,$2,$3,$4,$5,$6,$7)",
                eid, company, contact, body.email.lower(), body.phone, body.message, body.enquiryType or "general")
    await notify.to_users(await notify.platform_admins(), "enquiry_received", f"New website enquiry from {contact[:80]}",
                          f"{(body.enquiryType or 'general').replace('_', ' ').capitalize()} · {company[:80]}",
                          "/app/admin/enquiries")
    if s.corporate_enquiry_notification_email:
        mailer.send_in_background("corporate_enquiry", s.corporate_enquiry_notification_email, {
            "name": contact,
            "email": body.email,
            "phone": body.phone or "",
            "organisation": company,
            "enquiryType": body.enquiryType or "general",
            "message": body.message,
        })
    return ok({"id": eid, "status": "received"}, 202)
