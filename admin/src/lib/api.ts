// Fetch wrapper for the RAAZICID API: adds the token, refreshes it once on 401, readable errors.

export const API_URL: string = import.meta.env.VITE_API_URL ?? "http://localhost:8000/api/v1";

const ACCESS_KEY = "raazicid_admin_access";
const REFRESH_KEY = "raazicid_admin_refresh";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* storage blocked: session lasts until the tab closes */
  }
}

let memAccess: string | null = read(ACCESS_KEY);
let memRefresh: string | null = read(REFRESH_KEY);
let onSignedOut: (() => void) | null = null;

export function setSignedOutHandler(fn: () => void) {
  onSignedOut = fn;
}

export function saveTokens(access: string, refresh: string) {
  memAccess = access;
  memRefresh = refresh;
  write(ACCESS_KEY, access);
  write(REFRESH_KEY, refresh);
}

export function clearTokens() {
  memAccess = null;
  memRefresh = null;
  write(ACCESS_KEY, null);
  write(REFRESH_KEY, null);
}

export const getRefreshToken = () => memRefresh;

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function readError(res: Response): Promise<ApiError> {
  let code = "http_error";
  let message = `Something went wrong (${res.status})`;
  try {
    const d = (await res.json())?.detail;
    if (d && typeof d === "object" && !Array.isArray(d)) {
      code = d.code ?? code;
      message = d.message ?? message;
    } else if (Array.isArray(d) && d.length) {
      code = "validation_error";
      message = String(d[0]?.msg ?? message).replace(/^Value error, /, "");
    } else if (typeof d === "string") {
      message = d;
    }
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, code, message);
}

async function rawFetch(path: string, init: RequestInit, token: string | null): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  // FormData (file uploads) sets its own multipart Content-Type
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  try {
    return await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", `Cannot reach the API at ${API_URL}. Is the backend running?`);
  }
}

let refreshing: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      if (!memRefresh) return false;
      const res = await rawFetch("/auth/refresh", { method: "POST", body: JSON.stringify({ refresh_token: memRefresh }) }, null);
      if (!res.ok) return false;
      const data = await res.json();
      saveTokens(data.access_token, data.refresh_token);
      return true;
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res = await rawFetch(path, init, memAccess);
  if (res.status === 401 && memAccess && !path.startsWith("/auth/")) {
    if (await tryRefresh()) {
      res = await rawFetch(path, init, memAccess);
    } else {
      clearTokens();
      onSignedOut?.();
    }
  }
  if (!res.ok) throw await readError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---- Shared types (see docs/api-contract.md) ----

export type RiderStatus = "pending" | "approved" | "rejected" | "suspended";

export interface User {
  id: string;
  role: "donor" | "rider" | "admin";
  full_name: string;
  phone: string;
  email: string | null;
  location_path: string[];
}

export interface TokenOut {
  user: User;
  access_token: string;
  refresh_token: string;
}

export interface Category {
  id: number;
  slug: string;
  name: string;
  is_perishable: boolean;
}

