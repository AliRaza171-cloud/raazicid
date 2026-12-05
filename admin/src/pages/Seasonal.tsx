import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeader } from "../components/Layout";
import { api, type Category, type Forecast, type LocationItem, type SeasonalRule } from "../lib/api";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HIJRI = ["Muharram", "Safar", "Rabi al-Awwal", "Rabi al-Thani", "Jumada al-Ula", "Jumada al-Thani",
  "Rajab", "Shaban", "Ramadan", "Shawwal", "Dhu al-Qadah", "Dhu al-Hijjah"];
/** Islamic months that have an event a rule can count down to (matches backend services/seasons.py). */
const EVENTS: Record<number, string> = { 10: "Eid al-Fitr", 12: "Eid al-Adha", 1: "Ashura", 3: "Eid Milad-un-Nabi" };

/** 0-10 strength -> one of 6 steps of a single blue ramp (light = little, dark = a lot). */
const step = (v: number) => (v <= 0 ? 0 : v <= 2 ? 1 : v <= 4 ? 2 : v <= 6 ? 3 : v <= 8 ? 4 : 5);
const longDate = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-PK", { day: "numeric", month: "short", year: "numeric" });

type Kind = "months" | "hijri" | "event";
const emptyForm = { name: "", category_id: "", kind: "months" as Kind, start_month: "12", end_month: "2", hijri_month: "9",
  days_before_event: "14", province_id: "", weight: "2" };

