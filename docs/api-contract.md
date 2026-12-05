# RAAZICID API contract (v1)

The agreement between the backend and both apps. **Change this file first, then the code**,
so the frontend and backend developers never guess. When the backend runs, live interactive
docs are at `http://localhost:8000/docs`.

## Conventions

- Base URL: `/api/v1`. JSON in, JSON out. Times are ISO 8601 in UTC (`2026-10-24T09:30:00Z`).
- Auth: `Authorization: Bearer <access_token>`. Access token lasts 30 min; refresh with `/auth/refresh`.
- Roles: `donor`, `rider`, `admin`. Each endpoint below lists who may call it.
- Lists are paged: `?limit=20&offset=0` and return `{ "items": [...], "total": 128 }`.
- Errors always look like this, with a matching HTTP status (400, 401, 403, 404, 409, 422):
  ```json
  { "detail": { "code": "donation_not_found", "message": "Donation not found" } }
  ```
- Photos: the app uploads straight to Cloudinary with a signature from `POST /uploads/sign`,
  then sends only the resulting URL to the API.

Phase in brackets = when it gets built.

---

## Health and reference data [Phase 1, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/health` | anyone | API is up |
| GET | `/health/db` | anyone | Database reachable, pgvector installed |
| GET | `/categories` | anyone | The 12 categories |
| GET | `/locations?parent_id=` | anyone | Provinces (no parent) or the children of a place |

```json
// GET /locations?parent_id=<karachi-id>
[{ "id": "8f1c…", "name": "Karachi South", "level": "region", "parent_id": "<karachi-id>" }]
```

## Auth and profile [Phase 2, built]

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/auth/register` | anyone | Create a donor or rider (admins are made with `python -m app.seed.create_admin`) |
| POST | `/auth/login` | anyone | Phone or email + password → tokens |
| POST | `/auth/refresh` | anyone | Refresh token → new access **and** refresh token (the old one stops working) |
| POST | `/auth/logout` | anyone | Revoke a refresh token. Always 204 |
| GET / PATCH | `/me` | logged in | Own profile: `full_name`, `email`, `location_id`, `address`, `lat`, `lng` |
| GET | `/me/rider-documents` | rider | My uploaded documents |
| POST | `/me/rider-documents` | rider | Add or replace one document (`cnic_front`, `cnic_back`, `driving_licence`, `vehicle_registration`) |
| POST | `/uploads/sign` | logged in | Cloudinary upload signature |
| GET | `/admin/riders/counts` | admin | `{ pending, approved, rejected, suspended }` for the tabs |
| GET | `/admin/riders?status=pending&q=&limit=&offset=` | admin | Riders by status; `q` searches name, phone, vehicle number |
| GET | `/admin/riders/{id}` | admin | Rider, documents, last review |
| POST | `/admin/riders/{id}/decision` | admin | `approve` / `reject` / `suspend` / `request_document` |

```json
// POST /auth/register
{
  "role": "rider",
  "full_name": "Usman Khan",
  "phone": "0300-1234567",          // any Pakistani format; saved as 03001234567
  "password": "********",           // 8–72 characters
  "location_id": "<area-id>",
  "rider": { "vehicle_type": "motorbike", "vehicle_number": "KHI-4821" }  // riders only
}
// 201
{ "user": { "id": "…", "role": "rider", "full_name": "Usman Khan", "phone": "03001234567",
            "email": null, "location_path": ["Sindh", "Karachi", "Karachi South", "Saddar"],
            "rider_status": "pending", "rider_note": null },
  "access_token": "…", "refresh_token": "…" }

// POST /auth/login
{ "login": "03001234567", "password": "********" }   // or an email
```

Error codes: `phone_taken`, `email_taken`, `bad_location` (409/422 on register); `wrong_login` (401),
`account_disabled` (403) on login; `invalid_refresh` (401); `not_authenticated` / `invalid_token` (401)
and `forbidden` (403) on any protected endpoint.

**Uploading a photo** (rider documents now; donation and proof photos in Phases 3–4):

```json
// POST /uploads/sign   { "purpose": "rider_document" }   // or donation_photo, proof_photo
{ "upload_url": "https://api.cloudinary.com/v1_1/<cloud>/image/upload", "cloud_name": "<cloud>",
  "api_key": "…", "timestamp": 1792831800, "folder": "raazicid/rider_document/<user-id>", "signature": "…" }