export interface LocationItem {
  id: string;
  name: string;
  level: "province" | "city" | "region" | "area";
  parent_id: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface RiderItem {
  id: string;
  full_name: string;
  phone: string;
  vehicle_type: "motorbike" | "rickshaw" | "pickup";
  vehicle_number: string;
  status: RiderStatus;
  location_path: string[];
  documents_count: number;
  created_at: string;
}

export interface RiderDetail extends RiderItem {
  email: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  documents: { id: string; doc_type: string; file_url: string; created_at: string }[];
  ai_review: { summary: string; checks: { label: string; ok: boolean | null; detail: string }[]; model: string; created_at: string } | null;
}

export interface AiStatus {
  classifier: "ready" | "not_installed" | "no_model";
  version: string | null;
  accuracy: number | null;
  own_photo_accuracy: number | null;
  document_review: boolean;
  ai_model?: string;     // e.g. "OpenAI gpt-5.5"
}

export interface AiStats {
  donations_with_ai: number;
  top1_kept: number;
  top3_hit: number;
  top1_rate: number | null;
  top3_rate: number | null;
  by_category: { category_id: number; name: string; suggested: number; kept: number }[];
}

export type DonationStatus =
  | "in_review" | "accepted" | "rejected" | "rider_assigned" | "picked_up" | "delivered" | "cancelled";

export interface DonationItem {
  id: string;
  ref: string;
  title: string;
  category: { id: number; name: string };
  quantity: number;
  status: DonationStatus;
  is_food: boolean;
  urgency_score: number | null;
  photo_url: string | null;
  pickup_area: string[];
  ngo_name: string | null;
  donor_name: string | null;
  created_at: string;
}

export interface Donation extends DonationItem {
  description: string | null;
  condition: "new" | "good" | "used" | null;
  food_type: "cooked" | "dry" | null;
  prepared_at: string | null;
  urgency_reasons: { label: string; points: number }[];
  pickup: { address: string; lat: number; lng: number; location_id: string | null; location_path: string[]; from: string | null; to: string | null };
  ngo: { id: string; name: string; address: string; location_path: string[]; lat: number; lng: number; phone: string | null; location_approx: boolean } | null;
  reject_reason: string | null;
  photos: string[];
  history: { from_status: DonationStatus | null; to_status: DonationStatus; note: string | null; by_name: string | null; at: string }[];
  donor: { id: string; full_name: string; phone: string; donations_count: number };
  ai: { category_id: number; confidence: number; top3: { category_id: number; p: number }[] } | null;
  can_cancel: boolean;
  job: { id: string; status: JobStatus; rider_id: string; rider_name: string; rider_phone: string; vehicle: string; assigned_at: string } | null;
  proofs: { kind: "pickup_proof" | "delivery_proof"; url: string; lat: number | null; lng: number | null; distance_km: number | null; at: string }[];
  rating?: { score: number; comment: string | null; rider_name: string | null; created_at: string } | null;
  can_rate?: boolean;
}

export type JobStatus = "assigned" | "accepted" | "declined" | "picked_up" | "delivered" | "cancelled";

export interface RiderOption {
  id: string;
  full_name: string;
  phone: string;
  vehicle_type: string;
  vehicle_number: string;
  is_available: boolean;
  active_jobs: number;
  match: "same_area" | "same_region" | "same_city" | "same_province" | "other";
  distance_km: number | null;
  last_seen_at: string | null;
  rating_avg: number | null;
  score: number;
  reasons: { label: string; points: number }[];
}

export interface Place {
  name: string | null;
  address: string;
  lat: number;
  lng: number;
  area: string[];
  contact_name: string | null;
  contact_phone: string | null;
  approx?: boolean;   // NGO found on the web: only the city centre is known
}

export interface LatLngAt {
  lat: number;
  lng: number;
  at: string;
}

export interface TrackingItem {
  job_id: string;
  job_status: JobStatus;
  donation_id: string;
  donation_ref: string;
  title: string;
  rider_name: string;
  rider_phone: string;
  heading_to: "pickup" | "ngo";
  last: LatLngAt | null;
  minutes_since_ping: number | null;
  stalled: boolean;
  pickup: Place;
  ngo: Place | null;
}

export interface Tracking {
  job_status: JobStatus | null;
  heading_to: "pickup" | "ngo" | null;
  last: LatLngAt | null;
  path: LatLngAt[];
  stalled: boolean;
  pickup: Place;
  ngo: Place | null;
}

export interface NgoOption {
  id: string;
  name: string;
  address: string;
  location_path: string[];
  distance_km: number;
  match: "same_area" | "same_region" | "same_city" | "same_province" | "other";
  phone: string | null;
  takes_cooked_food: boolean;
  location_approx: boolean;
  found_by: string;
  source_url: string | null;
  items_30d: number;
  works_text?: string | null;    // OCHA 3W: where it works by sector
  disaster?: string | null;      // why it suits a disaster this donation can help
  phone_confirmed?: boolean;
  ban_checked?: boolean;
  registration?: string | null;
}

export interface Ngo {
  id: string;
  name: string;
  location_id: string;
  location_path: string[];
  address: string;
  lat: number;
  lng: number;
  location_approx: boolean;     // only the city centre is known: call first; the first delivery fixes it
  phone: string | null;
  website: string | null;
  about: string | null;
  takes_cooked_food: boolean;
  source_url: string | null;
  found_by: "web_search" | "admin" | string;
  is_active: boolean;
  categories: { id: number; name: string }[];   // empty = takes everything
  items_30d: number;
  created_at: string;
  place_warning?: string | null;
  works?: { place: string; sectors: string[] }[];   // OCHA 3W, matched by name
  works_text?: string | null;
  phone_confirmed_at?: string | null;               // called: they take our items
  ban_checked_at?: string | null;                   // not on a banned-organisation list
  registration?: string | null;                     // e.g. PCP certified
}

export interface NgoOsm {
  place: string;
  found: number;
  added: number;
  located: number;
  status: string;
  ngos: Ngo[];
}

export interface NgoSearch {
  place: string;
  found: number;
  added: number;
  updated: number;
  status: string;
  ngos: Ngo[];
}

// ---------- Phase 6: needs by area, disaster alerts, data sources ----------

export interface NeedReason {
  why: string;
  source: string;
  date: string | null;
  place?: string | null;
  points: number;
  alert_id?: string;
  url?: string | null;   // source link (AI web scan)
  old?: boolean;         // data more than a year old (counts less)
  old_year?: number | null;
  fresh?: "new" | "recent" | "old";                        // last 3 months / this year / over a year
  strength?: "very strong" | "strong" | "medium" | "weak"; // how much this reason weighs
  quote?: string | null; // AI web scan / report reader: the source's words that show the gap
  report_id?: string | null; // report reader: the library report
  reached?: "none" | "partial" | "unknown";
}

export interface AreaNeed {
  category_id: number;
  name: string;
  level: 0 | 1 | 2 | 3;
  level_name: "none" | "some" | "high" | "urgent";
  score: number;
  reasons: NeedReason[];
  place_count?: number;                                     // how many places inside have this need
  places?: { name: string; level: 0 | 1 | 2 | 3 }[];        // the top ones, highest first
}

export interface DepValue {
  value: number;
  display: string;
  band: "high" | "moderate" | "lower" | null;
  places: number;
  source: string;
  year: number | null;
}

export interface Deprivation {
  measures: { measure: string; label: string; share: boolean; categories: string[]; sources: string[] }[];
  rows: { id: string; name: string; level: LocationItem["level"]; values: Record<string, DepValue>; high: number }[];
  here: Record<string, DepValue> | null;
  tables: { measure: string; label: string; hint: string; share: boolean; rows: number; source: string | null; year: number | null }[];
}

export interface AreaRow {
  id: string;
  name: string;
  level: LocationItem["level"];
  lat: number | null;
  lng: number | null;
  has_children: boolean;
  max_level: number;
  needs: AreaNeed[];
  orgs: number;                          // organisations working here (OCHA 3W)
  who_works: Record<string, string[]>;   // sector -> organisations
  neglected: string[];                   // categories in high need with nobody working on them
}

export interface AreaNeeds {
  place: { id: string; name: string; level: string; parent_id: string | null } | null;
  summary: AreaNeed[] | null;
  children: AreaRow[];
  computed_at: string | null;
  has_3w: boolean;
}

export type AlertType = "flood" | "earthquake" | "cyclone" | "drought" | "heatwave" | "cold_wave" | "heavy_rain" | "other";
export type AlertSeverity = "watch" | "moderate" | "severe";
export type AlertStatus = "unconfirmed" | "confirmed" | "handled" | "dismissed";

export interface Alert {
  id: string;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  title: string;
  summary: string | null;
  figures: Record<string, number>;
  started_at: string | null;
  created_at: string;
  confirmed_at: string | null;
  from_gdacs: boolean;
  places: { id: string; name: string; path: string[]; lat: number | null; lng: number | null }[];
  needs: { category_id: number; name: string; quantity_needed: number | null; quantity_pledged: number }[];
  recommended?: { category_id: number; name: string; when: "now" | "soon" | "later"; why: string; per_family: number; quantity: number | null; listed: boolean }[];
  recommend_notes?: string[];
  families?: number | null;
  sources: { title: string; url: string | null; publisher: string | null; published_at: string | null }[];
  ngos: { id: string; name: string; city: string; city_id: string; phone: string | null; address: string; why?: string; works_text?: string | null; active_here?: boolean; checked?: boolean;
    takes?: string[]; takes_everything?: boolean; lat?: number; lng?: number; location_approx?: boolean }[];
}

export interface DataSource {
  kind: string;
  name: string;
  is_enabled: boolean;
  every_minutes: number | null;
  last_run_at: string | null;
  last_status: string | null;
  can_run: boolean;
}

// ---------- Phase 6B: report library, need finder, appeals ----------

export type ReportStatus = "new" | "tagged" | "needs_review" | "archived";

export interface ReportItem {
  id: string;
  title: string;
  publisher: string | null;
  url: string | null;
  source: string;
  source_kind: string;
  status: ReportStatus;
  published_at: string | null;
  created_at: string;
  chunks: number;
  places: string[];
  has_text: boolean;
}

export interface ChunkTag { id: string; name: string; path: string[]; confidence: number; confirmed: boolean }

export interface ReportChunk {
  id: string;
  index: number;
  page: number | null;
  text: string;
  has_embedding: boolean;
  places: ChunkTag[];
}

export interface ReportFinding {
  area: string | null;
  category: string;
  level: number;
  why: string | null;
  unmet: string | null;
  reached: "none" | "partial" | "unknown" | null;
  page: number | null;
  date: string | null;
}

export interface ReportDetail extends ReportItem {
  chunk_list: ReportChunk[];
  needs_checked_at: string | null;   // when the AI read it for unmet needs
  findings: ReportFinding[];
}

export interface RagStatus {
  embeddings: { available: boolean; model: string; note: string };
  claude: boolean;       // older name for "ai"
  ai: boolean;
  ai_model: string;      // e.g. "OpenAI gpt-5.5"
  needs_waiting: number; // reports not read for unmet needs yet
  reliefweb: boolean;
  reports: number;
  chunks: number;
  chunks_with_vectors: number;
  search: string;
}

export interface FinderSource {
  id: string;
  report_id: string;
  title: string;
  publisher: string | null;
  url: string | null;
  page: number | null;
  date: string | null;
  text: string;
  places: string[];
  found_by: string[];
  cited?: boolean;
}

export interface FinderArea {
  name: string;
  need: "urgent" | "high" | "some";
  categories: string[];
  reason: string;
  sources: string[];
  location_id: string | null;
  path: string[];
  our_level: number | null;
}

export interface FinderAnswer {
  question: string;
  place: string | null;
  category: string | null;
  answer: string;
  summary: string;      // one plain sentence
  points: string[];     // up to 4 short points, each with [S1] / [D1] / [Web]
  note: string;         // what the sources do not cover
  areas: FinderArea[];
  confidence: "low" | "medium" | "high";
  sources: FinderSource[];
  facts: { id: string; location_id: string; place: string; category: string; level: string; score: number; why: string; kind?: "3w" | "dep"; text?: string }[];
  reliefweb_checked?: boolean;
  reliefweb_found?: number;
  web_results: { url: string; title: string; snippet: string; cited: boolean; age?: string }[];
  used_web: boolean;
  web_mode: "auto" | "always" | "off";
  ai: boolean;
  model: string;
}

export interface Appeal {
  id: string;
  title: string;
  message: string;
  place: string[];
  location_id: string;
  categories: { id: number; name: string }[];
  provinces: string[];
  alert_id: string | null;
  sent_at: string | null;
  ends_at: string | null;
  live: boolean;
  reached: number;
}

// ---------- Phase 7: seasonal suggestions ----------
export interface Suggestion {
  category_id: number;
  slug: string;
  name: string;
  score: number;
  reasons: { kind: "season" | "need"; why: string }[];
}

export interface SuggestionsOut {
  province: { id: string; name: string } | null;
  date: string;
  items: Suggestion[];
}

export interface SeasonalRule {
  id: string;
  name: string;
  category_id: number;
  category: string;
  start_month: number | null;
  end_month: number | null;
  hijri_month: number | null;
  days_before_event: number | null;
  province_id: string | null;
  province: string | null;
  weight: number;
  is_active: boolean;
  when: string;
  active_now: boolean;
}

export interface Forecast {
  year: number;
  province: string | null;
  months: string[];
  rows: { category_id: number; name: string; values: number[]; peak_months: string[]; rules: string[] }[];
  events: { name: string; date: string }[];
  hijri_note: string;
  now: Suggestion[];
}

// ---------- Phase 8: fraud flags, analytics ----------
export type FlagState = "open" | "dismissed" | "action_taken";

export interface FraudFlagItem {
  id: string;
  rule_code: string;
  rule: string;
  severity: "low" | "medium" | "high";
  status: FlagState;
  entity_type: "job" | "donation" | "user";
  entity_id: string;
  evidence: Record<string, unknown>;
  created_at: string;
  person: { id: string; name: string; phone: string; role: "donor" | "rider" | "admin"; is_active: boolean; suspended: boolean } | null;
  donation: { id: string; ref: string; title: string; status: string } | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  note: string | null;
  earlier_flags: number;
}

export interface FlagList {
  items: FraudFlagItem[];
  total: number;
  counts: { open: number; dismissed: number; action_taken: number; high_open: number };
  rules: Record<string, string>;
}

export interface Analytics {
  generated_at: string;
  donations: {
    total: number;
    by_status: Record<string, number>;
    last_30_days: number;
    delivered_30_days: number;
    items_delivered: number;
    food_delivered: number;
    avg_hours_to_deliver: number | null;
    avg_trip_minutes: number | null;
  };
  people: { donors: number; riders_approved: number; riders_pending: number; riders_available: number };
  ngos: { active: number; phone_confirmed: number; received_90_days: number };
  ratings: { count: number; average: number | null; by_score: Record<string, number> };
  flags: { open: number; high: number; by_severity: Record<string, number> };
  to_do: { donations_to_review: number; waiting_for_rider: number; riders_to_approve: number; alerts_to_check: number; flags_open: number };
  weekly: { week: string; created: number; delivered: number }[];
  by_category: { category_id: number; name: string; created: number; delivered: number; items: number }[];
  top_cities: { name: string; donations: number }[];
}
