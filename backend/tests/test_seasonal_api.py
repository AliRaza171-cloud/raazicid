"""Phase 7: 'Most needed now', the rules editor and the 12-month plan. Skipped without TEST_DATABASE_URL."""

from datetime import date

from sqlalchemy import delete, select

import app.services.seasonal as seasonal
from app.models import Category, Location, NeedLevel
from tests.test_auth_api import API, auth, register
from tests.test_donations_api import admin_headers, area


def cat_id(db, slug: str) -> int:
    return db.scalar(select(Category.id).where(Category.slug == slug))


def test_most_needed_now_mixes_season_and_need(client, db, monkeypatch):
    # 25 Jan 2027: winter, and Ramadan (about 8 Feb) starts within three weeks
    monkeypatch.setattr(seasonal, "today_pk", lambda: date(2027, 1, 25))
    lyari = db.scalar(select(Location).where(Location.name == "Lyari"))
    hygiene = cat_id(db, "hygiene")
    db.execute(delete(NeedLevel))   # only this test's need counts
    db.add(NeedLevel(location_id=lyari.id, category_id=hygiene, level=3, score=90,
                     reasons=[{"why": "Flood alert in the area", "sources": ["GDACS"]}]))
    db.commit()

    donor_h = auth(register(client, location_id=area(db, "Saddar")).json()["access_token"])
    out = client.get(f"{API}/suggestions", headers=donor_h).json()
    assert out["province"]["name"] == "Sindh" and 3 <= len(out["items"]) <= 5
    by_slug = {i["slug"]: i for i in out["items"]}
    assert by_slug["hygiene"]["reasons"][0]["kind"] == "need" and "Lyari" in by_slug["hygiene"]["reasons"][0]["why"]
    assert any(r["why"].startswith("Winter") for r in by_slug["blankets"]["reasons"])
    assert out["items"] == sorted(out["items"], key=lambda i: -i["score"])

    # Another province: no Lyari need there, Ramadan is coming
    punjab = db.scalar(select(Location.id).where(Location.name == "Punjab"))
    other = client.get(f"{API}/suggestions", headers=donor_h, params={"province_id": str(punjab)}).json()
    assert "hygiene" not in {i["slug"] for i in other["items"]}
    assert client.get(f"{API}/suggestions", headers=donor_h, params={"province_id": str(lyari.id)}).status_code == 404
    assert client.get(f"{API}/suggestions").status_code == 401


def test_rules_editor_and_forecast(client, db):
    admin_h = admin_headers(client, db)
    donor_h = auth(register(client).json()["access_token"])
    assert client.get(f"{API}/admin/seasonal-rules", headers=donor_h).status_code == 403

    rules = client.get(f"{API}/admin/seasonal-rules", headers=admin_h).json()
    assert any(r["name"] == "Ramadan" and r["when"].startswith("All of Ramadan") for r in rules)

    sindh = str(db.scalar(select(Location.id).where(Location.name == "Sindh")))
    both = {"name": "Bad", "category_id": 4, "start_month": 1, "end_month": 2, "hijri_month": 9}
    assert client.post(f"{API}/admin/seasonal-rules", headers=admin_h, json=both).status_code == 422
    body = {"name": "Thar drought", "category_id": cat_id(db, "grocery_ration"), "start_month": 4, "end_month": 6,
            "province_id": sindh, "weight": 2.5}
    r = client.post(f"{API}/admin/seasonal-rules", headers=admin_h, json=body)
    assert r.status_code == 201 and r.json()["province"] == "Sindh" and r.json()["when"] == "Apr to Jun"
    rid = r.json()["id"]

    edited = client.patch(f"{API}/admin/seasonal-rules/{rid}", headers=admin_h, json={"weight": 4, "is_active": False}).json()
    assert edited["weight"] == 4 and not edited["is_active"]
    ramadan = next(r for r in rules if r["name"] == "Ramadan")
    bad = client.patch(f"{API}/admin/seasonal-rules/{ramadan['id']}", headers=admin_h, json={"start_month": 3})
    assert bad.status_code == 422

    client.patch(f"{API}/admin/seasonal-rules/{rid}", headers=admin_h, json={"is_active": True})
    f = client.get(f"{API}/admin/seasonal/forecast", headers=admin_h, params={"province_id": sindh, "year": 2027}).json()
    assert f["province"] == "Sindh" and len(f["months"]) == 12 and f["events"]
    rows = {row["name"]: row for row in f["rows"]}
    blankets = rows[db.get(Category, cat_id(db, "blankets")).name]
    assert blankets["values"][0] > 0 and blankets["values"][5] == 0 and "Jan" in blankets["peak_months"]
    grocery = rows[db.get(Category, cat_id(db, "grocery_ration")).name]
    assert grocery["values"][4] > 0 and "Thar drought" in grocery["rules"]   # the Sindh-only rule counts for Sindh
    national = client.get(f"{API}/admin/seasonal/forecast", headers=admin_h, params={"year": 2027}).json()
    national_grocery = next(r for r in national["rows"] if r["name"] == grocery["name"])
    assert "Thar drought" not in national_grocery["rules"]
