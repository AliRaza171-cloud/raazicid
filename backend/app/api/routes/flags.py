"""Fraud flags (Phase 8): the admin's queue of warnings raised by simple rules. The admin decides."""

import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.deps import require_roles
from app.core.errors import api_error
from app.db.session import get_db
from app.models import Donation, FraudFlag, Job, RefreshToken, User
from app.models.enums import FlagStatus, RiderStatus, Role, Severity
from app.services.accounts import notify
from app.services.donations import ref
from app.services.fraud import RULES

router = APIRouter(prefix="/admin/flags", tags=["admin: fraud flags"])
admin_only = require_roles(Role.admin)
SEVERITY_ORDER = {Severity.high: 0, Severity.medium: 1, Severity.low: 2}


def _subject(db: Session, f: FraudFlag) -> tuple[Optional[User], Optional[Donation]]:
    """Who the flag is about (rider, donor or user) and the donation involved, if any."""
    if f.entity_type == "job":
        job = db.get(Job, f.entity_id)
        return (db.get(User, job.rider_id), db.get(Donation, job.donation_id)) if job else (None, None)
    if f.entity_type == "donation":
        d = db.get(Donation, f.entity_id)
        return (db.get(User, d.donor_id) if d else None), d
    return db.get(User, f.entity_id), None


def flag_out(db: Session, f: FraudFlag) -> dict:
    person, d = _subject(db, f)
    reviewer = db.get(User, f.reviewed_by) if f.reviewed_by else None
    return {
        "id": str(f.id), "rule_code": f.rule_code, "rule": RULES.get(f.rule_code, f.rule_code.replace("_", " ")),
        "severity": f.severity.value, "status": f.status.value, "entity_type": f.entity_type, "entity_id": str(f.entity_id),
        "evidence": f.evidence or {}, "created_at": f.created_at,
        "person": {"id": str(person.id), "name": person.full_name, "phone": person.phone, "role": person.role.value,
                   "is_active": person.is_active, "suspended": _suspended(person)} if person else None,
        "donation": {"id": str(d.id), "ref": ref(d), "title": d.title, "status": d.status.value} if d else None,
        "reviewed_by": reviewer.full_name if reviewer else None, "reviewed_at": f.reviewed_at, "note": f.note,
        "earlier_flags": db.scalar(select(func.count()).select_from(FraudFlag).where(
            FraudFlag.id != f.id, FraudFlag.entity_id.in_(_entity_ids(db, person)))) if person else 0,
    }


def _suspended(person: User) -> bool:
    rp = person.rider_profile if person.role == Role.rider else None
    return (not person.is_active) or (rp is not None and rp.status == RiderStatus.suspended)


def _entity_ids(db: Session, person: User) -> list[uuid.UUID]:
    """Everything a flag can point at for this person: the user, their jobs and their donations."""
    ids = [person.id]
    ids += list(db.scalars(select(Job.id).where(Job.rider_id == person.id)))
    ids += list(db.scalars(select(Donation.id).where(Donation.donor_id == person.id)))
    return ids


@router.get("")
def list_flags(status: Literal["open", "dismissed", "action_taken", "all"] = "open",
               limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
               _: User = Depends(admin_only), db: Session = Depends(get_db)):
    q = select(FraudFlag)
    if status != "all":
        q = q.where(FraudFlag.status == FlagStatus(status))
    rows = list(db.scalars(q.order_by(FraudFlag.created_at.desc())))
    if status == "open":
        rows.sort(key=lambda f: SEVERITY_ORDER.get(f.severity, 3))   # high first, newest first within each
    counts = dict(db.execute(select(FraudFlag.status, func.count()).group_by(FraudFlag.status)).all())
    high = db.scalar(select(func.count()).select_from(FraudFlag).where(
        FraudFlag.status == FlagStatus.open, FraudFlag.severity == Severity.high)) or 0
    return {"items": [flag_out(db, f) for f in rows[offset:offset + limit]], "total": len(rows),
            "counts": {"open": counts.get(FlagStatus.open, 0), "dismissed": counts.get(FlagStatus.dismissed, 0),
                       "action_taken": counts.get(FlagStatus.action_taken, 0), "high_open": high},
            "rules": RULES}


class DecisionIn(BaseModel):
    action: Literal["dismiss", "warn", "suspend"]
    note: Optional[str] = Field(None, max_length=500)


@router.post("/{flag_id}/decision")
def decide(flag_id: uuid.UUID, body: DecisionIn, admin: User = Depends(admin_only), db: Session = Depends(get_db)):
    """dismiss: a false alarm · warn: tell the person, keep the account · suspend: turn the account off and log it out."""
    f = db.get(FraudFlag, flag_id)
    if f is None:
        raise api_error(404, "flag_not_found", "Flag not found")
    if f.status != FlagStatus.open:
        raise api_error(409, "already_decided", "This flag was already reviewed")
    person, d = _subject(db, f)
    note = (body.note or "").strip()
    if body.action != "dismiss" and person is None:
        raise api_error(409, "no_person", "Nobody to warn or suspend for this flag")
    if body.action != "dismiss" and person.role == Role.admin:
        raise api_error(409, "is_admin", "Admin accounts cannot be warned or suspended here")
    rule = RULES.get(f.rule_code, f.rule_code)
    if body.action == "warn":
        notify(db, person, "warning", "A warning from RAAZICID", note or f"We noticed: {rule.lower()}. Please follow the rules.",
               {"donation_id": str(d.id)} if d else {})
    elif body.action == "suspend" and person.role == Role.rider and person.rider_profile is not None:
        # Same as "Suspend" on the Riders page: no more jobs; an admin can approve the rider again there
        person.rider_profile.status = RiderStatus.suspended
        person.rider_profile.is_available = False
        notify(db, person, "rider_suspended", "Account suspended", note or f"After a check: {rule.lower()}.")
    elif body.action == "suspend":
        # Donors: the account is turned off and logged out everywhere; "Turn back on" below undoes it
        person.is_active = False
        db.execute(update(RefreshToken).where(RefreshToken.user_id == person.id, RefreshToken.revoked_at.is_(None))
                   .values(revoked_at=datetime.now(timezone.utc)))
    f.status = FlagStatus.dismissed if body.action == "dismiss" else FlagStatus.action_taken
    f.reviewed_by, f.reviewed_at = admin.id, datetime.now(timezone.utc)
    f.note = f"{body.action.title()}" + (f": {note}" if note else "")
    db.commit()
    return flag_out(db, f)


@router.post("/people/{user_id}/reactivate")
def reactivate(user_id: uuid.UUID, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    """Turn a suspended donor's account back on. (Riders are approved again on the Riders page.)"""
    person = db.get(User, user_id)
    if person is None or person.role == Role.admin:
        raise api_error(404, "user_not_found", "Person not found")
    if person.role == Role.rider:
        raise api_error(409, "use_riders_page", "Approve the rider again on the Riders page")
    person.is_active = True
    notify(db, person, "account_on", "Your account is on again", "You can log in and donate again.")
    db.commit()
    return {"id": str(person.id), "is_active": True}
