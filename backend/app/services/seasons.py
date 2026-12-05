"""Seasons and Islamic events (Phase 7): pure functions, no database, unit-tested.

Hijri dates use the tabular (arithmetic) Islamic calendar. Pakistan starts each month when the moon is sighted,
so a real date can be 1-2 days off. That is fine for planning donations weeks ahead; the admin page says
"about" for every Hijri date.

A seasonal rule is active:
  Gregorian months   start_month..end_month, wrapping over New Year (Dec-Feb = 12..2)
  Hijri month        the whole month (Ramadan = 9)
  Hijri event        days_before_event days before the event until its last day
                     (Eid al-Fitr = 1 Shawwal, 3 days; Eid al-Adha = 10 Dhu al-Hijjah, 3 days)
"""

import math
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional

HIJRI_MONTHS = ["Muharram", "Safar", "Rabi al-Awwal", "Rabi al-Thani", "Jumada al-Ula", "Jumada al-Thani",
                "Rajab", "Shaban", "Ramadan", "Shawwal", "Dhu al-Qadah", "Dhu al-Hijjah"]
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

# Event inside a Hijri month that a "days before" rule counts down to: month -> (day of the month, how many days it lasts, name)
EVENTS = {10: (1, 3, "Eid al-Fitr"), 12: (10, 3, "Eid al-Adha"), 1: (10, 1, "Ashura"), 3: (12, 1, "Eid Milad-un-Nabi")}

_EPOCH = 1948439.5            # Julian day of 1 Muharram 1 AH (civil epoch)
_JD_OFFSET = 1721424.5        # Julian day = date.toordinal() + this


def _hijri_to_jd(y: int, m: int, d: int) -> float:
    return d + math.ceil(29.5 * (m - 1)) + (y - 1) * 354 + (3 + 11 * y) // 30 + _EPOCH - 1


def from_hijri(y: int, m: int, d: int) -> date:
    return date.fromordinal(int(_hijri_to_jd(y, m, d) - _JD_OFFSET))


def to_hijri(day: date) -> tuple[int, int, int]:
    jd = day.toordinal() + _JD_OFFSET
    y = int((30 * (jd - _EPOCH) + 10646) // 10631)
    m = max(1, min(12, math.ceil((jd - (29 + _hijri_to_jd(y, 1, 1))) / 29.5) + 1))
    d = int(jd - _hijri_to_jd(y, m, 1)) + 1
    return y, m, d


def hijri_month_span(y: int, m: int) -> tuple[date, date]:
    """First and last Gregorian day of a Hijri month."""
    start = from_hijri(y, m, 1)
    nxt = from_hijri(y + 1, 1, 1) if m == 12 else from_hijri(y, m + 1, 1)
    return start, nxt - timedelta(days=1)


def short(d: date) -> str:
    return f"{d.day} {MONTHS[d.month - 1]}"


@dataclass
class Rule:
    name: str
    category_id: int
    weight: float = 1.0
    start_month: Optional[int] = None
    end_month: Optional[int] = None
    hijri_month: Optional[int] = None
    days_before_event: Optional[int] = None
    province_id: Optional[object] = None


def month_in_range(month: int, start: int, end: int) -> bool:
    return start <= month <= end if start <= end else (month >= start or month <= end)


def _hijri_windows(rule: Rule, around: date) -> list[tuple[date, date, str]]:
    """The rule's windows in the Hijri years around a date: (first day, last day, reason)."""
    hy = to_hijri(around)[0]
    out = []
    for y in (hy - 1, hy, hy + 1):
        m = rule.hijri_month
        if rule.days_before_event is not None and m in EVENTS:
            day_of_month, lasts, event = EVENTS[m]
            ev = from_hijri(y, m, day_of_month)
            first = ev - timedelta(days=rule.days_before_event)
            out.append((first, ev + timedelta(days=lasts - 1), f"{event} about {short(ev)}"))
        else:
            first, last = hijri_month_span(y, m)
            out.append((first, last, f"{HIJRI_MONTHS[m - 1]} about {short(first)} to {short(last)}"))
    return out


def reason_on(rule: Rule, day: date) -> Optional[str]:
    """Why the rule is active on this day, or None when it is not."""
    if rule.hijri_month:
        for first, last, why in _hijri_windows(rule, day):
            if first <= day <= last:
                return why
        return None
    if rule.start_month and rule.end_month and month_in_range(day.month, rule.start_month, rule.end_month):
        if rule.start_month == rule.end_month:
            return MONTHS[rule.start_month - 1]
        return f"{MONTHS[rule.start_month - 1]} to {MONTHS[rule.end_month - 1]}"
    return None


def starts_within(rule: Rule, day: date, days: int) -> Optional[date]:
    """First day in the next `days` days when an inactive rule becomes active."""
    if reason_on(rule, day):
        return None
    for i in range(1, days + 1):
        d = day + timedelta(days=i)
        if reason_on(rule, d):
            return d
    return None


def month_share(rule: Rule, year: int, month: int) -> float:
    """Share of the month's days on which the rule is active (0 to 1)."""
    n = monthrange(year, month)[1]
    if not rule.hijri_month:
        return 1.0 if reason_on(rule, date(year, month, 15)) else 0.0
    return sum(1 for i in range(1, n + 1) if reason_on(rule, date(year, month, i))) / n


def grid(rules: list[Rule], year: int) -> dict[int, list[float]]:
    """Category id -> 12 monthly strengths (sum of weight x share of the month)."""
    out: dict[int, list[float]] = {}
    for r in rules:
        row = out.setdefault(r.category_id, [0.0] * 12)
        for m in range(1, 13):
            row[m - 1] += r.weight * month_share(r, year, m)
    return out


def upcoming_events(day: date, count: int = 4) -> list[tuple[str, date]]:
    """The next Ramadan start, Eid al-Fitr, Eid al-Adha and Muharram, soonest first."""
    hy = to_hijri(day)[0]
    found = []
    for y in (hy, hy + 1):
        found += [("Ramadan starts", from_hijri(y, 9, 1)), ("Eid al-Fitr", from_hijri(y, 10, 1)),
                  ("Eid al-Adha", from_hijri(y, 12, 10)), ("Islamic New Year", from_hijri(y, 1, 1))]
    return sorted(((n, d) for n, d in found if d >= day), key=lambda e: e[1])[:count]
