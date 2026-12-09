"""Seasonal suggestions (Phase 7): what to donate now, and a 12-month plan per province.

"Most needed now" mixes two kinds of evidence, each with a plain reason:
  season   seasonal rules active today (weight x 10) or starting in the next 3 weeks (weight x 6)
  need     the highest need level found in the province for that category (urgent 40, high 25, some 10)
The calendar logic lives in services/seasons.py (pure functions, unit-tested).
"""

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Category, Location, NeedLevel, SeasonalRule
from app.services.locations import ancestor_ids, descendant_ids
from app.services.seasons import EVENTS, HIJRI_MONTHS, MONTHS, Rule, grid, reason_on, short, starts_within, upcoming_events

SOON_DAYS = 21
NEED_POINTS = {3: 40, 2: 25, 1: 10}
LEVEL_WORDS = {3: "Urgent", 2: "High", 1: "Some"}
PK_TZ = timezone(timedelta(hours=5))


def today_pk() -> date:
    return datetime.now(PK_TZ).date()


def province_of(db: Session, location_id: Optional[uuid.UUID]) -> Optional[Location]:
    """The province (top-level place) that a place is in."""
    if location_id is None:
        return None
    chain = ancestor_ids(db, location_id)
    return db.get(Location, chain[-1]) if chain else None


def to_rule(r: SeasonalRule) -> Rule:
    return Rule(name=r.name, category_id=r.category_id, weight=r.weight, start_month=r.start_month, end_month=r.end_month,
                hijri_month=r.hijri_month, days_before_event=r.days_before_event, province_id=r.province_id)


def active_rules(db: Session, province_id: Optional[uuid.UUID]) -> list[SeasonalRule]:
    """Rules for all Pakistan, plus the province's own rules when a province is given."""
    q = select(SeasonalRule).where(SeasonalRule.is_active.is_(True))
    if province_id:
        q = q.where((SeasonalRule.province_id.is_(None)) | (SeasonalRule.province_id == province_id))
    else:
        q = q.where(SeasonalRule.province_id.is_(None))
    return list(db.scalars(q))


def window_text(r: SeasonalRule) -> str:
    """How an admin reads a rule: 'Dec to Feb', 'Ramadan (Hijri month 9)', '14 days before Eid al-Fitr'."""
    if r.hijri_month:
        if r.days_before_event is not None and r.hijri_month in EVENTS:
            return f"{r.days_before_event} days before {EVENTS[r.hijri_month][2]} until it ends"
        return f"All of {HIJRI_MONTHS[r.hijri_month - 1]} (Hijri month {r.hijri_month})"
    if r.start_month and r.end_month:
        return MONTHS[r.start_month - 1] if r.start_month == r.end_month else f"{MONTHS[r.start_month - 1]} to {MONTHS[r.end_month - 1]}"
    return "No dates set"


def suggestions(db: Session, province_id: Optional[uuid.UUID], day: Optional[date] = None, limit: int = 5) -> list[dict[str, Any]]:
    day = day or today_pk()
    cats = {c.id: c for c in db.scalars(select(Category))}
    found: dict[int, dict[str, Any]] = {}

    def add(cid: int, points: float, why: str, kind: str):
        if cid not in cats:
            return
        row = found.setdefault(cid, {"category_id": cid, "slug": cats[cid].slug, "name": cats[cid].name, "score": 0.0, "reasons": []})
        row["score"] += points
        row["reasons"].append({"kind": kind, "why": why})

    for r in active_rules(db, province_id):
        rule = to_rule(r)
        why = reason_on(rule, day)
        if why:
            add(r.category_id, r.weight * 10, f"{r.name}: {why}", "season")
            continue
        soon = starts_within(rule, day, SOON_DAYS)
        if soon:
            days = (soon - day).days
            add(r.category_id, r.weight * 6, f"{r.name} starts in {days} day{'s' if days != 1 else ''} ({short(soon)})", "season")

    if province_id:
        places = descendant_ids(db, province_id)
        names = {l.id: l.name for l in db.scalars(select(Location).where(Location.id.in_(places)))}
        best: dict[int, NeedLevel] = {}
        for nl in db.scalars(select(NeedLevel).where(NeedLevel.location_id.in_(places), NeedLevel.level >= 1)):
            if nl.category_id not in best or nl.score > best[nl.category_id].score:
                best[nl.category_id] = nl
        for cid, nl in best.items():
            first = ((nl.reasons or [{}])[0] or {}).get("why")
            where = names.get(nl.location_id, "this province")
            add(cid, NEED_POINTS.get(nl.level, 0), f"{LEVEL_WORDS[nl.level]} need in {where}" + (f": {first}" if first else ""), "need")

    rows = sorted(found.values(), key=lambda r: (-r["score"], r["category_id"]))[:limit]
    for r in rows:
        r["score"] = round(r["score"])
        r["reasons"] = r["reasons"][:3]
    return rows


def forecast(db: Session, province_id: Optional[uuid.UUID], year: int) -> dict[str, Any]:
    """12-month grid: for each category, how strongly seasonal rules point to it in each month (0 to 10)."""
    rules = active_rules(db, province_id)
    cats = {c.id: c.name for c in db.scalars(select(Category))}
    raw = grid([to_rule(r) for r in rules], year)
    top = max((v for row in raw.values() for v in row), default=0) or 1
    rows = []
    for cid, values in raw.items():
        scaled = [round(10 * v / top, 1) for v in values]
        peak = [MONTHS[i] for i, v in enumerate(scaled) if v >= 7]
        rows.append({"category_id": cid, "name": cats.get(cid, "?"), "values": scaled, "peak_months": peak,
                     "rules": sorted({r.name for r in rules if r.category_id == cid})})
    rows.sort(key=lambda r: (-sum(r["values"]), r["name"]))
    start = date(year, 1, 1) if year != today_pk().year else today_pk()
    province = db.get(Location, province_id) if province_id else None
    return {"year": year, "province": province.name if province else None, "months": MONTHS, "rows": rows,
            "events": [{"name": n, "date": d.isoformat()} for n, d in upcoming_events(start, 6) if d.year <= year + 1],
            "hijri_note": "Islamic dates are calculated and can be 1-2 days off, as months start when the moon is sighted."}
