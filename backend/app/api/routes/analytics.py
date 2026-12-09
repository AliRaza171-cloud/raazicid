"""Analytics (Phase 8): the numbers on the admin dashboard, worked out from the database on each request."""

from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import require_roles
from app.db.session import get_db
from app.models import Category, DisasterAlert, Donation, FraudFlag, Job, Ngo, Rating, RiderProfile, User
from app.models.enums import AlertStatus, DonationStatus, FlagStatus, JobStatus, RiderStatus, Role, Severity
from app.services.locations import location_path

router = APIRouter(prefix="/admin/analytics", tags=["admin: analytics"])
WEEKS = 12


def _week_start(d: datetime) -> str:
    day = d.astimezone(timezone(timedelta(hours=5))).date()
    return (day - timedelta(days=day.weekday())).isoformat()   # Monday


@router.get("/summary")
def summary(_: User = Depends(require_roles(Role.admin)), db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    d30, d90 = now - timedelta(days=30), now - timedelta(days=90)
    count = lambda q: db.scalar(q) or 0   # noqa: E731

    by_status = {s.value: 0 for s in DonationStatus}
    by_status.update({s.value: n for s, n in db.execute(select(Donation.status, func.count()).group_by(Donation.status))})
    delivered_jobs = db.execute(
        select(Job.delivered_at, Job.accepted_at, Donation.created_at, Donation.quantity)
        .join(Donation, Donation.id == Job.donation_id)
        .where(Job.status == JobStatus.delivered, Job.delivered_at >= d90)).all()
    hours = [(dl - created).total_seconds() / 3600 for dl, _, created, _ in delivered_jobs if dl and created]
    trip = [(dl - acc).total_seconds() / 60 for dl, acc, _, _ in delivered_jobs if dl and acc]

    # Donations and deliveries per week, oldest first, with empty weeks shown as 0
    weeks = [_week_start(now - timedelta(weeks=i)) for i in range(WEEKS - 1, -1, -1)]
    created_w, delivered_w = Counter(), Counter()
    since = now - timedelta(weeks=WEEKS)
    for (c,) in db.execute(select(Donation.created_at).where(Donation.created_at >= since)):
        created_w[_week_start(c)] += 1
    for (dl,) in db.execute(select(Job.delivered_at).where(Job.status == JobStatus.delivered, Job.delivered_at >= since)):
        delivered_w[_week_start(dl)] += 1

    cats = {c.id: c.name for c in db.scalars(select(Category))}
    by_cat: dict[int, dict] = defaultdict(lambda: {"created": 0, "delivered": 0, "items": 0})
    places: Counter = Counter()
    for cid, st, qty, loc in db.execute(select(Donation.category_id, Donation.status, Donation.quantity, Donation.pickup_location_id)
                                        .where(Donation.created_at >= d90)):
        by_cat[cid]["created"] += 1
        if st == DonationStatus.delivered:
            by_cat[cid]["delivered"] += 1
            by_cat[cid]["items"] += qty or 0
        places[loc] += 1
    city_counts: Counter = Counter()
    for loc, n in places.items():
        path = location_path(db, loc)
        city_counts[path[1] if len(path) > 1 else (path[0] if path else "Unknown")] += n

    scores = dict(db.execute(select(Rating.score, func.count()).group_by(Rating.score)).all())
    rated = sum(scores.values())
    severity = dict(db.execute(select(FraudFlag.severity, func.count()).where(FraudFlag.status == FlagStatus.open)
                               .group_by(FraudFlag.severity)).all())

    return {
        "generated_at": now,
        "donations": {
            "total": sum(by_status.values()), "by_status": by_status,
            "last_30_days": count(select(func.count()).select_from(Donation).where(Donation.created_at >= d30)),
            "delivered_30_days": count(select(func.count()).select_from(Job).where(
                Job.status == JobStatus.delivered, Job.delivered_at >= d30)),
            "items_delivered": count(select(func.sum(Donation.quantity)).where(Donation.status == DonationStatus.delivered)),
            "food_delivered": count(select(func.count()).select_from(Donation).where(
                Donation.status == DonationStatus.delivered, Donation.is_food.is_(True))),
            "avg_hours_to_deliver": round(sum(hours) / len(hours), 1) if hours else None,
            "avg_trip_minutes": round(sum(trip) / len(trip)) if trip else None,
        },
        "people": {
            "donors": count(select(func.count()).select_from(User).where(User.role == Role.donor)),
            "riders_approved": count(select(func.count()).select_from(RiderProfile).where(RiderProfile.status == RiderStatus.approved)),
            "riders_pending": count(select(func.count()).select_from(RiderProfile).where(RiderProfile.status == RiderStatus.pending)),
            "riders_available": count(select(func.count()).select_from(RiderProfile).where(
                RiderProfile.status == RiderStatus.approved, RiderProfile.is_available.is_(True))),
        },
        "ngos": {
            "active": count(select(func.count()).select_from(Ngo).where(Ngo.is_active.is_(True))),
            "phone_confirmed": count(select(func.count()).select_from(Ngo).where(
                Ngo.is_active.is_(True), Ngo.phone_confirmed_at.is_not(None))),
            "received_90_days": count(select(func.count(func.distinct(Donation.ngo_id))).where(
                Donation.status == DonationStatus.delivered, Donation.created_at >= d90)),
        },
        "ratings": {"count": rated, "average": round(sum(s * n for s, n in scores.items()) / rated, 2) if rated else None,
                    "by_score": {str(s): scores.get(s, 0) for s in range(1, 6)}},
        "flags": {"open": sum(severity.values()), "high": severity.get(Severity.high, 0),
                  "by_severity": {s.value: severity.get(s, 0) for s in Severity}},
        "to_do": {
            "donations_to_review": by_status["in_review"],
            "waiting_for_rider": by_status["accepted"],
            "riders_to_approve": count(select(func.count()).select_from(RiderProfile).where(RiderProfile.status == RiderStatus.pending)),
            "alerts_to_check": count(select(func.count()).select_from(DisasterAlert).where(DisasterAlert.status == AlertStatus.unconfirmed)),
            "flags_open": sum(severity.values()),
        },
        "weekly": [{"week": w, "created": created_w.get(w, 0), "delivered": delivered_w.get(w, 0)} for w in weeks],
        "by_category": sorted(({"category_id": cid, "name": cats.get(cid, "?"), **v} for cid, v in by_cat.items()),
                              key=lambda r: -r["created"]),
        "top_cities": [{"name": n, "donations": c} for n, c in city_counts.most_common(5)],
    }
