"""Seasonal suggestions (Phase 7): 'Most needed now' for the apps, rules editor and 12-month plan for admins."""

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import get_current_user, require_roles
from app.core.errors import api_error
from app.db.session import get_db
from app.models import Category, Location, SeasonalRule, User
from app.models.enums import LocationLevel, Role
from app.services.seasonal import forecast, province_of, reason_on, suggestions, to_rule, today_pk, window_text

router = APIRouter(tags=["seasonal"])
admin_only = require_roles(Role.admin)


def _province(db: Session, province_id: Optional[uuid.UUID]) -> Optional[Location]:
    if province_id is None:
        return None
    loc = db.get(Location, province_id)
    if loc is None or loc.level != LocationLevel.province:
        raise api_error(404, "province_not_found", "Choose a province from the list")
    return loc


@router.get("/suggestions")
def most_needed_now(province_id: Optional[uuid.UUID] = None, user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)):
    """Top 3-5 categories to donate now, with reasons. Without province_id: the user's home province."""
    province = _province(db, province_id) if province_id else province_of(db, user.location_id)
    return {"province": {"id": str(province.id), "name": province.name} if province else None,
            "date": today_pk().isoformat(),
            "items": suggestions(db, province.id if province else None)}


class RuleIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    category_id: int
    start_month: Optional[int] = Field(None, ge=1, le=12)
    end_month: Optional[int] = Field(None, ge=1, le=12)
    hijri_month: Optional[int] = Field(None, ge=1, le=12)
    days_before_event: Optional[int] = Field(None, ge=0, le=60)
    province_id: Optional[uuid.UUID] = None
    weight: float = Field(1.0, ge=0.5, le=5)
    is_active: bool = True

    @model_validator(mode="after")
    def one_kind_of_dates(self):
        gregorian = self.start_month is not None or self.end_month is not None
        if gregorian and (self.start_month is None or self.end_month is None):
            raise ValueError("Give both a start month and an end month")
        if gregorian == (self.hijri_month is not None):
            raise ValueError("Use either Gregorian months or an Islamic month, not both or neither")
        if self.days_before_event is not None and self.hijri_month is None:
            raise ValueError("'Days before' only works with an Islamic month")
        return self


class RulePatch(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=80)
    weight: Optional[float] = Field(None, ge=0.5, le=5)
    is_active: Optional[bool] = None
    start_month: Optional[int] = Field(None, ge=1, le=12)
    end_month: Optional[int] = Field(None, ge=1, le=12)
    days_before_event: Optional[int] = Field(None, ge=0, le=60)


def rule_out(db: Session, r: SeasonalRule) -> dict:
    cat = db.get(Category, r.category_id)
    prov = db.get(Location, r.province_id) if r.province_id else None
    return {"id": str(r.id), "name": r.name, "category_id": r.category_id, "category": cat.name if cat else "?",
            "start_month": r.start_month, "end_month": r.end_month, "hijri_month": r.hijri_month,
            "days_before_event": r.days_before_event, "province_id": str(r.province_id) if r.province_id else None,
            "province": prov.name if prov else None, "weight": r.weight, "is_active": r.is_active,
            "when": window_text(r), "active_now": bool(r.is_active and reason_on(to_rule(r), today_pk()))}


@router.get("/admin/seasonal-rules")
def list_rules(_: User = Depends(admin_only), db: Session = Depends(get_db)):
    rows = db.scalars(select(SeasonalRule).order_by(SeasonalRule.name, SeasonalRule.category_id))
    return [rule_out(db, r) for r in rows]


@router.post("/admin/seasonal-rules", status_code=status.HTTP_201_CREATED)
def add_rule(body: RuleIn, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    if db.get(Category, body.category_id) is None:
        raise api_error(422, "bad_category", "Choose a category from the list")
    _province(db, body.province_id)
    r = SeasonalRule(**body.model_dump())
    db.add(r)
    db.commit()
    return rule_out(db, r)


@router.patch("/admin/seasonal-rules/{rule_id}")
def edit_rule(rule_id: uuid.UUID, body: RulePatch, _: User = Depends(admin_only), db: Session = Depends(get_db)):
    r = db.get(SeasonalRule, rule_id)
    if r is None:
        raise api_error(404, "rule_not_found", "Rule not found")
    changes = body.model_dump(exclude_unset=True)
    if r.hijri_month and ({"start_month", "end_month"} & changes.keys()):
        raise api_error(422, "wrong_dates", "This rule follows the Islamic calendar: change its days before the event instead")
    if not r.hijri_month and "days_before_event" in changes:
        raise api_error(422, "wrong_dates", "'Days before' only works with an Islamic month")
    for k, v in changes.items():
        if v is not None or k == "days_before_event":
            setattr(r, k, v)
    db.commit()
    return rule_out(db, r)


@router.get("/admin/seasonal/forecast")
def seasonal_forecast(province_id: Optional[uuid.UUID] = None, year: Optional[int] = Query(None, ge=2020, le=2100),
                      _: User = Depends(admin_only), db: Session = Depends(get_db)):
    _province(db, province_id)
    out = forecast(db, province_id, year or today_pk().year)
    out["now"] = suggestions(db, province_id)
    return out
