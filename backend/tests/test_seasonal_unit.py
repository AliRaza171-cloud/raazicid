"""Phase 7: Islamic calendar and seasonal rules (pure functions, no database)."""

from datetime import date

from app.services.seasons import Rule, from_hijri, grid, month_in_range, reason_on, starts_within, to_hijri, upcoming_events


def test_hijri_dates_match_real_calendar_within_two_days():
    # Pakistan's moon-sighting dates; the tabular calendar may be 1-2 days early or late
    known = [((1446, 9, 1), date(2025, 3, 2)), ((1447, 9, 1), date(2026, 2, 19)), ((1447, 10, 1), date(2026, 3, 21)),
             ((1447, 12, 10), date(2026, 5, 27))]
    for hijri, real in known:
        assert abs((from_hijri(*hijri) - real).days) <= 2, hijri


def test_hijri_round_trip_for_ten_years():
    start, end = date(2022, 1, 1).toordinal(), date(2032, 1, 1).toordinal()
    for o in range(start, end):
        d = date.fromordinal(o)
        assert from_hijri(*to_hijri(d)) == d


def test_gregorian_months_wrap_over_new_year():
    assert month_in_range(12, 12, 2) and month_in_range(1, 12, 2) and month_in_range(2, 12, 2)
    assert not month_in_range(3, 12, 2) and month_in_range(8, 7, 9) and not month_in_range(10, 7, 9)
    winter = Rule("Winter", 4, 3.0, start_month=12, end_month=2)
    assert reason_on(winter, date(2027, 1, 10)) == "Dec to Feb"
    assert reason_on(winter, date(2027, 6, 1)) is None


def test_ramadan_and_eid_windows():
    ramadan = Rule("Ramadan", 3, 3.0, hijri_month=9)
    eid = Rule("Eid al-Fitr", 5, 2.0, hijri_month=10, days_before_event=14)
    start = from_hijri(1448, 9, 1)
    eid_day = from_hijri(1448, 10, 1)
    assert reason_on(ramadan, start) and reason_on(ramadan, eid_day) is None
    assert reason_on(eid, eid_day) and reason_on(eid, date.fromordinal(eid_day.toordinal() - 14))
    assert reason_on(eid, date.fromordinal(eid_day.toordinal() - 15)) is None
    assert reason_on(eid, date.fromordinal(eid_day.toordinal() + 2)) and reason_on(eid, date.fromordinal(eid_day.toordinal() + 3)) is None
    # Eid al-Adha counts down to 10 Dhu al-Hijjah, not the 1st
    adha = Rule("Eid al-Adha", 5, 2.0, hijri_month=12, days_before_event=7)
    assert reason_on(adha, from_hijri(1448, 12, 1)) is None and reason_on(adha, from_hijri(1448, 12, 3))


def test_starts_within_and_upcoming_events():
    ramadan = Rule("Ramadan", 3, 3.0, hijri_month=9)
    start = from_hijri(1448, 9, 1)
    before = date.fromordinal(start.toordinal() - 10)
    assert starts_within(ramadan, before, 21) == start
    assert starts_within(ramadan, before, 5) is None
    assert starts_within(ramadan, start, 21) is None   # already active
    events = upcoming_events(date(2026, 12, 5))
    assert [e[0] for e in events][:3] == ["Ramadan starts", "Eid al-Fitr", "Eid al-Adha"]
    assert all(a[1] <= b[1] for a, b in zip(events, events[1:]))


def test_grid_adds_weights_by_month():
    rules = [Rule("Winter", 4, 3.0, start_month=12, end_month=2), Rule("Monsoon", 4, 1.0, start_month=7, end_month=9)]
    row = grid(rules, 2027)[4]
    assert row[0] == row[1] == row[11] == 3.0 and row[7] == 1.0 and row[4] == 0.0
    ramadan = grid([Rule("Ramadan", 3, 2.0, hijri_month=9)], 2027)[3]   # about 8 Feb to 9 Mar 2027
    assert [i for i, v in enumerate(ramadan) if v > 0] == [1, 2] and ramadan[1] > ramadan[2]
