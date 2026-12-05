"""Donor side: create a donation, see my donations, see one donation, cancel."""

import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, require_roles
from app.core.errors import api_error
from app.db.session import get_db
from app.models import Category, Donation, DonationImage, Job, Rating, RiderProfile, StatusChange, User
from app.models.enums import DonationStatus, ImageKind, JobStatus, Role, Severity
from app.schemas.donations import DonationIn, DonationList, DonationOut, RatingIn
from app.schemas.jobs import TrackingOut
from app.services.donations import (
    ACTIVE, CANCELLABLE, DONE, change_status, check_location, current_job, donation_out, list_item,
)
from app.services.accounts import notify
from app.services.fraud import check_burst, check_reused_photo, raise_flag
from app.services.jobs import tracking
from app.services.ngos import nearest_food_ngo_km
from app.services.urgency import food_urgency

router = APIRouter(prefix="/donations", tags=["donations"])
donor_only = require_roles(Role.donor)


@router.post("", response_model=DonationOut, status_code=status.HTTP_201_CREATED)
def create_donation(body: DonationIn, user: User = Depends(donor_only), db: Session = Depends(get_db)):
    cat = db.get(Category, body.category_id)
    if cat is None:
        raise api_error(422, "bad_category", "Choose a category from the list")
    check_location(db, body.pickup.location_id)
    is_food = body.is_food or cat.slug == "food"
    if is_food and body.food_type is None:
        raise api_error(422, "food_type_needed", "Say whether the food is cooked or dry / packed")

    now = datetime.now(timezone.utc)
    score, _ = food_urgency(is_food, body.food_type, body.prepared_at, body.quantity, now,
                            nearest_food_ngo_km(db, body.pickup.lat, body.pickup.lng))
    d = Donation(
        donor_id=user.id, category_id=cat.id,
        ai_category_id=body.ai.category_id if body.ai else None,
        ai_confidence=body.ai.confidence if body.ai else None,
        ai_top3=body.ai.top3 if body.ai else None,
        title=body.title, description=(body.description or "").strip() or None, quantity=body.quantity,
        condition=None if is_food else body.condition,
        is_food=is_food, food_type=body.food_type if is_food else None,
        prepared_at=body.prepared_at if is_food else None, urgency_score=score,
        pickup_address=" ".join(body.pickup.address.split()), pickup_lat=body.pickup.lat, pickup_lng=body.pickup.lng,
        pickup_location_id=body.pickup.location_id, pickup_from=body.pickup.from_, pickup_to=body.pickup.to,
        status=DonationStatus.in_review,
    )
    db.add(d)
    db.flush()
    for url in body.photo_urls:
        check_reused_photo(db, url, user.id, d.id, "donation", d.id, Severity.low)
        db.add(DonationImage(donation_id=d.id, kind=ImageKind.donor_photo, url=url, uploaded_by=user.id))
    check_burst(db, user.id)
    db.add(StatusChange(donation_id=d.id, from_status=None, to_status=DonationStatus.in_review, changed_by=user.id,
                        note="Created by donor"))
    db.commit()
    db.refresh(d)
    return donation_out(db, d)


@router.get("/mine", response_model=DonationList)
def my_donations(
    filter: Literal["active", "done", "all"] = "all",
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user: User = Depends(donor_only),
    db: Session = Depends(get_db),
):
    filters = [Donation.donor_id == user.id]
    if filter == "active":
        filters.append(Donation.status.in_(ACTIVE))
    elif filter == "done":
        filters.append(Donation.status.in_(DONE))
    total = db.scalar(select(func.count()).select_from(Donation).where(*filters)) or 0
    rows = db.scalars(select(Donation).where(*filters).order_by(Donation.created_at.desc()).limit(limit).offset(offset))
    return DonationList(items=[list_item(db, d) for d in rows], total=total)


def _get_visible(db: Session, donation_id: uuid.UUID, user: User) -> Donation:
    """Admins, the donor, and a rider who has (or had) a job on it."""
    d = db.get(Donation, donation_id)
    if d is None:
        raise api_error(404, "donation_not_found", "Donation not found")
    if user.role == Role.admin or d.donor_id == user.id:
        return d
    if user.role == Role.rider and db.scalar(select(Job.id).where(Job.donation_id == d.id, Job.rider_id == user.id).limit(1)):
        return d
    raise api_error(404, "donation_not_found", "Donation not found")


@router.get("/{donation_id}", response_model=DonationOut)
def get_donation(donation_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return donation_out(db, _get_visible(db, donation_id, user))


@router.post("/{donation_id}/cancel", response_model=DonationOut)
def cancel_donation(donation_id: uuid.UUID, user: User = Depends(donor_only), db: Session = Depends(get_db)):
    d = _get_visible(db, donation_id, user)
    if d.status not in CANCELLABLE:
        raise api_error(409, "cannot_cancel", "This donation can no longer be cancelled. Contact RAAZICID if needed")
    change_status(db, d, DonationStatus.cancelled, user, "Cancelled by donor")
    db.commit()
    db.refresh(d)
    return donation_out(db, d)


@router.get("/{donation_id}/tracking", response_model=TrackingOut)
def track(donation_id: uuid.UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Where the rider is now. The donor app and admin refresh this every 15 s."""
    d = _get_visible(db, donation_id, user)
    return tracking(db, d, current_job(db, d))


@router.post("/{donation_id}/rating", response_model=DonationOut)
def rate_delivery(donation_id: uuid.UUID, body: RatingIn, user: User = Depends(donor_only), db: Session = Depends(get_db)):
    """The donor rates the rider once, after delivery. Updates the rider's average; 1-2 stars raise a flag."""
    d = _get_visible(db, donation_id, user)
    if d.status != DonationStatus.delivered:
        raise api_error(409, "not_delivered", "You can rate the rider after the items are delivered")
    if db.scalar(select(Rating.id).where(Rating.donation_id == d.id).limit(1)):
        raise api_error(409, "already_rated", "You have already rated this delivery")
    job = db.scalar(select(Job).where(Job.donation_id == d.id, Job.status == JobStatus.delivered)
                    .order_by(Job.delivered_at.desc()).limit(1))
    if job is None:
        raise api_error(409, "no_rider", "No rider delivered this donation")
    comment = (body.comment or "").strip() or None
    db.add(Rating(donation_id=d.id, rater_id=user.id, rider_id=job.rider_id, score=body.score, comment=comment))
    db.flush()
    avg = db.scalar(select(func.avg(Rating.score)).where(Rating.rider_id == job.rider_id))
    rp = db.get(RiderProfile, job.rider_id)
    if rp is not None and avg is not None:
        rp.rating_avg = round(float(avg), 2)
    rider = db.get(User, job.rider_id)
    if rider is not None:
        notify(db, rider, "rated", f"New rating: {body.score} / 5", comment or f"For \"{d.title}\"",
               {"donation_id": str(d.id), "job_id": str(job.id)})
    if body.score <= 2:
        raise_flag(db, "low_rating", Severity.low, "job", job.id,
                   {"score": body.score, "comment": comment, "donation_id": str(d.id), "rider_id": str(job.rider_id)})
    db.commit()
    db.refresh(d)
    return donation_out(db, d)