```

The app then POSTs the file as multipart to `upload_url` with `file`, `api_key`, `timestamp`, `folder`,
`signature`, and sends the returned `secure_url` to the API (`POST /me/rider-documents`
`{ "doc_type": "cnic_front", "file_url": "https://res.cloudinary.com/…" }`).
`503 uploads_not_configured` means the Cloudinary keys are missing from `backend/.env`.

**Rider status rules**

- A new rider starts as `pending` and only sees the documents screen in the app.
- Uploading a document again replaces the old one of that type. A `rejected` rider who uploads a
  document goes back to `pending`. A `suspended` rider cannot upload (403).
- `approve` needs at least one document (409 `no_documents`). `reject`, `suspend` and
  `request_document` need a `note`, which the rider sees in the app (`rider_note`).
- `request_document` keeps the rider `pending`. Every decision records who reviewed and when,
  and sends the rider a notification.

## Donations [Phase 3, built]

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/donations` | donor | Create donation (status `in_review`) |
| GET | `/donations/mine?filter=active\|done\|all&limit=&offset=` | donor | My donations, newest first |
| GET | `/donations/{id}` | owner, admin (rider on the job from Phase 4) | Detail + history + photos |
| POST | `/donations/{id}/cancel` | donor | Only while `in_review` or `accepted` (409 `cannot_cancel`) |
| GET | `/admin/donations/counts` | admin | Count per status, for the tabs |
| GET | `/admin/donations?status=&category_id=&location_id=&q=&sort=urgency\|newest\|oldest` | admin | Table. `location_id` can be a province, city, region or area and includes everything under it |
| GET | `/admin/donations/{id}/point-options` | admin | Open points that can take it, ranked (same area → region → city → province, then distance) |
| POST | `/admin/donations/{id}/accept` | admin | `{ "point_id": "…" }` → `accepted` (409 `point_cannot_take` if the point is closed, does not take the category, or cannot hand out cooked food) |
| POST | `/admin/donations/{id}/reject` | admin | `{ "reason": "…" }` → `rejected`; the donor sees the reason |

```json
// POST /donations
{
  "category_id": 1,
  "ai": null,                                  // filled by the classifier from Phase 5
  "title": "Cooked rice, 40 plates",
  "quantity": 40,
  "condition": null,                           // new | good | used, not used for food
  "description": "Packed in foil trays",
  "is_food": true,
  "food_type": "cooked",                       // cooked | dry; required when is_food
  "prepared_at": "2026-10-24T08:00:00Z",       // required for cooked food
  "pickup": { "address": "Shadi hall, Tariq Road", "lat": 24.87, "lng": 67.06,
              "location_id": "<area-id>", "from": "2026-10-24T11:00:00Z", "to": "2026-10-24T14:00:00Z" },
  "photo_urls": ["https://res.cloudinary.com/…/1.jpg"]   // 1–5, uploaded first with /uploads/sign
}
// 201 → full donation:
{ "id": "…", "ref": "D-3F9A1C", "title": "…", "category": { "id": 1, "name": "Food" }, "quantity": 40,
  "status": "in_review", "is_food": true, "urgency_score": 74,
  "urgency_reasons": [{ "label": "Food type: cooked", "points": 35 }, { "label": "Time since prepared: 2 h", "points": 25 },
                      { "label": "Quantity: 40", "points": 14 }],
  "photo_url": "…", "photos": ["…"], "pickup_area": ["Karachi East", "PECHS"],
  "pickup": { "address": "…", "lat": 24.87, "lng": 67.06, "location_path": ["Sindh", "Karachi", "Karachi East", "PECHS"],
              "from": "…", "to": "…" },
  "point": null, "point_name": null, "reject_reason": null,
  "history": [{ "from_status": null, "to_status": "in_review", "note": "Created by donor", "by_name": "Hamza", "at": "…" }],
  "donor": { "id": "…", "full_name": "Hamza", "phone": "03215550192", "donations_count": 4 },
  "ai": null, "can_cancel": true, "created_at": "…" }
```

Rules: pickup must be inside Pakistan (catches swapped lat/lng), end after it starts, not be over
already, and start within 7 days. The Food category is always saved as food.

**Urgency (food only, 0–100, rule-based):** cooked +35 (dry +5); cooked time since prepared
<1 h +10, 1–3 h +25, 3–6 h +35, 6 h+ +40; quantity +0.35 per item up to +20. Other categories have
no score and sort after food. Phase 5 adds pickup distance.

Every status move writes a `status_changes` row and notifies the donor (accepted, rejected, and
the Phase 4 rider steps).

## NGOs [Phase 3, changed Oct 2026]

