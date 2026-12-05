import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import AppealForm from "../components/AppealForm";
import { PageHeader } from "../components/Layout";
import LocationSelect from "../components/LocationSelect";
import { api, type Alert, type AlertStatus, type Appeal, type Category, type DataSource, type NgoSearch } from "../lib/api";
import { ALERT_STATUS, ALERT_TYPES, FIGURES, SEVERITY, ago, date, dateTime } from "../lib/format";

const TABS: { key: AlertStatus | "all"; label: string }[] = [
  { key: "unconfirmed", label: "Needs checking" },
  { key: "confirmed", label: "Confirmed" },
  { key: "handled", label: "Handled" },
  { key: "dismissed", label: "Dismissed" },
  { key: "all", label: "All" },
];

export default function Disasters() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("id");
  const [tab, setTab] = useState<AlertStatus | "all">("unconfirmed");
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cats, setCats] = useState<Category[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Alert[]>(tab === "all" ? "/admin/alerts" : `/admin/alerts?status=${tab}`).then(setAlerts).catch((e) => setError(e.message));
    api<Record<string, number>>("/admin/alerts/counts").then(setCounts).catch(() => undefined);
  }, [tab]);

  useEffect(load, [load]);
  useEffect(() => {
    api<Category[]>("/categories").then(setCats).catch(() => undefined);
  }, []);

  const select = (id: string | null) => {
    setAdding(false);
    setParams(id ? { id } : {});
  };

  const say = (msg: string) => {
    setFlash(msg);
    load();
    window.setTimeout(() => setFlash(null), 5000);
  };

  return (
    <>
      <PageHeader title="Disaster alerts" sub="Found automatically from GDACS and an AI scan of NDMA, PDMA, PMD and Pakistani news. Check each one before acting.">
        <button className="btn ghost" onClick={() => { setParams({}); setAdding(true); }}>+ Add an alert</button>
      </PageHeader>
      <main className="page">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "btn small" : "btn ghost small"} onClick={() => setTab(t.key)}>
              {t.label}{t.key !== "all" && counts[t.key] ? ` (${counts[t.key]})` : ""}
            </button>
          ))}
        </div>

        {flash && <div className="flash ok" role="status">{flash}</div>}
        {error && <div className="flash bad" role="alert">{error}</div>}

        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <section className="card" style={{ padding: 0, overflowX: "auto" }}>
            {alerts === null ? (
              <p style={{ padding: 18 }} className="muted">Loading alerts…</p>
            ) : alerts.length === 0 ? (
              <p style={{ padding: 18 }} className="muted">
                {tab === "unconfirmed" ? "Nothing waiting to be checked. New alerts appear here as the sources find them." : "No alerts here."}
              </p>
            ) : (
              <table className="table">
                <thead>
                  <tr><th>Alert</th><th>Where</th><th>Severity</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {alerts.map((a) => (
                    <tr key={a.id} className="click" onClick={() => select(a.id)} style={selected === a.id ? { background: "var(--green-50)" } : undefined}>
                      <td>
                        <strong>{a.title}</strong>
                        <div className="muted small">
                          {ALERT_TYPES[a.type]} · {date(a.started_at ?? a.created_at)} · {a.from_gdacs ? "GDACS" : a.sources.length ? `${a.sources.length} source${a.sources.length > 1 ? "s" : ""}` : "Added by admin"}
                        </div>
                      </td>
                      <td>{a.places.map((p) => p.name).join(", ") || <span className="muted">Not placed</span>}</td>
                      <td><span className={`chip ${SEVERITY[a.severity].chip}`}>{SEVERITY[a.severity].label}</span></td>
                      <td><span className={`chip ${ALERT_STATUS[a.status].chip}`}>{ALERT_STATUS[a.status].label}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {adding && <AddAlert onClose={() => setAdding(false)} onSaved={(a) => { say(`Added ${a.title}`); setTab("confirmed"); select(a.id); }} />}
          {selected && !adding && <AlertPanel key={selected} id={selected} cats={cats} onClose={() => select(null)} onChanged={say} />}
        </div>

        <Sources onRan={say} />
      </main>
    </>
  );
}

// ---------- one alert ----------

function AlertPanel({ id, cats, onClose, onChanged }: { id: string; cats: Category[]; onClose: () => void; onChanged: (msg: string) => void }) {
  const [a, setA] = useState<Alert | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState<string | null>(null);   // city being searched for NGOs
  const [tab, setTab] = useState<PanelTab>("overview");
  const box = useRef<HTMLElement>(null);
  const loaded = a !== null;
  useEffect(() => {
    if (loaded) box.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded]);

  useEffect(() => {
    api<Alert>(`/admin/alerts/${id}`).then(setA).catch((e) => setError(e.message));
  }, [id]);

  const status = async (s: AlertStatus, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      setA(await api<Alert>(`/admin/alerts/${id}/status`, { method: "POST", body: JSON.stringify({ status: s }) }));
      onChanged(msg);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!a) {
    return (
      <aside className="card alert-panel">
        {error ? <div className="flash bad" role="alert">{error}</div> : <p className="muted">Loading…</p>}
      </aside>
    );
  }

  const open = a.status === "unconfirmed" || a.status === "confirmed";
  const figures = Object.entries(a.figures).filter(([, v]) => v > 0);
  const groups = groupNgos(a.ngos);
  const tabs: { key: PanelTab; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "send", label: "What to send" },
    { key: "amounts", label: "Amounts" },
    { key: "ngos", label: `NGOs (${groups.length})` },
    ...(a.status === "confirmed" ? [{ key: "appeals" as PanelTab, label: "Appeals" }] : []),
  ];

  const findNgos = async (placeId: string, placeName: string) => {
    setFinding(placeName);
    try {
      const r = await api<NgoSearch>("/admin/ngos/search", { method: "POST", body: JSON.stringify({ location_id: placeId }) });
      onChanged(r.status);
      api<Alert>(`/admin/alerts/${id}`).then(setA);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setFinding(null);
    }
  };

  return (
    <aside className="card alert-panel" aria-label="Alert details" ref={box}>
      <div className="alert-panel-head">
        <div style={{ display: "flex", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
          <div style={{ marginRight: "auto", minWidth: 260 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
              <span className={`chip ${SEVERITY[a.severity].chip}`}>{SEVERITY[a.severity].label}</span>
              <span className={`chip ${ALERT_STATUS[a.status].chip}`}>{ALERT_STATUS[a.status].label}</span>
              <span className="chip wait">{ALERT_TYPES[a.type]}</span>
            </div>
            <h2 style={{ margin: 0, fontSize: 18 }}>{a.title}</h2>
            <div className="muted small">
              {a.places.map((p) => p.name).join(", ") || "Place not known"} · started {date(a.started_at ?? a.created_at)} · found {dateTime(a.created_at)}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {a.status !== "confirmed" && a.status !== "handled" && (
            <button className="btn small" disabled={busy} onClick={() => status("confirmed", `Confirmed: ${a.title}. Donors can see it now.`)}>Confirm</button>
          )}
          {a.status === "unconfirmed" && <button className="btn small danger" disabled={busy} onClick={() => status("dismissed", "Dismissed")}>Dismiss</button>}
          {a.status === "confirmed" && <button className="btn small ghost" disabled={busy} onClick={() => status("handled", `Marked handled: ${a.title}`)}>Mark handled</button>}
          {(a.status === "dismissed" || a.status === "handled") && (
            <button className="btn small ghost" disabled={busy} onClick={() => status("unconfirmed", "Reopened")}>Reopen</button>
          )}
            <button className="btn small ghost" onClick={onClose} aria-label="Close details">Close</button>
          </div>
        </div>
        <div className="panel-tabs" role="tablist" aria-label="Alert sections">
          {tabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
      </div>

      {error && <div className="flash bad" role="alert">{error}</div>}

      <div className="panel-body" role="tabpanel">
        {tab === "overview" && (
          <div className="panel-cols">
            <div className="panel-col">
            {a.status === "unconfirmed" && (
              <div className="flash" style={{ background: "var(--warn-bg)", color: "var(--warn)", fontWeight: 600 }}>
                Found automatically. Open the sources, then confirm it or dismiss it. Unconfirmed alerts count for less on the needs map and donors do not see them.
              </div>
            )}
            <div>
              <label style={{ margin: 0 }}>Where</label>
              {a.places.length ? a.places.map((p) => <div key={p.id}>{p.path.join(" › ")}</div>) : <div className="muted">No place found in the text. Add the alert again by hand with the right place.</div>}
            </div>
            {a.summary && <p style={{ margin: 0 }}>{a.summary}</p>}
            {figures.length > 0 && (
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                {figures.map(([k, v]) => (
                  <div key={k}><div className="kpi-label">{FIGURES[k] ?? k}</div><div style={{ fontSize: 20, fontWeight: 800 }}>{v.toLocaleString()}</div></div>
                ))}
              </div>
            )}
            </div>
            <div className="panel-col">
            {a.sources.length > 0 && (
              <div>
                <label style={{ margin: 0 }}>Sources</label>
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  {a.sources.map((s, i) => (
                    <li key={i}>
                      {s.url ? <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : s.title}
                      <span className="muted small">{s.publisher ? ` · ${s.publisher}` : ""}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="grid-kpi" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10 }}>
              <button className="panel-jump" onClick={() => setTab("send")}><b>{a.recommended?.length ?? 0}</b><span>items to send</span></button>
              <button className="panel-jump" onClick={() => setTab("amounts")}><b>{a.needs.length}</b><span>amounts set</span></button>
              <button className="panel-jump" onClick={() => setTab("ngos")}><b>{groups.length}</b><span>NGOs nearby</span></button>
            </div>
            </div>
          </div>
        )}

        {tab === "send" && <Recommended alert={a} editable={open} onSaved={(x) => { setA(x); onChanged("Added to what is needed"); }} />}

        {tab === "amounts" && <NeedsTable alert={a} cats={cats} editable={open} onSaved={(x) => { setA(x); onChanged("Saved what is needed"); }} />}

        {tab === "appeals" && a.status === "confirmed" && <Appeals alert={a} cats={cats} onSent={onChanged} />}

        {tab === "ngos" && (
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <p className="muted small" style={{ margin: 0 }}>
              Drop donations for this disaster at these NGOs' offices: they give them to the affected families. Only NGOs that take what this
              disaster needs are listed. <span style={{ color: "var(--urgent)", fontWeight: 700 }}>Red</span> = working in the affected districts (OCHA 3W).
            </p>
            {groups.length > 0 ? <div className="ngo-grid">{groups.map((g) => <NgoGroup key={g.name} g={g} />)}</div> : (
              <p className="muted small" style={{ margin: 0 }}>We know no NGO in these places yet.</p>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {a.places.slice(0, 3).map((pl) => (
                <button key={pl.id} className="btn ghost small" disabled={finding !== null} onClick={() => findNgos(pl.id, pl.name)}>
                  {finding === pl.name ? `Searching near ${pl.name}… (1–3 min)` : `Find NGOs near ${pl.name} on the web`}
                </button>
              ))}
              <Link className="btn ghost small" to="/ngos">All NGOs</Link>
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}

type PanelTab = "overview" | "send" | "amounts" | "ngos" | "appeals";
type AlertNgo = Alert["ngos"][number];
type NgoGroupT = { name: string; offices: AlertNgo[]; active: boolean; checked: boolean; takes: string[]; works: string | null };

/** One entry per organisation: the same NGO often has offices in several cities (OCHA 3W lists each one). */
function groupNgos(ngos: AlertNgo[]): NgoGroupT[] {
  const by = new Map<string, NgoGroupT>();
  for (const n of ngos) {
    const g = by.get(n.name) ?? { name: n.name, offices: [], active: false, checked: false, takes: [], works: n.works_text ?? null };
    g.offices.push(n);
    g.active ||= !!n.active_here;
    g.checked ||= !!n.checked;
    for (const t of n.takes ?? []) if (!g.takes.includes(t)) g.takes.push(t);
    by.set(n.name, g);
  }
  return [...by.values()].sort((x, y) => Number(y.active) - Number(x.active) || Number(y.checked) - Number(x.checked));
}

function NgoGroup({ g }: { g: NgoGroupT }) {
  const one = g.offices.length === 1 ? g.offices[0] : null;
  const takesAll = g.offices.every((o) => o.takes_everything);
  return (
    <div className="ngo-row" style={{ borderLeftColor: g.active ? "var(--urgent)" : "var(--line-2)" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong>{g.name}</strong>
        {g.checked ? <span className="chip ok" style={{ minHeight: 20, fontSize: 11 }}>✓ Checked</span> : null}
        {one?.phone && <span className="muted small">{one.phone}</span>}
      </div>
      <span className="small">{takesAll ? "Takes: items not confirmed yet (call them)" : `Takes: ${g.takes.join(", ").toLowerCase()}`}</span>
      {one ? (
        <span className="small" style={{ color: one.active_here ? "var(--urgent)" : "var(--ink-2)" }}>
          {one.why ?? one.city} · {one.location_approx ? <span className="muted">office address not known yet</span> : one.address}
          {!one.location_approx && one.lat != null && one.lng != null && (
            <> · <a href={`https://www.google.com/maps/dir/?api=1&destination=${one.lat},${one.lng}`} target="_blank" rel="noreferrer">Directions</a></>
          )}
        </span>
      ) : (
        <details>
          <summary className="small" style={{ cursor: "pointer", color: g.active ? "var(--urgent)" : "var(--ink-2)" }}>
            {g.offices.length} offices: {g.offices.map((o) => o.city).join(", ")}
          </summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }} className="small">
            {g.offices.map((o) => (
              <li key={o.id}>
                <strong>{o.city}</strong>{o.phone ? ` · ${o.phone}` : ""} · {o.location_approx ? <span className="muted">address not known yet</span> : o.address}
                {!o.location_approx && o.lat != null && o.lng != null && (
                  <> · <a href={`https://www.google.com/maps/dir/?api=1&destination=${o.lat},${o.lng}`} target="_blank" rel="noreferrer">Directions</a></>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {g.works && <span className="muted small">{g.works}</span>}
    </div>
  );
}

function Appeals({ alert, cats, onSent }: { alert: Alert; cats: Category[]; onSent: (msg: string) => void }) {
  const [list, setList] = useState<Appeal[]>([]);
  const [writing, setWriting] = useState(false);
  const load = useCallback(() => {
    api<Appeal[]>(`/admin/appeals?alert_id=${alert.id}`).then(setList).catch(() => undefined);
  }, [alert.id]);
  useEffect(load, [load]);

  const end = async (id: string) => {
    await api(`/admin/appeals/${id}/end`, { method: "POST" }).catch(() => undefined);
    load();
  };

  const first = alert.places[0];
  return (
    <section style={{ borderTop: "1px solid var(--line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>Appeals to donors</h3>
        <p className="muted small" style={{ margin: "2px 0 0" }}>Donors in the chosen provinces get a notification in the app with the items needed.</p>
      </div>
      {list.map((ap) => (
        <div key={ap.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ marginRight: "auto" }}>
            <strong>{ap.title}</strong>
            <div className="muted small">{ap.reached} donors in {ap.provinces.join(", ")}{ap.sent_at ? ` · ${dateTime(ap.sent_at)}` : ""}</div>
          </span>
          <span className={`chip ${ap.live ? "ok" : "wait"}`}>{ap.live ? "Live" : "Ended"}</span>
          {ap.live && <button className="btn ghost small" onClick={() => end(ap.id)}>End</button>}
        </div>
      ))}
      {!writing && <button className="btn ghost" onClick={() => setWriting(true)} disabled={!first}>Send an appeal</button>}
      {writing && first && (
        <AppealForm cats={cats}
          defaults={{ title: `Help for ${alert.title}`.slice(0, 160), message: alert.summary ?? `${ALERT_TYPES[alert.type]} in ${first.name}. Families need help now.`,
                      locationId: first.id, locationPath: first.path, categoryIds: alert.needs.map((n) => n.category_id), alertId: alert.id }}
          onCancel={() => setWriting(false)}
          onSent={(ap) => { setWriting(false); load(); onSent(`Appeal sent to ${ap.reached} donors in ${ap.provinces.join(", ")}`); }} />
      )}
    </section>
  );
}

const WHEN = {
  now: { title: "Send now", sub: "first days: saves lives", style: { background: "var(--urgent-bg)", color: "var(--urgent)" } },
  soon: { title: "Send soon", sub: "next few weeks", style: { background: "var(--warn-bg)", color: "var(--warn)" } },
  later: { title: "Later, for recovery", sub: "when families go home", style: { background: "#eef0ec", color: "#46504b" } },
} as const;

function Recommended({ alert, editable, onSaved }: { alert: Alert; editable: boolean; onSaved: (a: Alert) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recs = alert.recommended ?? [];
  if (recs.length === 0) return null;
  const type = alert.type === "other" ? "disaster" : ALERT_TYPES[alert.type]?.toLowerCase() ?? "disaster";

  const add = async (ids: number[]) => {
    setBusy(true);
    setError(null);
    try {
      const current = alert.needs.map((n) => ({ category_id: n.category_id, quantity_needed: n.quantity_needed }));
      const extra = recs.filter((r) => ids.includes(r.category_id) && !r.listed).map((r) => ({ category_id: r.category_id, quantity_needed: r.quantity }));
      onSaved(await api<Alert>(`/admin/alerts/${alert.id}/needs`, { method: "PUT", body: JSON.stringify([...current, ...extra]) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const missing = recs.filter((r) => !r.listed && r.when !== "later").map((r) => r.category_id);
  return (
    <section style={{ borderTop: "1px solid var(--line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ marginRight: "auto" }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Recommended donations for this {type}</h3>
          <p className="muted small" style={{ margin: "2px 0 0" }}>
            From our 12 categories, in the order people need them.
            {alert.families ? ` Amounts are for about ${alert.families.toLocaleString()} affected families.` : " Add the number of affected families to get amounts."}
          </p>
        </div>
        {editable && missing.length > 0 && (
          <button className="btn small" disabled={busy} onClick={() => add(missing)}>Add the {missing.length} missing to "What is needed"</button>
        )}
      </div>
      {(alert.recommend_notes ?? []).map((n) => <div key={n} className="flash" style={{ background: "var(--info-bg)", color: "var(--info)" }}>{n}</div>)}
      {(["now", "soon", "later"] as const).map((when) => {
        const group = recs.filter((r) => r.when === when);
        if (group.length === 0) return null;
        return (
          <div key={when} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
              <span className="chip" style={WHEN[when].style}>{WHEN[when].title}</span>
              <span className="muted small">{WHEN[when].sub}</span>
            </div>
            <div className="rec-grid">
            {group.map((r) => (
              <div key={r.category_id} style={{ display: "flex", gap: 10, alignItems: "flex-start", border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px", background: "#fff" }}>
                <div style={{ flex: 1 }}>
                  <strong>{r.name}</strong>
                  {r.quantity ? <span className="muted small"> · about {r.quantity.toLocaleString()} ({r.per_family} per family)</span> : null}
                  <div className="small" style={{ color: "var(--ink-2)" }}>{r.why}</div>
                </div>
                {r.listed ? <span className="chip ok">Listed</span>
                  : editable ? <button className="btn ghost small" disabled={busy} onClick={() => add([r.category_id])}>Add</button> : null}
              </div>
            ))}
            </div>
          </div>
        );
      })}
      {error && <div className="flash bad" role="alert">{error}</div>}
    </section>
  );
}

function NeedsTable({ alert, cats, editable, onSaved }: { alert: Alert; cats: Category[]; editable: boolean; onSaved: (a: Alert) => void }) {
  const [rows, setRows] = useState(alert.needs.map((n) => ({ category_id: n.category_id, qty: n.quantity_needed?.toString() ?? "", pledged: n.quantity_pledged })));
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (id: number) => cats.find((c) => c.id === id)?.name ?? `#${id}`;

  useEffect(() => {
    setRows(alert.needs.map((n) => ({ category_id: n.category_id, qty: n.quantity_needed?.toString() ?? "", pledged: n.quantity_pledged })));
  }, [alert]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = rows.map((r) => ({ category_id: r.category_id, quantity_needed: r.qty.trim() ? Number(r.qty) : null }));
      onSaved(await api<Alert>(`/admin/alerts/${alert.id}/needs`, { method: "PUT", body: JSON.stringify(body) }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const unused = cats.filter((c) => !rows.some((r) => r.category_id === c.id));

  return (
    <section style={{ borderTop: "1px solid var(--line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 15 }}>What is needed</h3>
        <p className="muted small" style={{ margin: "2px 0 0" }}>Suggested from the type of disaster and the families affected. Change it when the field team reports back. Empty = amount not known yet.</p>
      </div>
      {rows.length === 0 && <p className="muted small" style={{ margin: 0 }}>Nothing listed yet.</p>}
      <div className="amounts">
      {rows.map((r, i) => (
        <div key={r.category_id} className="amount-row">
          <span style={{ flex: 1 }}>{name(r.category_id)}</span>
          {r.pledged > 0 && <span className="muted small">{r.pledged} pledged</span>}
          <input className="input" style={{ width: 110, height: 36 }} inputMode="numeric" aria-label={`${name(r.category_id)} needed`} disabled={!editable}
            value={r.qty} placeholder="Not known" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: e.target.value.replace(/\D/g, "") } : x)))} />
          {editable && <button className="btn ghost small" aria-label={`Remove ${name(r.category_id)}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>}
        </div>
      ))}
      {editable && (
        <div style={{ display: "flex", gap: 8, paddingTop: 10 }}>
          <select className="select" style={{ flex: 1 }} value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Add a category">
            <option value="">Add a category…</option>
            {unused.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button className="btn ghost" disabled={!add} onClick={() => { setRows([...rows, { category_id: Number(add), qty: "", pledged: 0 }]); setAdd(""); }}>Add</button>
          <button className="btn" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      )}
      </div>
      {error && <div className="flash bad" role="alert">{error}</div>}
    </section>
  );
}

// ---------- add by hand ----------

function AddAlert({ onClose, onSaved }: { onClose: () => void; onSaved: (a: Alert) => void }) {
  const [type, setType] = useState("flood");
  const [severity, setSeverity] = useState("moderate");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [locationId, setLocationId] = useState<string | null>(null);
  const [families, setFamilies] = useState("");
  const [people, setPeople] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!locationId) return setError("Choose where it happened");
    setBusy(true);
    setError(null);
    try {
      const figures: Record<string, number> = {};
      if (families) figures.families_affected = Number(families);
      if (people) figures.people_affected = Number(people);
      onSaved(await api<Alert>("/admin/alerts", {
        method: "POST",
        body: JSON.stringify({ type, severity, title: title.trim(), summary: summary.trim() || null, location_ids: [locationId], figures }),
      }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="card" style={{ flex: "1 1 380px" }} aria-label="Add an alert">
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <h2 style={{ margin: 0, fontSize: 18, marginRight: "auto" }}>Add an alert</h2>
          <button type="button" onClick={onClose} aria-label="Close" style={{ border: 0, background: "none", fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>For something you heard about directly (field team, PDMA call). It is confirmed straight away.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <div style={{ flex: 1 }}>
            <label htmlFor="atype">Type</label>
            <select id="atype" className="select" style={{ width: "100%" }} value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(ALERT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div style={{ flex: 1 }}>
            <label htmlFor="asev">Severity</label>
            <select id="asev" className="select" style={{ width: "100%" }} value={severity} onChange={(e) => setSeverity(e.target.value)}>
              {Object.entries(SEVERITY).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor="atitle">Title</label>
          <input id="atitle" className="input" value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} placeholder="Flash floods in Swat" />
        </div>
        <div>
          <label>Where</label>
          <LocationSelect allLabel="Choose" onChange={(id) => setLocationId(id)} />
        </div>
        <div>
          <label htmlFor="asum">What happened (optional)</label>
          <textarea id="asum" className="input" style={{ height: 80, paddingTop: 10 }} value={summary} onChange={(e) => setSummary(e.target.value)} />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <div style={{ flex: 1 }}>
            <label htmlFor="afam">Families affected</label>
            <input id="afam" className="input" inputMode="numeric" value={families} onChange={(e) => setFamilies(e.target.value.replace(/\D/g, ""))} />
          </div>
          <div style={{ flex: 1 }}>
            <label htmlFor="apeople">People affected</label>
            <input id="apeople" className="input" inputMode="numeric" value={people} onChange={(e) => setPeople(e.target.value.replace(/\D/g, ""))} />
          </div>
        </div>
        {error && <div className="flash bad" role="alert">{error}</div>}
        <button className="btn" type="submit" disabled={busy}>{busy ? "Adding…" : "Add alert"}</button>
      </form>
    </aside>
  );
}

// ---------- data sources ----------

function Sources({ onRan }: { onRan: (msg: string) => void }) {
  const [rows, setRows] = useState<DataSource[]>([]);
  const [running, setRunning] = useState<string | null>(null);

  const load = () => api<DataSource[]>("/admin/sources").then(setRows).catch(() => undefined);
  useEffect(() => {
    load();
  }, []);

  const run = async (s: DataSource) => {
    setRunning(s.kind);
    try {
      const r = await api<{ ok: boolean; status: string }>(`/admin/sources/${s.kind}/run`, { method: "POST" });
      onRan(`${s.name}: ${r.status}`);
    } catch (e) {
      onRan(`${s.name}: ${(e as Error).message}`);
    } finally {
      setRunning(null);
      load();
    }
  };

  const shown = rows.filter((r) => r.can_run || r.kind === "reliefweb");

  return (
    <section className="card" style={{ padding: 0, overflowX: "auto" }}>
      <div style={{ padding: "16px 18px 0" }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Data sources</h2>
        <p className="muted small" style={{ margin: "2px 0 0" }}>Checked automatically while the backend runs. "Scan news" asks the AI to search official and news sites (about 1 minute, a few cents each time).</p>
      </div>
      <table className="table">
        <thead><tr><th>Source</th><th>Last run</th><th>Result</th><th /></tr></thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.kind}>
              <td><strong>{s.name}</strong><div className="muted small">{s.kind === "web_search" || s.kind === "ai_needs" ? "When you run it" : s.can_run ? "Automatic" : "Add RELIEFWEB_APPNAME to backend/.env once ReliefWeb approves it"}</div></td>
              <td>{ago(s.last_run_at)}</td>
              <td style={{ maxWidth: 380 }}>
                {s.last_status ? <span style={{ color: s.last_status.startsWith("Error") ? "var(--urgent)" : undefined }}>{s.last_status}</span> : <span className="muted">–</span>}
              </td>
              <td style={{ textAlign: "right" }}>
                {s.can_run && (
                  <button className="btn ghost small" disabled={running !== null} onClick={() => run(s)}>
                    {running === s.kind ? "Running…" : s.kind === "web_search" ? "Scan news now" : s.kind === "ai_needs" ? "Scan needs now" : "Run now"}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
