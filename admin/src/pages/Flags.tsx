import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/Layout";
import { api, type FlagList, type FlagState, type FraudFlagItem } from "../lib/api";

type Tab = FlagState | "all";
type Action = "dismiss" | "warn" | "suspend";

const TABS: { key: Tab; label: string }[] = [
  { key: "open", label: "To review" },
  { key: "action_taken", label: "Action taken" },
  { key: "dismissed", label: "Dismissed" },
  { key: "all", label: "All" },
];

const SEVERITY: Record<FraudFlagItem["severity"], { cls: string; label: string }> = {
  high: { cls: "bad", label: "High" },
  medium: { cls: "warn", label: "Medium" },
  low: { cls: "wait", label: "Low" },
};

/** Evidence keys in plain words, with units. Ids are shown as links or left out. */
const EVIDENCE: Record<string, (v: unknown) => string | null> = {
  distance_km: (v) => `${v} km away`,
  speed_kmh: (v) => `${v} km/h`,
  minutes: (v) => `${v} min`,
  score: (v) => `${v} / 5 stars`,
  comment: (v) => (v ? `"${v}"` : null),
  donations: (v) => `${v} donations`,
  photo_url: () => "Photo link used twice",
};
const EVIDENCE_LABEL: Record<string, string> = {
  distance_km: "Distance", speed_kmh: "Speed", minutes: "Pickup to delivery", score: "Rating", comment: "Comment",
  donations: "Donations", photo_url: "Photo",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-PK", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function FlagCard({ f, onDone }: { f: FraudFlagItem; onDone: (msg: string) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sev = SEVERITY[f.severity];
  const evidence = Object.entries(f.evidence).filter(([k]) => k in EVIDENCE).map(([k, v]) => [k, EVIDENCE[k](v)] as const)
    .filter(([, v]) => v);
  const label = (k: string) => (f.rule_code === "burst" && k === "minutes" ? "Time window" : f.rule_code === "burst" && k === "donations" ? "Donations" : EVIDENCE_LABEL[k]);
  const isRider = f.person?.role === "rider";

  const decide = async (action: Action) => {
    if (action === "suspend" && !confirm) {
      setConfirm(true);
      return;
    }
    setBusy(action);
    setError(null);
    try {
      await api(`/admin/flags/${f.id}/decision`, { method: "POST", body: JSON.stringify({ action, note: note.trim() || null }) });
      onDone(action === "dismiss" ? "Flag dismissed" : action === "warn" ? `${f.person?.name} was warned` : `${f.person?.name} was suspended`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const reactivate = async () => {
    setBusy("suspend");
    try {
      await api(`/admin/flags/people/${f.person!.id}/reactivate`, { method: "POST" });
      onDone(`${f.person?.name}'s account is on again`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  return (
    <article className="card flag-card">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <span className={`chip ${sev.cls}`}>{sev.label}</span>
        <strong style={{ fontSize: 15 }}>{f.rule}</strong>
        <span className="muted small" style={{ marginLeft: "auto" }}>{when(f.created_at)}</span>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 24px", fontSize: 14 }}>
        {f.person && (
          <span>
            <span className="muted">{f.person.role === "rider" ? "Rider" : "Donor"}: </span>
            <strong>{f.person.name}</strong> · {f.person.phone}
            {f.person.suspended && <span className="chip bad" style={{ marginLeft: 8 }}>Suspended</span>}
          </span>
        )}
        {f.donation && (
          <span>
            <span className="muted">Donation: </span>
            <Link to={`/donations/${f.donation.id}`}>{f.donation.ref} · {f.donation.title}</Link>
          </span>
        )}
        {f.earlier_flags > 0 && <span className="chip warn">{f.earlier_flags} other flag{f.earlier_flags > 1 ? "s" : ""} for this person</span>}
      </div>

      {evidence.length > 0 && (
        <dl className="evidence">
          {evidence.map(([k, v]) => (
            <div key={k}><dt>{label(k)}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      )}

      {error && <div className="flash bad">{error}</div>}

      {f.status === "open" ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <input className="input" style={{ flex: "1 1 240px", height: 34 }} maxLength={500} placeholder="Note (optional, sent with a warning)"
            value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
          <button className="btn small ghost" disabled={!!busy} onClick={() => decide("dismiss")}>Dismiss</button>
          <button className="btn small" disabled={!!busy || !f.person} onClick={() => decide("warn")}>Warn</button>
          <button className="btn small danger" disabled={!!busy || !f.person} onClick={() => decide("suspend")}>
            {confirm ? (isRider ? "Yes, stop their jobs" : "Yes, turn the account off") : "Suspend"}
          </button>
        </div>
      ) : (
        <div className="small muted" style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
          <span>{f.note} · by {f.reviewed_by ?? "an admin"}{f.reviewed_at ? `, ${when(f.reviewed_at)}` : ""}</span>
          {f.person?.suspended && !isRider && (
            <button className="btn small ghost" disabled={!!busy} onClick={reactivate}>Turn account back on</button>
          )}
          {f.person?.suspended && isRider && <Link to="/riders">Approve again on the Riders page</Link>}
        </div>
      )}
    </article>
  );
}

export default function Flags() {
  const [tab, setTab] = useState<Tab>("open");
  const [data, setData] = useState<FlagList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api<FlagList>(`/admin/flags?status=${tab}&limit=100`).then(setData).catch((e) => setError(e.message));
  }, [tab]);
  useEffect(load, [load]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 3000);
    return () => clearTimeout(t);
  }, [flash]);

  const count = (k: Tab) => (data && k !== "all" ? data.counts[k] : null);

  return (
    <>
      <PageHeader title="Fraud flags" sub="Warnings raised by simple rules. A flag is never proof: you decide." />
      <main className="page">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={`btn small ${tab === t.key ? "" : "ghost"}`}
              onClick={() => setTab(t.key)}>
              {t.label}{count(t.key) != null ? ` (${count(t.key)})` : ""}
            </button>
          ))}
        </div>
        {flash && <div className="flash ok">{flash}</div>}
        {error && <div className="flash bad">{error}</div>}
        {!data ? <span className="muted">Loading…</span> : data.items.length === 0 ? (
          <div className="card muted">{tab === "open" ? "Nothing to review. New flags appear here as riders and donors use the app." : "No flags here."}</div>
        ) : (
          data.items.map((f) => <FlagCard key={f.id} f={f} onDone={(m) => { setFlash(m); load(); }} />)
        )}
        <details className="card">
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>What raises a flag</summary>
          <ul style={{ margin: "10px 0 0", paddingLeft: 20, lineHeight: 1.8 }}>
            {data && Object.entries(data.rules).map(([code, label]) => <li key={code}>{label}</li>)}
          </ul>
          <p className="small muted" style={{ marginBottom: 0 }}>
            Warn sends the person a message and keeps the account on. Suspend stops a rider's jobs (approve them again on the Riders
            page) or turns a donor's account off and logs them out.
          </p>
        </details>
      </main>
    </>
  );
}