RAAZICID does not hand out donations itself. Riders drop each donation at an NGO, charity or welfare trust in the
donor's city, which gives it to people in need. NGOs are found with a web search or added by an admin; there are no
NGO accounts and no verification step (call an NGO found on the web before the first delivery).

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/admin/ngos?location_id=&category_id=&q=&include_hidden=` | admin | List (a city includes everything under it) |
| POST | `/admin/ngos` | admin | Add one you know: name, location_id, address, lat, lng, phone?, website?, about?, takes_cooked_food, category_ids (empty = takes everything) |
| PATCH | `/admin/ngos/{id}` | admin | Edit; moving the pin clears `location_approx`; `is_active: false` hides it |
| POST | `/admin/ngos/search` | admin | `{ "location_id", "category_id"? }`: web search for NGOs in that place's city (1–3 min, uses AI credit), saved and returned |
| POST | `/admin/ngos/osm` | admin | `{ "location_id" }`: NGO, charity and social-facility offices on OpenStreetMap around that city (free, Overpass API), plus centres of the big charity networks found by name whatever their tag (Edhi, Saylani, JDC, Alkhidmat, Chhipa, Akhuwat, Rizq, Robin Hood Army; English and Urdu names); new ones added (`found_by: openstreetmap`), NGOs known only by city get their pin |
| GET | `/admin/donations/{id}/ngo-options` | admin | NGOs that take this donation (order below) |

| POST | `/admin/ngos/fill-gaps` | admin | `{ "location_id"?, "category_id"?, "use_ai": true }`: the NGO finder for places in need (below); with `location_id` and `category_id`: NGOs for that item in that place's city, whatever the need level; returns `{ok, status}` |
| GET | `/admin/ngos/for-need?location_id=&category_id=` | admin | Where to drop this item for this place: NGOs that take it (or everything) with an office in the place or within 30 km, and NGOs OCHA 3W says work there; reachable first, then working there, then those that list the item, then checked, then nearest |

**NGO finder for places in need** (data source `ngo_finder`, daily by itself: `NGO_FINDER_EVERY_HOURS`, default 24).
A gap is a place (district, city or area) with high or urgent need for an item and no active NGO that takes it within
30 km (10 km for an area) or filed inside it. For each gap's city, highest need first (at most 8 per run):
1. **OpenStreetMap** offices around the city are added (`found_by: openstreetmap`); NGOs known only by city get their pin.
2. **OCHA 3W** organisations working in that district on a sector that serves the item (shelter → blankets, household,
   winter; WASH → hygiene; food → food, rations; education → school supplies, books…) are added under the city with
   those categories, `found_by: ocha_3w`, approximate location (3W has no addresses). UN agencies and government
   bodies are left out.
3. If the city still has a gap, a **web search** for NGOs there that take the most-needed item (AI credit; at most
   `NGO_AI_SEARCHES_PER_RUN`, default 2; skipped with `use_ai: false` or no AI key).
**Disasters.** When an alert is added or confirmed (`FIND_NGOS_FOR_ALERTS=true`), and on each daily run for active
alerts, the finder does the same for the city of every place the alert names, for the items the disaster needs now
(e.g. earthquake: emergency relief, blankets, food, mobility aids): OpenStreetMap, OCHA 3W for those items in that
district, then one web search if no NGO there takes them. The alert's `ngos` only lists NGOs that take something the
disaster needs, with `takes` (those items) or `takes_everything`, address, `lat`/`lng` and `location_approx`.
Districts from HDX without a map centre get one from OpenStreetMap Nominatim the first time. The status says how many
each source added and which places still have no NGO. Every NGO found still needs the admin's checks.

**Checks.** PATCH (or POST) with `phone_confirmed: true` (called: they take donated items and the ticked categories)
and `ban_checked: true` (not on a banned-organisation list: NACTA, provincial Home Departments) stores today's date in
`phone_confirmed_at` / `ban_checked_at`; `false` clears it. `registration` is free text (e.g. "PCP certified").

**Who works where (OCHA 3W).** Each NGO is matched by name to the organisations in the stored 3W (HDX HAPI
operational presence; full names and acronyms, e.g. "Norwegian Refugee Council" = "NRC"). NGO output has `works`
(`[{place, sectors}]`) and `works_text` ("Works on Shelter, WASH in Dadu (OCHA 3W, Dec 2025)").

**Order of NGO options for a donation:** NGOs in another province last; then NGOs that work where an active disaster
needs this item (3W presence in the alert's districts, or an office there; the alert of the appeal the donation
answers, else every alert of the last 30 days whose recommended items include its category: `disaster` says which);
then NGOs with both checks; then same area, region, city, province; then distance. Each option carries
`works_text`, `disaster`, `phone_confirmed`, `ban_checked` and `registration`. An alert's `ngos` lists NGOs with an
office in its cities or 3W presence in its districts, with `why`, `active_here` and `checked`, active ones first.

**Web search.** The AI (OpenAI or Claude) searches the web for NGOs with an office in the city that accept donated
goods and returns name, address, phone, website, what they take (our 12 categories), cooked food yes/no, one line
about them and the source page. Each address is placed on the map with OpenStreetMap Nominatim (free, one request a
second); an address it cannot place, or one more than 40 km from the city, gets the city centre and
`location_approx: true` (the rider is told to call for directions, and the first delivery's GPS becomes its
location). The same NGO is not added twice (names compared without case or brackets); a repeat search only fills
empty fields, so an admin's edits stay. `found_by` is `web_search` or `admin`, `source_url` the page it was found on.

```json
// POST /admin/ngos/search {"location_id": "<hyderabad-id>", "category_id": 4}
{ "place": "Hyderabad", "found": 6, "added": 5, "updated": 1,
  "status": "Found 6 NGOs in Hyderabad on the web: 5 new, 1 updated. 7 known in Hyderabad now · OpenAI gpt-5.5",
  "ngos": [{ "id": "…", "name": "…", "address": "Latifabad Unit 7", "lat": 25.39, "lng": 68.37, "location_approx": false,
             "phone": "022…", "takes_cooked_food": false, "categories": [{"id": 4, "name": "Blankets"}],
             "found_by": "web_search", "source_url": "https://…", "items_30d": 0, "is_active": true }] }
