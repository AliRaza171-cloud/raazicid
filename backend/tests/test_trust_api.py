"""Phase 8: ratings, fraud rules, the flag queue and the analytics summary. Skipped without TEST_DATABASE_URL."""

import uuid
from datetime import timedelta
from types import SimpleNamespace

from sqlalchemy import select

from app.models import Donation, FraudFlag, Job, Notification, RiderProfile, User
from app.services.fraud import check_too_fast
from tests.test_auth_api import API, auth, register
from tests.test_donations_api import admin_headers, donation_body
from tests.test_jobs_api import PHOTO, accepted_donation, approved_rider


def delivered_donation(client, db, admin_h):
    """A donation taken all the way to the NGO; returns (donation, donor headers, rider headers, rider id, job id)."""
    d, donor_h, ngo = accepted_donation(client, db, admin_h)
    rider_h, rider_id = approved_rider(client, db)
    client.post(f"{API}/admin/donations/{d['id']}/assign", headers=admin_h, json={"rider_id": rider_id})
    jid = client.get(f"{API}/rider/jobs", headers=rider_h).json()["items"][0]["id"]
    client.post(f"{API}/rider/jobs/{jid}/accept", headers=rider_h)
    client.post(f"{API}/rider/jobs/{jid}/pickup", headers=rider_h, json={"photo_url": PHOTO, "lat": 24.855, "lng": 67.02})
    r = client.post(f"{API}/rider/jobs/{jid}/deliver", headers=rider_h, json={"photo_url": PHOTO, "lat": ngo["lat"], "lng": ngo["lng"]})
    assert r.status_code == 200, r.text
    return d, donor_h, rider_h, rider_id, jid


def test_donor_rates_delivery_once(client, db):
    admin_h = admin_headers(client, db)
    d, donor_h, rider_h, rider_id, jid = delivered_donation(client, db, admin_h)

    out = client.get(f"{API}/donations/{d['id']}", headers=donor_h).json()
    assert out["can_rate"] and out["rating"] is None
    assert client.post(f"{API}/donations/{d['id']}/rating", headers=rider_h, json={"score": 5}).status_code == 403
    assert client.post(f"{API}/donations/{d['id']}/rating", headers=donor_h, json={"score": 6}).status_code == 422

    r = client.post(f"{API}/donations/{d['id']}/rating", headers=donor_h, json={"score": 4, "comment": " On time, polite "})
    assert r.status_code == 200, r.text
    assert r.json()["rating"]["score"] == 4 and r.json()["rating"]["comment"] == "On time, polite" and not r.json()["can_rate"]
    assert client.post(f"{API}/donations/{d['id']}/rating", headers=donor_h, json={"score": 5}).status_code == 409

    db.expire_all()
    assert db.get(RiderProfile, uuid.UUID(rider_id)).rating_avg == 4.0
    assert client.get(f"{API}/rider/summary", headers=rider_h).json()["rating_avg"] == 4.0
    assert db.scalar(select(Notification).where(Notification.user_id == uuid.UUID(rider_id), Notification.type == "rated"))
    # 4 stars is fine: no flag
    assert not db.scalar(select(FraudFlag).where(FraudFlag.entity_id == uuid.UUID(jid), FraudFlag.rule_code == "low_rating"))

    # A donation still in review cannot be rated
    fresh = client.post(f"{API}/donations", headers=donor_h, json=donation_body(db)).json()
    assert client.post(f"{API}/donations/{fresh['id']}/rating", headers=donor_h, json={"score": 3}).status_code == 409