export default function Seasonal() {
  const thisYear = new Date().getFullYear();
  const [provinces, setProvinces] = useState<LocationItem[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [province, setProvince] = useState("");
  const [year, setYear] = useState(thisYear);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [rules, setRules] = useState<SeasonalRule[]>([]);
  const [hover, setHover] = useState<{ cat: string; month: number; value: number; rules: string[] } | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<LocationItem[]>("/locations").then(setProvinces).catch(() => undefined);
    api<Category[]>("/categories").then(setCats).catch(() => undefined);
  }, []);

  const loadRules = useCallback(() => {
    api<SeasonalRule[]>("/admin/seasonal-rules").then(setRules).catch((e) => setError(e.message));
  }, []);

  const loadForecast = useCallback(() => {
    const q = new URLSearchParams({ year: String(year) });
    if (province) q.set("province_id", province);
    setForecast(null);
    api<Forecast>(`/admin/seasonal/forecast?${q}`).then(setForecast).catch((e) => setError(e.message));
  }, [province, year]);

  useEffect(loadRules, [loadRules]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 3000);
    return () => clearTimeout(t);
  }, [flash]);
  useEffect(loadForecast, [loadForecast]);

  const saveRule = async (r: SeasonalRule, change: Partial<SeasonalRule>) => {
    setError(null);
    try {
      const updated = await api<SeasonalRule>(`/admin/seasonal-rules/${r.id}`, { method: "PATCH", body: JSON.stringify(change) });
      setRules((rs) => rs.map((x) => (x.id === r.id ? updated : x)));
      loadForecast();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const addRule = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const body: Record<string, unknown> = {
      name: form.name.trim(), category_id: Number(form.category_id), weight: Number(form.weight),
      province_id: form.province_id || null,
    };
    if (form.kind === "months") Object.assign(body, { start_month: Number(form.start_month), end_month: Number(form.end_month) });
    else body.hijri_month = Number(form.hijri_month);
    if (form.kind === "event") body.days_before_event = Number(form.days_before_event);
    try {
      await api("/admin/seasonal-rules", { method: "POST", body: JSON.stringify(body) });
      setForm(emptyForm);
      setFlash("Rule added");
      loadRules();
      loadForecast();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const currentMonth = year === thisYear ? new Date().getMonth() : -1;
  const provinceName = provinces.find((p) => p.id === province)?.name;

  return (
    <>
      <PageHeader title="Seasonal planner" sub="Which items are needed most, month by month, from the season and Islamic events.">
        <select className="select" value={province} onChange={(e) => setProvince(e.target.value)} aria-label="Province">
          <option value="">All Pakistan</option>
          {provinces.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="select" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
          {[thisYear - 1, thisYear, thisYear + 1].map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </PageHeader>
      <main className="page">
        {error && <div className="flash bad">{error}</div>}
        {flash && <div className="flash ok">{flash}</div>}

        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 20 }}>
          <div className="card">
            <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Most needed now{provinceName ? ` in ${provinceName}` : " in Pakistan"}</h2>
            <p className="muted small" style={{ margin: "0 0 14px" }}>Donors see this list on the app's home screen.</p>
            {!forecast ? <span className="muted">Loading…</span> : forecast.now.length === 0 ? (
              <span className="muted">Nothing stands out today.</span>
            ) : (
              <ol className="need-list">
                {forecast.now.map((s, i) => (
                  <li key={s.category_id}>
                    <span className="need-rank">{i + 1}</span>
                    <div>
                      <strong>{s.name}</strong>
                      {s.reasons.map((r, j) => (
                        <div key={j} className="small" style={{ color: "var(--ink-2)", marginTop: 2 }}>
                          <span className={`chip ${r.kind === "need" ? "warn" : "info"}`} style={{ minHeight: 20, marginRight: 6 }}>
                            {r.kind === "need" ? "Need" : "Season"}
                          </span>
                          {r.why}
                        </div>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div className="card">
            <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Coming up</h2>
            <p className="muted small" style={{ margin: "0 0 14px" }}>{forecast?.hijri_note}</p>
            <table className="table">
              <tbody>
                {(forecast?.events ?? []).map((ev) => (
                  <tr key={ev.name + ev.date}>
                    <td style={{ paddingLeft: 0 }}><strong>{ev.name}</strong></td>
                    <td className="muted">about {longDate(ev.date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card" style={{ overflowX: "auto" }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", marginBottom: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16, marginRight: "auto" }}>12-month plan, {year}{provinceName ? `, ${provinceName}` : ""}</h2>
            <div className="legend">
              <span className="muted">Seasonal pull:</span>
              {[0, 1, 2, 3, 4, 5].map((s) => <span key={s}><span className={`sw sq${s}`} />{["none", "", "", "", "", "strongest"][s]}</span>)}
            </div>
          </div>
          {!forecast ? <span className="muted">Loading…</span> : (
            <table className="season-grid" onMouseLeave={() => setHover(null)}>
              <thead>
                <tr>
                  <th className="cat">Item</th>
                  {forecast.months.map((m, i) => <th key={m} style={i === currentMonth ? { color: "var(--ink)" } : undefined}>{m}</th>)}
                </tr>
              </thead>
              <tbody>
                {forecast.rows.map((row) => (
                  <tr key={row.category_id}>
                    <td className="cat"><strong>{row.name}</strong></td>
                    {row.values.map((v, i) => (
                      <td key={i} className={`cell sq${step(v)}${i === currentMonth ? " now" : ""}`}
                        onMouseEnter={() => setHover({ cat: row.name, month: i, value: v, rules: row.rules })}>
                        {v > 0 ? Math.round(v) : ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="small" style={{ margin: "10px 0 0", minHeight: 18, color: "var(--ink-2)" }}>
            {hover ? (
              <><strong>{hover.cat}</strong> in {MONTHS[hover.month]}: {hover.value > 0 ? `${hover.value} / 10` : "no seasonal pull"}
                {hover.value > 0 && <> · rules: {hover.rules.join(", ")}</>}</>
            ) : (
              <span className="muted">Point at a square to see which rules make it. 10 = the strongest month of the year. The outlined column is this month.</span>
            )}
          </p>
        </section>

        <section className="card" style={{ overflowX: "auto" }}>
          <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Rules</h2>
          <p className="muted small" style={{ margin: "0 0 10px" }}>
            Weight 0.5 to 5: how strongly a season points to an item. Switch a rule off instead of deleting it.
          </p>
          <table className="table">
            <thead>
              <tr><th>Rule</th><th>Item</th><th>When</th><th>Where</th><th>Weight</th><th>On</th><th /></tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id} style={r.is_active ? undefined : { opacity: 0.55 }}>
                  <td><strong>{r.name}</strong></td>
                  <td>{r.category}</td>
                  <td>{r.when}</td>
                  <td>{r.province ?? "All Pakistan"}</td>
                  <td>
                    <input className="input" type="number" min={0.5} max={5} step={0.5} defaultValue={r.weight} style={{ width: 80, height: 34 }}
                      aria-label={`Weight for ${r.name}, ${r.category}`}
                      onBlur={(e) => Number(e.target.value) !== r.weight && saveRule(r, { weight: Number(e.target.value) })} />
                  </td>
                  <td>
                    <input type="checkbox" checked={r.is_active} aria-label={`${r.name}, ${r.category} on`}
                      onChange={(e) => saveRule(r, { is_active: e.target.checked })} />
                  </td>
                  <td>{r.active_now && r.is_active && <span className="chip ok">Active now</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <form className="card" onSubmit={addRule} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>Add a rule</h2>
          <div className="form-row">
            <div style={{ flex: "2 1 200px" }}>
              <label htmlFor="r-name">Name</label>
              <input id="r-name" className="input" required minLength={2} maxLength={80} placeholder="e.g. Thar drought"
                value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <div style={{ flex: "1 1 170px" }}>
              <label htmlFor="r-cat">Item</label>
              <select id="r-cat" className="select" required value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
                <option value="">Choose…</option>
                {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div style={{ flex: "1 1 170px" }}>
              <label htmlFor="r-where">Where</label>
              <select id="r-where" className="select" value={form.province_id} onChange={(e) => setForm({ ...form, province_id: e.target.value })}>
                <option value="">All Pakistan</option>
                {provinces.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div style={{ flex: "0 1 100px" }}>
              <label htmlFor="r-weight">Weight</label>
              <input id="r-weight" className="input" type="number" min={0.5} max={5} step={0.5} required
                value={form.weight} onChange={(e) => setForm({ ...form, weight: e.target.value })} />
            </div>
          </div>
          <div className="form-row">
            <div>
              <label htmlFor="r-kind">Dates</label>
              <select id="r-kind" className="select" value={form.kind} onChange={(e) => {
                const kind = e.target.value as Kind;
                setForm({ ...form, kind, hijri_month: kind === "event" ? "10" : kind === "hijri" ? "9" : form.hijri_month });
              }}>
                <option value="months">Months of the year</option>
                <option value="hijri">A whole Islamic month</option>
                <option value="event">Days before an Islamic event</option>
              </select>
            </div>
            {form.kind === "months" && (
              <>
                <div>
                  <label htmlFor="r-from">From</label>
                  <select id="r-from" className="select" value={form.start_month} onChange={(e) => setForm({ ...form, start_month: e.target.value })}>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="r-to">To</label>
                  <select id="r-to" className="select" value={form.end_month} onChange={(e) => setForm({ ...form, end_month: e.target.value })}>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                </div>
              </>
            )}
            {form.kind === "hijri" && (
              <div>
                <label htmlFor="r-hijri">Islamic month</label>
                <select id="r-hijri" className="select" value={form.hijri_month} onChange={(e) => setForm({ ...form, hijri_month: e.target.value })}>
                  {HIJRI.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
              </div>
            )}
            {form.kind === "event" && (
              <>
                <div>
                  <label htmlFor="r-event">Event</label>
                  <select id="r-event" className="select" value={form.hijri_month} onChange={(e) => setForm({ ...form, hijri_month: e.target.value })}>
                    {Object.entries(EVENTS).map(([m, name]) => <option key={m} value={m}>{name}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="r-days">Days before</label>
                  <input id="r-days" className="input" type="number" min={0} max={60} style={{ width: 100 }}
                    value={form.days_before_event} onChange={(e) => setForm({ ...form, days_before_event: e.target.value })} />
                </div>
              </>
            )}
            <button className="btn" disabled={busy} style={{ marginLeft: "auto" }}>{busy ? "Adding…" : "Add rule"}</button>
          </div>
        </form>
      </main>
    </>
  );
}