```

## Jobs, tracking, delivery to the NGO [Phase 4, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/admin/donations/{id}/rider-options` | admin | Approved riders: available first, then nearest (live GPS, else home area), then fewest active jobs |
| POST | `/admin/donations/{id}/assign` | admin | `{ "rider_id": "…" }` → job `assigned`, donation `rider_assigned` |
| POST | `/admin/donations/{id}/cancel-job` | admin | `{ "reason": "…" }`, only before pickup → donation back to `accepted` |
| GET | `/admin/tracking` | admin | Every active job with the rider's last GPS point and `stalled` |
| GET | `/rider/summary` | approved rider | Availability, active jobs, done today / total, rating |
| PATCH | `/rider/availability` | approved rider | `{ "is_available": true }` |
| GET | `/rider/jobs?filter=current\|history` | approved rider | Current = assigned, accepted and picked up |
| GET | `/rider/jobs/{id}` | the rider | One job |
| POST | `/rider/jobs/{id}/accept` | the rider | `assigned` → `accepted`. The donor's phone is shown after this |
| POST | `/rider/jobs/{id}/decline` | the rider | `{ "reason": "…" }`, before pickup → donation back to `accepted`, admins notified |
| POST | `/rider/jobs/{id}/pickup` | the rider | `{ "photo_url", "lat", "lng", "note"? }` → job and donation `picked_up` |
| POST | `/rider/jobs/{id}/deliver` | the rider | `{ "photo_url", "lat", "lng", "note"? }` at the NGO → job and donation `delivered` (the last step) |
| POST | `/rider/jobs/{id}/ping` | the rider | `{ "lat", "lng" }` about every 15 s while the job screen is open (204) |
| GET | `/donations/{id}/tracking` | donor, admin, the rider | Rider, last GPS point, path (last 240 points), `stalled`, pickup and point |

The donation detail (`GET /donations/{id}`) now also has `job` (current rider), `proofs`
(pickup and delivery photos with GPS and `distance_km` from where they should be) and
`hand_out`.

**Checks**
- Proof photos are taken with the camera, with GPS. A pickup photo more than 1 km from the pickup
  address raises a `far_from_pickup` flag (medium), and a delivery photo more than 1 km from the point
  raises `far_from_point` (high). The step still goes through; an admin reviews the flag (Phase 8 page).
- `stalled`: no GPS for 10+ minutes on an accepted or picked-up job.
- GPS is shared only while the rider's job screen is open (Expo Go has no background location).

Notifications are saved for the donor at every step (assigned, picked up, delivered to the NGO),
for the rider (new job, job taken off), and for admins (rider declined). The inbox screen and
`GET /notifications` come with the alerts in Phase 6.

## AI suggestions [Phase 5, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/ai/status` | logged in | `{ classifier: "ready" \| "not_installed" \| "no_model", version, accuracy, own_photo_accuracy, document_review }` |
| POST | `/ai/classify` | donor, admin | `{ "image_url" }` (our Cloudinary uploads only) → top 3 categories. 503 `classifier_not_ready` if the model is not installed |
| GET | `/admin/ai/stats` | admin | How often donors kept the AI's choice (top-1 / top-3) on real donations |
| GET | `/admin/donations/{id}/rider-options` | admin | Riders ranked by `score` (0–100) with `reasons` |
| POST | `/admin/riders/{id}/ai-review` | admin | Claude checks the rider's documents; result in the rider detail as `ai_review` |

```json
// POST /ai/classify   { "image_url": "https://res.cloudinary.com/<cloud>/image/upload/…/1.jpg" }
{ "model_version": "mobilenetv2-20261025-1030",
  "suggestions": [{ "category_id": 4, "name": "Blankets", "p": 0.92 },
                  { "category_id": 5, "name": "Winter support", "p": 0.05 },
                  { "category_id": 3, "name": "Clothes", "p": 0.02 }] }

// The donor app sends the suggestion with the donation (POST /donations "ai"):
{ "ai": { "category_id": 4, "confidence": 0.92, "top3": [{ "category_id": 4, "p": 0.92 }, …] } }

// GET /admin/donations/{id}/rider-options  (one item)
{ "id": "…", "full_name": "Usman Khan", "score": 87,
  "reasons": [{ "label": "1.2 km from pickup (live GPS)", "points": 37 }, { "label": "No active jobs", "points": 20 },
              { "label": "Available now", "points": 15 }, { "label": "New rider, no rating yet", "points": 10 },
              { "label": "Motorbike for a small load", "points": 10 }], … }
```

