"""Fraud checks (Phase 8): simple, explainable rules. A flag is a warning for an admin, never proof.

  far_from_pickup  pickup photo more than 1 km from the donor's address           (rider, job)
  far_from_ngo     delivery photo more than 1 km from the NGO                      (rider, job)
  too_fast         pickup to NGO faster than 80 km/h over 2 km or more             (rider, job)
  reused_photo     the same photo link used again for another donation             (rider or donor)
  burst            more than 5 donations from one donor in an hour                 (donor)
  low_rating       the donor rated the delivery 1 or 2 out of 5                     (rider, job)
"""

from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Donation, DonationImage, FraudFlag, Job, Ngo
from app.models.enums import FlagStatus, Severity
from app.services.geo import distance_km

BURST_COUNT = 5
BURST_MINUTES = 60
FAST_KMH = 80
FAST_MIN_KM = 2.0

RULES = {
    "far_from_pickup": "Pickup photo taken far from the donor's address",
    "far_from_ngo": "Delivery photo taken far from the NGO",
    "too_fast": "Delivered faster than the roads allow",
    "reused_photo": "Same photo used for another donation",
    "burst": "Many donations in a short time",
    "low_rating": "Donor gave a low rating",
}


def raise_flag(db: Session, rule: str, severity: Severity, entity_type: str, entity_id, evidence: dict) -> bool:
    """Add a flag unless the same rule is already open for the same thing. Caller commits."""
    db.flush()
    open_already = db.scalar(select(FraudFlag.id).where(
        FraudFlag.rule_code == rule, FraudFlag.entity_id == entity_id, FraudFlag.status == FlagStatus.open))
    if open_already:
        return False
    db.add(FraudFlag(rule_code=rule, severity=severity, entity_type=entity_type, entity_id=entity_id, evidence=evidence))
    return True


def check_burst(db: Session, donor_id) -> bool:
    since = datetime.now(timezone.utc) - timedelta(minutes=BURST_MINUTES)
    db.flush()
    count = db.scalar(select(func.count()).select_from(Donation).where(Donation.donor_id == donor_id, Donation.created_at >= since)) or 0
    if count <= BURST_COUNT:
        return False
    return raise_flag(db, "burst", Severity.medium, "user", donor_id, {"donations": count, "minutes": BURST_MINUTES})


def check_reused_photo(db: Session, url: str, user_id, donation_id, entity_type: str, entity_id, severity: Severity) -> bool:
    """The same user sent a photo link they already used for a different donation."""
    db.flush()
    other = db.scalar(select(DonationImage.donation_id).where(
        DonationImage.url == url, DonationImage.uploaded_by == user_id, DonationImage.donation_id != donation_id).limit(1))
    if other is None:
        return False
    return raise_flag(db, "reused_photo", severity, entity_type, entity_id,
                      {"photo_url": url, "donation_id": str(donation_id), "also_used_for": str(other)})


def check_too_fast(db: Session, job: Job, d: Donation, ngo: Optional[Ngo]) -> bool:
    if ngo is None or ngo.lat is None or job.picked_up_at is None or job.delivered_at is None:
        return False
    km = distance_km(d.pickup_lat, d.pickup_lng, ngo.lat, ngo.lng)
    minutes = max((job.delivered_at - job.picked_up_at).total_seconds() / 60, 0.1)
    speed = km / (minutes / 60)
    if km < FAST_MIN_KM or speed <= FAST_KMH:
        return False
    return raise_flag(db, "too_fast", Severity.medium, "job", job.id,
                      {"distance_km": round(km, 1), "minutes": round(minutes, 1), "speed_kmh": round(speed),
                       "donation_id": str(d.id), "rider_id": str(job.rider_id)})
