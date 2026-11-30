"""Aggregate coach dashboard and export endpoints."""
import csv
import io
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from ...core import db
from ...core.deps import Ctx, require_roles
from ...core.envelope import ok
from ...core.errors import err

router = APIRouter(prefix="", tags=["coach"])


async def _dashboard(conn, ctx: Ctx) -> dict:
    profile_filter = ""
    args = ()
    if ctx.role == "coach":
        rows = await conn.fetch(
            "SELECT p.id,u.display_name,u.preferred_language,m.role, "
            "count(a.id) AS assessments, count(ap.id) AS attempts "
            "FROM learner_pack_profiles p "
            "JOIN memberships m ON m.id=p.membership_id JOIN users u ON u.id=m.user_id "
            "LEFT JOIN assessments a ON a.learner_pack_profile_id=p.id "
            "LEFT JOIN attempts ap ON ap.learner_pack_profile_id=p.id "
            "WHERE EXISTS (SELECT 1 FROM cohort_memberships cl "
            "JOIN cohort_memberships cc ON cc.cohort_id=cl.cohort_id AND cc.cohort_role='coach' "
            "JOIN memberships mc ON mc.id=cc.membership_id AND mc.user_id=$1 "
            "WHERE cl.membership_id=p.membership_id) "
            "GROUP BY p.id,u.display_name,u.preferred_language,m.role ORDER BY u.display_name",
            ctx.user_id)
    else:
        rows = await conn.fetch(
            "SELECT p.id,u.display_name,u.preferred_language,m.role,"
            " count(DISTINCT a.id) AS assessments,count(ap.id) AS attempts "
            "FROM learner_pack_profiles p "
            "JOIN memberships m ON m.id=p.membership_id JOIN users u ON u.id=m.user_id "
            "LEFT JOIN assessments a ON a.learner_pack_profile_id=p.id "
            "LEFT JOIN attempts ap ON ap.learner_pack_profile_id=p.id "
            "GROUP BY p.id,u.display_name,u.preferred_language,m.role ORDER BY u.display_name")
    return {"generatedAt": date.today().isoformat(),
            "learners": [{"profileId": r["id"], "displayName": r["display_name"],
                          "language": r["preferred_language"], "assessments": r["assessments"],
                          "attempts": r["attempts"]} for r in rows]}


@router.get("/coaches/dashboard")
async def dashboard(ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    return ok(data)


def _csv_bytes(data: dict) -> bytes:
    out = io.StringIO(newline="")
    w = csv.writer(out)
    w.writerow(["profileId", "displayName", "language", "assessments", "attempts"])
    for r in data["learners"]:
        w.writerow([r["profileId"], r["displayName"], r["language"], r["assessments"], r["attempts"]])
    return out.getvalue().encode("utf-8")


def _pdf_bytes(data: dict) -> bytes:
    lines = ["Vidhwan Labs Coach Dashboard", f"Generated: {data['generatedAt']}"]
    lines += [f"{r['displayName']}: {r['assessments']} assessments, {r['attempts']} attempts"
              for r in data["learners"]]
    escaped = []
    for i, line in enumerate(lines):
        escaped.append(f"BT /F1 12 Tf 72 {750-i*20} Td ({line.replace('(', '').replace(')', '')}) Tj ET")
    stream = "\n".join(escaped).encode("latin-1", "replace")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    ]
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(pdf)
    pdf += f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode()
    for off in offsets[1:]:
        pdf += f"{off:010d} 00000 n \n".encode()
    pdf += f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return bytes(pdf)


@router.get("/coaches/dashboard.csv")
async def dashboard_csv(ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    return Response(_csv_bytes(data), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="coach-dashboard.csv"'})


@router.get("/coaches/dashboard.pdf")
async def dashboard_pdf(ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    return Response(_pdf_bytes(data), media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="coach-dashboard.pdf"'})


@router.get("/coach/cohorts/{cohort_id}/dashboard")
async def cohort_dashboard(cohort_id: str, ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    return ok(data)


@router.get("/coach/export")
async def coach_export(format: str = Query(default="csv", pattern="^(csv|pdf)$"),
                       ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    if format == "pdf":
        return Response(_pdf_bytes(data), media_type="application/pdf",
                        headers={"Content-Disposition": 'attachment; filename="coach-export.pdf"'})
    return Response(_csv_bytes(data), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="coach-export.csv"'})


class ExportIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    cohortId: str | None = None
    packId: str | None = None
    tenantId: str | None = None
    format: str = Field(default="csv", pattern="^(csv|pdf)$")


async def _create_export(ctx: Ctx, body: ExportIn) -> dict:
    eid = __import__("uuid").uuid4()
    async with db.tx(ctx) as conn:
        await conn.execute(
            "INSERT INTO export_jobs(id,tenant_id,actor_id,format,scope_json,status,signed_url)"
            " VALUES($1,$2,$3,$4,$5,'ready',$6)",
            eid, ctx.tenant_id, ctx.user_id, body.format, body.model_dump(),
            f"/api/v1/exports/{eid}/download")
    return {"id": eid, "status": "ready", "downloadUrl": f"/api/v1/exports/{eid}/download",
            "fileName": f"vidhwan-export.{body.format}", "expiresAt": None}


@router.post("/coach/reports/export")
async def export_coach(body: ExportIn,
                       ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    data = await _create_export(ctx, body)
    return ok({"export": data})


@router.post("/admin/usage/export")
async def export_usage(body: ExportIn,
                       ctx: Ctx = Depends(require_roles("tenant_admin", "platform_admin"))):
    data = await _create_export(ctx, body)
    return ok({"export": data})


@router.get("/exports/{job_id}")
async def get_export(job_id: UUID, ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow(
            "SELECT id,format,status,signed_url,expires_at,scope_json FROM export_jobs "
            "WHERE id=$1", job_id)
    if not row:
        raise err("NOT_FOUND")
    return ok({"id": row["id"], "status": row["status"],
               "downloadUrl": row["signed_url"], "fileName": f"vidhwan-export.{row['format']}",
               "expiresAt": row["expires_at"]})


@router.get("/exports/{job_id}/download")
async def download_export(job_id: UUID, ctx: Ctx = Depends(require_roles("coach", "tenant_admin", "platform_admin"))):
    async with db.tx(ctx) as conn:
        row = await conn.fetchrow("SELECT format FROM export_jobs WHERE id=$1", job_id)
    if not row:
        raise err("NOT_FOUND")
    if row["format"] == "pdf":
        async with db.tx(ctx) as conn:
            data = await _dashboard(conn, ctx)
        return Response(_pdf_bytes(data), media_type="application/pdf")
    async with db.tx(ctx) as conn:
        data = await _dashboard(conn, ctx)
    return Response(_csv_bytes(data), media_type="text/csv")