Scoring rules and evaluation: `docs/ai-evaluation.md`. Food urgency now also adds distance to the
nearest same-day food point and is refreshed while the food waits.

## Needs by area and disaster alerts [Phase 6A, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/needs?parent_id=` | logged in | Provinces (no `parent_id`) or the places inside one place, each with its need level per category and the reasons |
| POST | `/admin/needs/recompute` | admin | Rebuild need levels now (also runs every hour and after each data fetch) |
| GET | `/alerts` | logged in | Confirmed disasters of the last 30 days (donor app) |
| GET | `/admin/alerts?status=&limit=` | admin | All alerts, newest first |
| GET | `/admin/alerts/counts` | admin | `{unconfirmed, confirmed, handled, dismissed}` |
| GET | `/admin/alerts/{id}` | admin | One alert with places, figures, needs, sources, camps |
| POST | `/admin/alerts` | admin | Add an alert by hand (confirmed straight away) |
| POST | `/admin/alerts/{id}/status` | admin | `{"status": "confirmed" \| "dismissed" \| "handled" \| "unconfirmed"}` |
| PUT | `/admin/alerts/{id}/needs` | admin | Replace "what is needed": `[{"category_id": 2, "quantity_needed": 150}]` |
| POST | `/admin/needs/ai-scan` | admin | `{"location_id": <province> \| null}`: AI web scan of the last 90 days for current needs (1–4 min) |
| GET | `/admin/sources` | admin | Data sources with last run and result |
| POST | `/admin/sources/{kind}/run` | admin | Fetch now: `gdacs`, `hdx_hapi`, `web_search` (Claude news scan) |

**Need levels.** Each (area, category) gets a score 0–100: the strongest signal plus 5 for each other signal
of 25+. 80+ urgent (3), 55+ high (2), 30+ some (1).

