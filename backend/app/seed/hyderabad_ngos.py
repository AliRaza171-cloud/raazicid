"""Add real NGOs in Hyderabad (Sindh) so donations picked up in Hyderabad have a same-city NGO to go to.

Run from backend/ (with the virtual environment on):
    python -m app.seed.hyderabad_ngos

Safe to run again: an NGO whose name is already in the list is skipped. Details come from the public pages in
`source_url`. The exact office pin is not published, so each NGO starts at the centre of Hyderabad with
`location_approx` on (the admin site then asks to confirm the place); the first delivery's GPS sets the real
office position. Accepted items are not published either, so no categories are set: call the NGO, tick
"Confirmed by phone" and choose what it takes on the NGOs page.
"""

from sqlalchemy import func, select

from app.db.session import SessionLocal
from app.models import Location, Ngo
from app.models.enums import LocationLevel
from app.seed.data import PLACE_COORDS

HYDERABAD_NGOS = [
    {
        "name": "Pakistan Red Crescent Society - Hyderabad District Branch",
        "address": "Unit No. 6, Latifabad, Hyderabad",
        "phone": "022-3818973, 022-3818974",
        "website": "https://www.prcshyd.org.pk",
        "about": "Red Crescent branch for Hyderabad: general hospital in Latifabad Unit 6, cardiology hospital in "
                 "Unit 2, a dispensary in Qasimabad, and humanitarian aid. Call to confirm which items they accept.",
        "source_url": "https://www.prcshyd.org.pk/",
    },
    {
        "name": "Saylani Welfare International Trust - Hyderabad",
        "address": "Sarfraz Colony, near Mazar Hazrat Sarfraz Baba, Hyderabad",
        "phone": "022-4420521",
        "website": "https://www.saylaniwelfare.com",
        "about": "Welfare trust (food, ration, education and health programmes) with a branch in Hyderabad. "
                 "Call to confirm which items this branch accepts.",
        "source_url": "https://apnahyderabad.pk/city_details.html?id=5810&cityCat=87",
    },
    {
        "name": "Alkhidmat Foundation - Hyderabad",
        "address": "CBH-1968, opposite Cafe Mohammad Shah, Makki Road, Kacha Qila Road, Hyderabad",
        "phone": "022-2780880, 0333-2608497",
        "website": "https://alkhidmat.org",
        "about": "Alkhidmat's Hyderabad office; runs relief work and a Ramadan food hub for District Hyderabad. "
                 "Call to confirm which items they accept.",
        "source_url": "https://apnahyderabad.pk/city_details.html?id=6213&cityCat=87",
    },
]


def main() -> None:
    with SessionLocal() as db:
        sindh = db.scalar(select(Location).where(Location.name == "Sindh", Location.level == LocationLevel.province))
        city = sindh and db.scalar(select(Location).where(
            Location.name == "Hyderabad", Location.level == LocationLevel.city, Location.parent_id == sindh.id))
        if city is None:
            raise SystemExit("Sindh > Hyderabad is not in the locations table. Run `python -m app.seed.run` first.")
        lat, lng = (city.lat, city.lng) if city.lat is not None else PLACE_COORDS["Hyderabad"]

        added, skipped = [], []
        for item in HYDERABAD_NGOS:
            exists = db.scalar(select(Ngo.id).where(func.lower(Ngo.name) == item["name"].lower()))
            if exists is not None:
                skipped.append(item["name"])
                continue
            db.add(Ngo(**item, location_id=city.id, lat=lat, lng=lng, location_approx=True,
                       takes_cooked_food=False, found_by="web_search", is_active=True))
            added.append(item["name"])
        db.commit()

    for name in added:
        print(f"Added   {name}")
    for name in skipped:
        print(f"Skipped {name} (already in the list)")
    print(f"Done: {len(added)} added, {len(skipped)} already there. Filed under Sindh > Hyderabad.")


if __name__ == "__main__":
    main()