def test_low_rating_and_fast_delivery_raise_flags_admin_decides(client, db):
    admin_h = admin_headers(client, db)
    d, donor_h, rider_h, rider_id, jid = delivered_donation(client, db, admin_h)
    client.post(f"{API}/donations/{d['id']}/rating", headers=donor_h, json={"score": 1, "comment": "Rude"})

    flags = client.get(f"{API}/admin/flags", headers=admin_h).json()
    mine = [f for f in flags["items"] if f["entity_id"] == jid]
    assert {f["rule_code"] for f in mine} == {"low_rating"}
    low = mine[0]
    assert low["person"]["id"] == rider_id and low["donation"]["id"] == d["id"] and low["rule"] == "Donor gave a low rating"
    assert flags["counts"]["open"] >= 1 and "too_fast" in flags["rules"]
    assert client.get(f"{API}/admin/flags", headers=donor_h).status_code == 403

    # Warn: the rider is told, the account stays on
    w = client.post(f"{API}/admin/flags/{low['id']}/decision", headers=admin_h, json={"action": "warn", "note": "Be polite"})
    assert w.status_code == 200 and w.json()["status"] == "action_taken" and w.json()["note"] == "Warn: Be polite"
    assert client.post(f"{API}/admin/flags/{low['id']}/decision", headers=admin_h, json={"action": "dismiss"}).status_code == 409
    assert db.scalar(select(Notification).where(Notification.user_id == uuid.UUID(rider_id), Notification.type == "warning"))

    # Delivered 10 km away in 2 minutes -> too_fast
    job = db.get(Job, uuid.UUID(jid))
    donation = db.get(Donation, job.donation_id)
    far_ngo = SimpleNamespace(lat=donation.pickup_lat + 0.09, lng=donation.pickup_lng)   # about 10 km north
    job.delivered_at = job.picked_up_at + timedelta(minutes=2)
    assert check_too_fast(db, job, donation, far_ngo)
    assert not check_too_fast(db, job, donation, far_ngo)   # the same open flag is not raised twice
    db.commit()

    # Suspend: account off, logged out everywhere
    fast = next(f for f in client.get(f"{API}/admin/flags", headers=admin_h).json()["items"]
                if f["entity_id"] == jid and f["rule_code"] == "too_fast")
    assert fast["evidence"]["speed_kmh"] > 80 and fast["earlier_flags"] >= 1
    s = client.post(f"{API}/admin/flags/{fast['id']}/decision", headers=admin_h, json={"action": "suspend"})
    assert s.status_code == 200 and s.json()["person"]["suspended"] is True
    db.expire_all()
    assert db.get(RiderProfile, uuid.UUID(rider_id)).status.value == "suspended"   # same as Suspend on the Riders page
    assert client.get(f"{API}/rider/jobs", headers=rider_h).status_code == 403
    assert client.get(f"{API}/admin/flags", headers=admin_h, params={"status": "action_taken"}).json()["total"] >= 2


def test_burst_and_reused_photo_flags(client, db):
    donor = register(client).json()
    donor_h, donor_id = auth(donor["access_token"]), donor["user"]["id"]
    for i in range(6):
        r = client.post(f"{API}/donations", headers=donor_h, json=donation_body(db, photo_urls=[f"https://res.cloudinary.com/demo/{i}.jpg"]))
        assert r.status_code == 201
    burst = db.scalars(select(FraudFlag).where(FraudFlag.entity_id == uuid.UUID(donor_id), FraudFlag.rule_code == "burst")).all()
    assert len(burst) == 1 and burst[0].evidence["donations"] == 6

    # Suspending a donor turns the account off; it can be turned back on
    admin_h = admin_headers(client, db)
    flag_id = str(burst[0].id)
    out = client.post(f"{API}/admin/flags/{flag_id}/decision", headers=admin_h, json={"action": "suspend", "note": "Spam"}).json()
    assert out["person"]["is_active"] is False
    assert client.get(f"{API}/me", headers=donor_h).status_code == 401
    assert client.post(f"{API}/admin/flags/people/{donor_id}/reactivate", headers=admin_h).json()["is_active"]
    db.expire_all()
    assert db.get(User, uuid.UUID(donor_id)).is_active

    again = client.post(f"{API}/donations", headers=donor_h, json=donation_body(db, photo_urls=["https://res.cloudinary.com/demo/0.jpg"])).json()
    reused = db.scalar(select(FraudFlag).where(FraudFlag.entity_id == uuid.UUID(again["id"]), FraudFlag.rule_code == "reused_photo"))
    assert reused is not None and reused.severity.value == "low"
    other_donor_h = auth(register(client).json()["access_token"])
    clean = client.post(f"{API}/donations", headers=other_donor_h, json=donation_body(db, photo_urls=["https://res.cloudinary.com/demo/0.jpg"])).json()
    assert not db.scalar(select(FraudFlag).where(FraudFlag.entity_id == uuid.UUID(clean["id"])))   # someone else's photo link


def test_analytics_summary(client, db):
    admin_h = admin_headers(client, db)
    d, donor_h, _, _, _ = delivered_donation(client, db, admin_h)
    client.post(f"{API}/donations/{d['id']}/rating", headers=donor_h, json={"score": 5})
    s = client.get(f"{API}/admin/analytics/summary", headers=admin_h)
    assert s.status_code == 200, s.text
    out = s.json()
    assert out["donations"]["by_status"]["delivered"] >= 1 and out["donations"]["items_delivered"] >= 10
    assert out["donations"]["avg_hours_to_deliver"] is not None
    assert len(out["weekly"]) == 12 and out["weekly"][-1]["delivered"] >= 1
    assert any(c["delivered"] >= 1 for c in out["by_category"]) and out["top_cities"][0]["donations"] >= 1
    assert out["ratings"]["count"] >= 1 and out["ratings"]["by_score"]["5"] >= 1
    assert set(out["to_do"]) == {"donations_to_review", "waiting_for_rider", "riders_to_approve", "alerts_to_check", "flags_open"}
    assert client.get(f"{API}/admin/analytics/summary", headers=donor_h).status_code == 403