| Signal | Source | Points |
|---|---|---|
| IPC Phase 3+ share (food, ration) | HDX HAPI `food-security` | ≥30% 85 · ≥20% 65 · ≥10% 40 |
| Staple price rise over ~3 months (ration; food −10) | HDX HAPI `food-prices-market-monitor` (WFP) | ≥20% 60 · ≥10% 45 |
| Poverty headcount (ration, food, clothes, school, hygiene) | HDX HAPI `poverty-rate` | ≥40% 40 · ≥25% 25 |
| Disaster alert, last 30 days (categories by type) | GDACS, Claude web scan, admin | severe 90 · moderate 65 · watch 40; unconfirmed ×0.8 |
| People in need, by sector (education → school supplies and books, health / WASH → hygiene, shelter → blankets, household and winter items, food → food and rations…) | OCHA via HDX HAPI `affected-people/humanitarian-needs` | share ≥40% 85 · ≥25% 65 · ≥10% 45; or 500k+ 75 · 100k+ 60 · 20k+ 40 |
| Rainfall over 3 months vs the long-term average (supporting only) | WFP / CHIRPS via HDX HAPI `climate/rainfall` | 25 when +100% **and** 50+ mm more than usual (flood risk: relief, hygiene, household, blankets), or −60% where 30+ mm usually falls (drought risk: food, rations, hygiene); last 45 days only. Below "some" on its own: it adds +5 to a real need |
| Displaced people living in the place (relief, rations, food, hygiene, blankets, household) | IOM DTM via HDX HAPI `affected-people/idps` (each operation's latest round) | 100k+ 70 · 20k+ 60 · 5k+ 45 · 1k+ 30 (alone: high at most) |

**Who works where (OCHA 3W, HDX HAPI `coordination-context/operational-presence`).** Each place in `/needs` also
has `orgs`, `who_works` (sector → organisations) and `neglected`: the categories in high or urgent need there with
no organisation working on a matching sector. UNHCR refugee totals (`affected-people/refugees-persons-of-concern`)
exist for Pakistan as a whole only, so they are saved as a short report in the library for the need finder.
HAPI does not publish every subject for every country; the HDX source status names what was missing.

A place shows the highest level found anywhere inside it. For a province or city, each need also has `place_count` and `places` (the places inside with that need, highest first), and its reasons come from the top few places, not only the highest one.

**Reasons in plain words.** Each reason's `why` is a short everyday sentence ("30% of people do not have enough food", "It rained 122% more than normal in the last 3 months. Floods may happen."). It also has `fresh` (`new` = last 3 months, `recent` = last 12 months, `old` = over a year, counts less), `strength` (`very strong` 80+, `strong` 55+, `medium` 30+, `weak`), and `old_year` when the data is over a year old.

**Report reader.** Every report in the library (ReliefWeb, uploads, saved links) is read once by the AI for
unmet needs per district: same rules as the web scan (a quote that shows the gap, who has been reached), plus the page
number. Findings are `report_need` indicators (same points as the web scan) linked to the report; archiving a report
removes them. New uploads and links are read in the background, ReliefWeb reports after each fetch, and anything
left every 2 hours. Long reports are trimmed to the ~40,000 characters that talk most about needs.

**Fresh data.** UN datasets are published every year or two, so two things keep the levels current:
- *Age weighting:* data more than a year old counts 0.75, more than two years 0.5, and its reason ends with
  "(old data, 2022)".
- *AI web scan* (`/admin/needs/ai-scan`, or `AI_NEEDS_EVERY_DAYS`): the AI (OpenAI or Claude) runs three searches at
  once (food and rations; shelter, winter and relief; health, hygiene and education) over news, UN and NGO reports
  from the last 90 days for one province (or all Pakistan), and returns needs per district with source links:
  urgent 70, high 55, some 35, plus 10 when no aid has reached the people yet. It looks for UNMET needs: each finding
  must quote the source's words showing the gap ("still waiting", "no assistance", "ran out"); findings that only say
  aid was distributed are dropped by a code check, also for stored older scans. At most 2 findings come from any one
  page, and NDMA's sitrep site (tables of relief handed out) is not searched. A scan replaces the previous one for that province; findings expire after 120 days.

```json
// GET /needs?parent_id=<sindh-id>
{ "place": { "id": "…", "name": "Sindh", "level": "province", "parent_id": null },
  "summary": [{ "category_id": 12, "name": "Emergency relief", "level": 3, "level_name": "urgent", "score": 90,
                "reasons": [{ "why": "Urban flooding in Lyari", "source": "Disaster alert", "date": "21 Aug 2026",
                              "place": "Lyari", "points": 90, "alert_id": "…" }] }],
  "children": [{ "id": "…", "name": "Karachi", "level": "city", "lat": 24.86, "lng": 67.0,
                 "has_children": true, "max_level": 3, "needs": [ /* same shape as summary */ ] }],
  "computed_at": "2026-10-25T08:00:00Z" }
```

Each alert also lists `ngos`: the NGOs we know in the cities of its places (name, city, phone, address), where riders
can take donations for that disaster; "Find NGOs near …" on the alert runs the same web search as `/admin/ngos/search`.

**Recommended donations.** Every alert has `recommended`: our categories that help with that type of disaster, in
order, each with `when` (`now` = first days, life-saving; `soon` = next weeks; `later` = recovery), a plain `why`,
`per_family` and `quantity` (affected families × per family, 6 people per family), and `listed` (already in "what is
needed"). `recommend_notes` explains adjustments: winter (Nov–Feb) moves blankets and winter support to `now`; three
weeks after the start, ready food gives way to rations and recovery items move up; a `watch` alert means "get ready".
"What is needed" is filled with the `now` and `soon` items; on the needs map an alert raises `now` items fully and
`soon` items ×0.8 (rules in `services/relief.py`).

| Disaster | Send now | Send soon | Later (recovery) |
|---|---|---|---|
| Flood | Emergency relief, food, hygiene, rations | Blankets, clothes, baby items | Household, school supplies, books |
| Earthquake | Emergency relief, blankets, food, mobility aids | Rations, hygiene, winter support, clothes, household, baby | School supplies, books |
| Cyclone | Emergency relief, food, hygiene, rations | Blankets, clothes, household, baby | School supplies |
| Drought | Rations, hygiene, baby items | Food, household (water containers) | Clothes, school supplies |
| Heatwave | Hygiene (water, ORS), baby items | Food, household (coolers), emergency relief (shade) | |
| Cold wave | Blankets, winter support, clothes | Baby items, food | Rations |
| Heavy rain | Emergency relief, hygiene | Blankets, food, household | Clothes |

**Where alerts come from.** GDACS every 30 minutes (Pakistan events only, placed by name or nearest city) and the
Claude web scan (NDMA, PDMA, PMD, ReliefWeb, Dawn, Express Tribune, The News, Geo, ARY, APP; last 72 hours).
Both create *unconfirmed* alerts with their source links; donors see an alert only after an admin confirms it.
"What is needed" is suggested from the disaster type and the affected families (6 people per family).

## Long-term deprivation layer [Phase 6C, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/admin/deprivation?parent_id=` | admin | Per place inside `parent_id`: each loaded measure with value, band, source and year; `here` for the place itself; loaded tables |
| POST | `/admin/deprivation/upload` | admin | Multipart: `file` (CSV or .xlsx, ≤5 MB), `measure`, `source`, `year`, optional `value_column`, `place_column`, `invert`, `add_missing` (default true) |
| DELETE | `/admin/deprivation/{measure}` | admin | Remove one table |
| GET | `/admin/deprivation/template` | admin | `{"filename", "csv"}`: province, place and an empty value for every province, city and district |

Measures: `out_of_school`, `illiteracy`, `no_safe_water`, `no_toilet`, `kutcha_housing`, `no_electricity`,
`food_insecurity` (shares) and `displaced` (people). Sources: PBS PSLM district survey (2019-20 is the latest district
round), PBS HIES 2024-25 (provinces only), IOM DTM sheets on HDX. IOM DTM displacement from HDX HAPI also fills
`displaced` where nothing was uploaded, whatever its age.

- **Reading a table:** the header is the first row that names a place column and holds no numbers (title rows above
  it are skipped). Place, province and number columns are found by name (District / Admin 2, Province / Admin 1,
  Value / Total / Individuals…) or given. Rows called Total, Pakistan or Overall are skipped. `invert` turns a
  "good" share (literacy rate, access to water) into the deprived share.
- **Places:** names match our places ("Kech District" → Kech), inside the row's province when there is a province
  column, including close spellings ("Kambar" / "Qambar"). With `add_missing`, an unknown district with a province
  is added as a region under it. The response gives `matched`, `added_places`, `unmatched`, `problems` and the
  columns `used`.
- **Bands:** `high` for the worst quarter of places with that measure, `moderate` above the median, else `lower`
  (`null` with fewer than 3 places). A larger place without its own figure shows the average of its districts
  (people are summed).
- Stored as `dep:<measure>` indicators. **They never change need levels.** The need finder gets the worst ones as
  [D#] facts marked "long-term, not this month's need".

## Report library, RAG need finder, appeals [Phase 6B, built]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/admin/rag/status` | admin | Embeddings on/off, Claude ready, ReliefWeb set up, counts, search mode |
| GET | `/admin/reports?status=&q=&limit=` | admin | Report library (archived hidden unless asked for) |
| GET | `/admin/reports/{id}` | admin | Report with its passages and place tags |
| POST | `/admin/reports/upload` | admin | Multipart: `file` (PDF or .txt, ≤15 MB), optional `title`, `publisher`, `published_at` |
| POST | `/admin/reports/link` | admin | `{"url": "https://…"}`: read a web page or online PDF |
| POST | `/admin/reports/{id}/fetch` | admin | Read the text of a link saved by the news scan or GDACS |
| POST | `/admin/reports/{id}/archive` · `/restore` | admin | Stop / start using a report |
| PUT | `/admin/chunks/{id}/places` | admin | `{"location_ids": […]}`: correct a passage's places |
| POST | `/admin/rag/embed-missing` | admin | Add vectors to passages stored before embeddings were installed |
| POST | `/admin/reports/{id}/find-needs` | admin | Report reader: the AI reads this report for unmet needs (again) |
| POST | `/admin/rag/find-needs?limit=10` | admin | Read the reports not read yet, newest first |
| POST | `/admin/need-finder/ask` | admin | RAG question (below) |
| POST | `/admin/appeals` | admin | Send an appeal to donors in chosen provinces |
| GET | `/admin/appeals?alert_id=` | admin | Appeals with how many donors they reached |
| POST | `/admin/appeals/{id}/end` | admin | Stop showing an appeal |
| GET | `/appeals/active` | logged in | Live appeals for my province (or all Pakistan) |
| GET | `/me/notifications?limit=` | logged in | `{unread, items[]}`: donation updates, appeals, rider messages |
| POST | `/me/notifications/read` | logged in | Mark all as read |
| POST | `/admin/sources/reliefweb/run` | admin | Fetch ReliefWeb Pakistan reports (needs `RELIEFWEB_APPNAME`) |

**How the need finder works (retrieval-augmented generation).**
1. *Ingest:* each report is split into ~350-word passages (60-word overlap) that keep their page number.
   Each passage is tagged with the Pakistani places it names (gazetteer), and gets a 384-number vector from
   `paraphrase-multilingual-MiniLM-L12-v2` (sentence-transformers) stored in pgvector.
2. *Retrieve:* hybrid search. Vector search (cosine distance) finds passages with the same meaning, Postgres
   full-text search finds the same words, and reciprocal rank fusion merges the two lists. A place filter keeps
   passages about that place, places inside it, or the province / city around it.
3. *Augment:* the top 8 passages ([S1]…), our computed need levels for the place and OCHA 3W "who works here"
   facts ([D1]…) go into the prompt. With a ReliefWeb appname, the most relevant recent ReliefWeb reports for the
   question are fetched live and added to the library first (UN agency reports are also fetched every 6 hours).
4. *Generate:* Claude answers only from those sources, plus web search (automatic when the library has little
   on the question, or always / off), cites every claim and names areas. Useful web pages can be saved into the library. Areas are matched to our places so the admin can open them or send an appeal.

Without embeddings installed, search is keyword only; without a Claude key, the need finder returns the passages
and need levels without a written answer.

```json
// POST /admin/need-finder/ask
{ "question": "Where in Karachi are blankets needed most this winter?", "location_id": "<karachi>", "category_id": 4,
  "web": "auto" }   // auto = also search the web when fewer than 3 library passages match the words; "always" | "off"
// 200
{ "summary": "Lyari needs blankets most: families sleep without them as nights get colder [S1].",
  "points": ["About half the families visited had no blanket [S1]", "Our data shows high need for winter items [D1]"],
  "note": "The reports cover Karachi only.",
  "answer": "summary + points as one text (older clients)",
  "confidence": "medium", "ai": true, "used_web": false,
  "areas": [{ "name": "Lyari", "need": "urgent", "categories": ["Blankets"], "reason": "… [S1]", "sources": ["S1"],
              "location_id": "…", "path": ["Sindh", "Karachi", "Karachi South", "Lyari"], "our_level": 2 }],
  "sources": [{ "id": "S1", "title": "Winter needs assessment", "publisher": "RAAZICID field team", "page": 2,
                "date": "2026-10-20T00:00:00", "places": ["Lyari"], "found_by": ["meaning", "words"], "cited": true, "text": "…" }],
  "facts": [{ "id": "D1", "place": "Sindh › Karachi › Karachi South › Lyari", "category": "Blankets", "level": "high", "score": 65, "why": "…" }],
  "web_results": [] }

// POST /admin/appeals
{ "title": "Blankets for Lyari", "message": "Nights are cold and many families have no blankets.",
  "location_id": "<lyari>", "category_ids": [4, 5], "province_ids": [], "all_pakistan": false, "alert_id": null, "days": 14 }
// 201: the appeal with "provinces": ["Sindh"] and "reached": <donors notified>
```

## Seasonal, flags, analytics, ratings [Phases 7–8]

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/suggestions?province_id=` | any logged-in user | Top 3–5 categories needed now, with reasons. No `province_id`: the user's home province |
| GET · POST · PATCH `/{id}` | `/admin/seasonal-rules` | admin | Rules editor. Switch a rule off with `{ "is_active": false }` |
| GET | `/admin/seasonal/forecast?province_id=&year=` | admin | 12-month grid (0–10 per category and month), upcoming Islamic events, `now` |
| GET | `/admin/flags?status=open\|dismissed\|action_taken\|all` | admin | Flag queue with the person, donation and evidence; `counts`, `rules` |
| POST | `/admin/flags/{id}/decision` | admin | `{ "action": "dismiss" \| "warn" \| "suspend", "note": "…" }` |
| POST | `/admin/flags/people/{user_id}/reactivate` | admin | Turn a suspended donor's account back on (riders: Riders page) |
| GET | `/admin/analytics/summary` | admin | Dashboard numbers: to-do counts, KPIs, 12 weekly points, by item, top cities, ratings |
| POST | `/donations/{id}/rating` | donor | `{ "score": 5, "comment": "…" }` once, after delivery. Returns the donation with `rating` |

**Seasonal rules.** Either Gregorian months (`start_month`–`end_month`, may wrap: 12–2 is Dec to Feb) or an
Islamic month (`hijri_month`, 9 = Ramadan). With `days_before_event` the rule counts down to the month's event
(Eid al-Fitr = 1 Shawwal, Eid al-Adha = 10 Dhu al-Hijjah). Islamic dates use the tabular calendar and can be
1–2 days off the moon-sighted date. Suggestion score = season (weight × 10 now, × 6 if it starts within 21 days)
+ the province's highest need level (urgent 40, high 25, some 10).

**Fraud rules** (`services/fraud.py`): `far_from_pickup`, `far_from_ngo` (photo > 1 km away), `too_fast`
(over 80 km/h for 2 km+), `reused_photo` (same link for another donation), `burst` (> 5 donations in an hour),
`low_rating` (1–2 stars). One open flag per rule and thing. Suspend = rider status `suspended` (as on the Riders
page) or, for a donor, account off and logged out.

```json
// GET /suggestions
{ "province": { "id": "…", "name": "Sindh" }, "date": "2027-01-25",
  "items": [ { "category_id": 6, "slug": "hygiene", "name": "Hygiene items", "score": 40,
               "reasons": [ { "kind": "need", "why": "Urgent need in Lyari: Flood alert in the area" } ] },
             { "category_id": 4, "slug": "blankets", "name": "Blankets", "score": 30,
               "reasons": [ { "kind": "season", "why": "Winter: Dec to Feb" } ] } ] }
```
