"""NGOs our riders deliver to: listing them and which NGO can take a donation."""

import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.models import Donation, Location, Ngo
from app.models.enums import DonationStatus as S
from app.schemas.donations import CategoryRef, NgoOption, NgoRef
from app.schemas.ngos import NgoOut
from app.services.geo import distance_km
from app.services.locations import ancestor_ids, coords_problem, location_path


def items_30d(db: Session, ngo_id: uuid.UUID) -> int:
    since = datetime.now(timezone.utc) - timedelta(days=30)
    return db.scalar(select(func.count()).select_from(Donation).where(
        Donation.ngo_id == ngo_id, Donation.created_at >= since, Donation.status.notin_([S.rejected, S.cancelled]))) or 0


def items_30d_map(db: Session) -> dict[uuid.UUID, int]:
    """items_30d for every NGO in one query (the NGO options list would otherwise ask once per NGO)."""
    since = datetime.now(timezone.utc) - timedelta(days=30)
    rows = db.execute(select(Donation.ngo_id, func.count()).where(
        Donation.ngo_id.is_not(None), Donation.created_at >= since, Donation.status.notin_([S.rejected, S.cancelled]))
        .group_by(Donation.ngo_id))
    return {ngo_id: count for ngo_id, count in rows}


def ngo_out(db: Session, n: Ngo) -> NgoOut:
    return NgoOut(
        phone_confirmed_at=n.phone_confirmed_at, ban_checked_at=n.ban_checked_at, registration=n.registration,
        id=n.id, name=n.name, location_id=n.location_id, location_path=location_path(db, n.location_id), address=n.address,
        lat=n.lat, lng=n.lng, location_approx=n.location_approx, phone=n.phone, website=n.website, about=n.about,
        takes_cooked_food=n.takes_cooked_food, source_url=n.source_url, found_by=n.found_by, is_active=n.is_active,
        categories=[CategoryRef(id=c.id, name=c.name) for c in sorted(n.categories, key=lambda c: c.id)],
        items_30d=items_30d(db, n.id), created_at=n.created_at,
        place_warning=None if n.location_approx else coords_problem(db, n.location_id, n.lat, n.lng),
    )


def ngo_ref(db: Session, n: Optional[Ngo]) -> Optional[NgoRef]:
    if n is None:
        return None
    return NgoRef(id=n.id, name=n.name, address=n.address, location_path=location_path(db, n.location_id), lat=n.lat,
                  lng=n.lng, phone=n.phone, location_approx=n.location_approx)


def ngo_takes(n: Ngo, d: Donation) -> Optional[str]:
    """None if the NGO can take this donation, otherwise the reason it cannot."""
    if not n.is_active:
        return "This NGO is hidden"
    if n.categories and d.category_id not in {c.id for c in n.categories}:
        return "This NGO does not take this category"
    if d.is_food and d.food_type is not None and d.food_type.value == "cooked" and not n.takes_cooked_food:
        return "This NGO does not take cooked food"
    return None


def ngo_options(db: Session, d: Donation, limit: int = 12) -> list[NgoOption]:
    """NGOs that can take the donation. Order: same area, region, city, province, then by distance; NGOs an admin
    has checked come first within each."""
    pickup_chain = ancestor_ids(db, d.pickup_location_id)   # [area, region, city, province]
    levels = {loc_id: i for i, loc_id in enumerate(pickup_chain)}
    names = ["same_area", "same_region", "same_city", "same_province"]
    offset = 4 - len(pickup_chain) if pickup_chain else 0
    options = []
    # Load every place and every NGO (with its categories) once: the loop below then works from memory instead of
    # asking the database a few times per NGO, which took minutes once hundreds of NGOs were imported.
    places = db.scalars(select(Location)).all()   # kept in a variable: the session only caches objects still in use
    counts = items_30d_map(db)
    ngos = db.scalars(select(Ngo).where(Ngo.is_active.is_(True)).options(selectinload(Ngo.categories))).all()
    for n in ngos:
        if ngo_takes(n, d) is not None:
            continue
        best = "other"
        for loc_id in ancestor_ids(db, n.location_id):
            if loc_id in levels:
                idx = levels[loc_id] + offset
                best = names[idx] if idx < len(names) else "other"
                break
        options.append(NgoOption(
            phone_confirmed=n.phone_confirmed_at is not None, ban_checked=n.ban_checked_at is not None,
            registration=n.registration, id=n.id, name=n.name, address=n.address, location_path=location_path(db, n.location_id),
            distance_km=round(distance_km(d.pickup_lat, d.pickup_lng, n.lat, n.lng), 1), match=best, phone=n.phone,
            takes_cooked_food=n.takes_cooked_food, location_approx=n.location_approx, found_by=n.found_by,
            source_url=n.source_url, items_30d=counts.get(n.id, 0),
        ))
    order = {"same_area": 0, "same_region": 1, "same_city": 2, "same_province": 3, "other": 4}
    options.sort(key=lambda o: (order[o.match], not (o.phone_confirmed and o.ban_checked), o.distance_km))
    del places
    return options[:limit]


def nearest_food_ngo_km(db: Session, lat: float, lng: float) -> Optional[float]:
    """Distance to the nearest NGO that takes cooked food (food urgency)."""
    best = None
    for n in db.scalars(select(Ngo).where(Ngo.takes_cooked_food.is_(True), Ngo.is_active.is_(True))):
        km = distance_km(lat, lng, n.lat, n.lng)
        best = km if best is None or km < best else best
    return best
