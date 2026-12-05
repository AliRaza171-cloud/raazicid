import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BarList, LineChart } from "../components/Charts";
import { PageHeader } from "../components/Layout";
import { api, API_URL, type AiStats, type AiStatus, type Analytics, type Category, type SuggestionsOut } from "../lib/api";

type Health = { status: string; database?: string; pgvector?: boolean };

const shortWeek = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-PK", { day: "numeric", month: "short" });
const n = (v: number | null | undefined) => (v == null ? "–" : v.toLocaleString("en-PK"));

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}

/** Phase 8: what happened, what needs the admin, what to ask donors for. The Phase 1 setup check is at the bottom. */
export default function Dashboard() {
  const [a, setA] = useState<Analytics | null>(null);
  const [now, setNow] = useState<SuggestionsOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [db, setDb] = useState<Health | null>(null);
  const [dbError, setDbError] = useState<string | null>(null);
  const [cats, setCats] = useState<Category[]>([]);
  const [ai, setAi] = useState<AiStatus | null>(null);
  const [aiStats, setAiStats] = useState<AiStats | null>(null);

  useEffect(() => {
    api<Analytics>("/admin/analytics/summary").then(setA).catch((e) => setError(String(e.message ?? e)));
    api<SuggestionsOut>("/suggestions").then(setNow).catch(() => undefined);
    api<Health>("/health/db").then(setDb).catch((e) => setDbError(String(e.message ?? e)));
    api<Category[]>("/categories").then(setCats).catch(() => undefined);
    api<AiStatus>("/ai/status").then(setAi).catch(() => undefined);
    api<AiStats>("/admin/ai/stats").then(setAiStats).catch(() => undefined);
  }, []);

  const chip = (ok: boolean | null) =>
    ok === null ? <span className="chip wait">Checking</span> : ok ? <span className="chip ok">OK</span> : <span className="chip bad">Not reachable</span>;

  const todo = a ? [
    { n: a.to_do.donations_to_review, label: "donations to review", to: "/donations" },
    { n: a.to_do.waiting_for_rider, label: "accepted, need a rider", to: "/donations?status=accepted" },
    { n: a.to_do.riders_to_approve, label: "riders to approve", to: "/riders" },
    { n: a.to_do.alerts_to_check, label: "disaster alerts to check", to: "/disasters" },
    { n: a.to_do.flags_open, label: "fraud flags to review", to: "/flags" },
  ] : [];

  return (
    <>
      <PageHeader title="Dashboard" sub="What happened, what needs you, and what to ask donors for." />
      <main className="page">
        {error && <div className="flash bad">Could not load the numbers: {error}</div>}

        <section className="card">
          <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>Needs your action</h2>
          {!a ? <span className="muted">Loading…</span> : (
            <div className="todo-list">
              {todo.map((t) => (
                <Link key={t.label} to={t.to} className={`todo-item${t.n === 0 ? " zero" : ""}`}>
                  <b>{t.n}</b><span className="small">{t.label}</span>
                </Link>
              ))}
            </div>
          )}
        </section>

        {a && (
          <section className="grid-kpi kpi-row">
            <Kpi label="Donations" value={n(a.donations.total)} sub={`${n(a.donations.last_30_days)} in the last 30 days`} />
            <Kpi label="Delivered to NGOs" value={n(a.donations.by_status.delivered)} sub={`${n(a.donations.delivered_30_days)} in the last 30 days · ${n(a.donations.items_delivered)} items`} />
            <Kpi label="Time to deliver" value={a.donations.avg_hours_to_deliver == null ? "–" : `${a.donations.avg_hours_to_deliver} h`}
              sub={a.donations.avg_trip_minutes == null ? "posted to delivered, last 90 days" : `average · rider trip ${a.donations.avg_trip_minutes} min`} />
            <Kpi label="Riders" value={n(a.people.riders_approved)} sub={`${n(a.people.riders_available)} available now · ${n(a.people.riders_pending)} waiting`} />
            <Kpi label="NGOs" value={n(a.ngos.active)} sub={`${n(a.ngos.phone_confirmed)} confirmed by phone · ${n(a.ngos.received_90_days)} received items`} />
            <Kpi label="Rider rating" value={a.ratings.average == null ? "–" : `${a.ratings.average.toFixed(1)} / 5`}
              sub={a.ratings.count ? `from ${a.ratings.count} donor rating${a.ratings.count > 1 ? "s" : ""}` : "no ratings yet"} />
          </section>
        )}

        {a && (
          <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 20 }}>
            <div className="card">
              <h2 style={{ margin: "0 0 2px", fontSize: 16 }}>Donations per week</h2>
              <p className="muted small" style={{ margin: "0 0 10px" }}>Last 12 weeks. Point at a week for its numbers.</p>
              <LineChart title="Donations posted and delivered per week, last 12 weeks"
                labels={a.weekly.map((w) => shortWeek(w.week))}
                series={[{ name: "Posted", values: a.weekly.map((w) => w.created) }, { name: "Delivered", values: a.weekly.map((w) => w.delivered) }]} />
            </div>
            <div className="card">
              <h2 style={{ margin: "0 0 2px", fontSize: 16 }}>Donations by item</h2>
              <p className="muted small" style={{ margin: "0 0 12px" }}>Posted in the last 90 days. Point at a bar to see how many were delivered.</p>
              {a.by_category.length === 0 ? <span className="muted">No donations yet.</span> : (
                <BarList title="Donations by item, last 90 days"
                  rows={a.by_category.slice(0, 8).map((c) => ({ label: c.name, value: c.created, detail: `${c.delivered} delivered · ${c.items} items` }))} />
              )}
            </div>
          </section>
        )}

        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 20 }}>
          <div className="card">
            <h2 style={{ margin: "0 0 2px", fontSize: 16 }}>Most needed now{now?.province ? ` in ${now.province.name}` : " in Pakistan"}</h2>
            <p className="muted small" style={{ margin: "0 0 12px" }}>From the season, Islamic events and need data. <Link to="/seasonal">Seasonal planner</Link></p>
            {!now ? <span className="muted">Loading…</span> : now.items.length === 0 ? <span className="muted">Nothing stands out today.</span> : (
              <ol className="need-list">
                {now.items.map((s, i) => (
                  <li key={s.category_id}>
                    <span className="need-rank">{i + 1}</span>
                    <div><strong>{s.name}</strong><div className="small muted">{s.reasons[0]?.why}</div></div>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div className="card">
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>Where donations come from</h2>
            {!a ? <span className="muted">Loading…</span> : a.top_cities.length === 0 ? <span className="muted">No donations yet.</span> : (
              <BarList title="Donations by city, last 90 days" rows={a.top_cities.map((c) => ({ label: c.name, value: c.donations }))} />
            )}
            {a && a.flags.high > 0 && (
              <div className="flash bad" style={{ marginTop: 14, display: "flex", gap: 10, alignItems: "center" }}>
                <span style={{ marginRight: "auto" }}>{a.flags.high} high-risk flag{a.flags.high > 1 ? "s" : ""} open</span>
                <Link className="btn small danger" to="/flags">Review</Link>
              </div>
            )}
          </div>
        </section>

        <details className="card">
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>System status and AI</summary>
          <div className="grid-kpi" style={{ marginTop: 14 }}>
            <div>
              <div className="kpi-label">Backend API</div>
              <div style={{ marginTop: 8 }}>{chip(a ? true : error ? false : null)}</div>
              <div className="small muted" style={{ marginTop: 8 }}>{API_URL}</div>
            </div>
            <div>
              <div className="kpi-label">Database (Neon)</div>
              <div style={{ marginTop: 8 }}>{chip(db ? db.database === "reachable" : dbError ? false : null)}</div>
            </div>
            <div>
              <div className="kpi-label">pgvector (for RAG)</div>
              <div style={{ marginTop: 8 }}>{chip(db ? Boolean(db.pgvector) : dbError ? false : null)}</div>
            </div>
            <div>
              <div className="kpi-label">Seed data</div>
              <div className="kpi-value">{cats.length} / 12</div>
              <div className="small muted">categories</div>
            </div>
            <div>
              <div className="kpi-label">Photo classifier</div>
              <div style={{ marginTop: 6 }}>
                {ai === null ? <span className="chip wait">Checking</span>
                  : ai.classifier === "ready" ? <span className="chip ok">Ready</span>
                  : <span className="chip warn">{ai.classifier === "not_installed" ? "PyTorch not installed" : "Model files missing"}</span>}
              </div>
              {ai?.accuracy != null && <div className="muted small" style={{ marginTop: 6 }}>Test accuracy {Math.round(ai.accuracy * 100)}%</div>}
            </div>
            <div>
              <div className="kpi-label">Donors kept the AI's choice</div>
              <div className="kpi-value">{aiStats?.top1_rate != null ? `${Math.round(aiStats.top1_rate * 100)}%` : "–"}</div>
              <div className="muted small">{aiStats ? `${aiStats.top1_kept} of ${aiStats.donations_with_ai} donations` : ""}</div>
            </div>
            <div>
              <div className="kpi-label">AI document check</div>
              <div style={{ marginTop: 6 }}>{ai === null ? <span className="chip wait">Checking</span> : ai.document_review ? <span className="chip ok">Ready</span> : <span className="chip warn">Add an AI key</span>}</div>
            </div>
          </div>
          {dbError && <div className="flash bad" style={{ marginTop: 12 }}>Database check failed: {dbError}</div>}
        </details>
      </main>
    </>
  );
}
