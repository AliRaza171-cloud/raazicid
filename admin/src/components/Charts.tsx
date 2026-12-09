import { useState } from "react";

/** Categorical colours in fixed order (checked for colour-blind separation). Text never uses them. */
export const SERIES = ["#257de0", "#f47230"];
const GRID = "#e7e7e7";
const AXIS = "#c2c2c2";
const INK2 = "#3a4440";
const MUTED = "#56605b";

const niceMax = (v: number) => {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / p) * p;
};

interface LineProps {
  labels: string[];                       // x axis, one per point
  series: { name: string; values: number[] }[];
  height?: number;
  title: string;                          // for screen readers
}

/** Line chart: 2px lines, hairline grid, legend, values at the line ends, hover shows every series for that point. */
export function LineChart({ labels, series, height = 220, title }: LineProps) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = height, L = 36, R = 44, T = 12, B = 28;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, labels.length - 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const last = labels.length - 1;

  return (
    <div style={{ position: "relative" }}>
      <div className="chart-legend" style={{ marginBottom: 8 }}>
        {series.map((s, i) => <span key={s.name}><i style={{ background: SERIES[i] }} />{s.name}</span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={title} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={t === 0 ? AXIS : GRID} strokeWidth={1} />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill={MUTED}>{Math.round(t)}</text>
          </g>
        ))}
        {labels.map((l, i) => (i % 2 === 0 || i === last) && (
          <text key={l} x={x(i)} y={H - 8} textAnchor="middle" fontSize={11} fill={MUTED}>{l}</text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke={AXIS} strokeWidth={1} />}
        {series.map((s, si) => (
          <g key={s.name}>
            <polyline fill="none" stroke={SERIES[si]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
              points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            <circle cx={x(last)} cy={y(s.values[last] ?? 0)} r={4} fill={SERIES[si]} stroke="#fff" strokeWidth={2} />
            <text x={x(last) + 8} y={y(s.values[last] ?? 0) + 4 + (si === 1 && Math.abs(y(series[0].values[last]) - y(s.values[last])) < 12 ? 12 : 0)}
              fontSize={12} fontWeight={700} fill={INK2}>{s.values[last]}</text>
            {hover !== null && <circle cx={x(hover)} cy={y(s.values[hover] ?? 0)} r={4} fill={SERIES[si]} stroke="#fff" strokeWidth={2} />}
          </g>
        ))}
        {labels.map((l, i) => (
          <rect key={`hit-${l}`} x={x(i) - (W - L - R) / Math.max(1, labels.length - 1) / 2} y={T} height={H - T - B}
            width={(W - L - R) / Math.max(1, labels.length - 1)} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%`, top: 24, transform: hover > labels.length / 2 ? "translateX(-105%)" : "translateX(8px)" }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>{labels[hover]}</div>
          {series.map((s, i) => (
            <div key={s.name}><i style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: SERIES[i], marginRight: 6 }} />
              {s.name}: <strong>{s.values[hover]}</strong></div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Horizontal bars, one series: 4px rounded ends, value at the tip, more detail on hover. */
export function BarList({ rows, title }: { rows: { label: string; value: number; detail?: string }[]; title: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div role="img" aria-label={title} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {rows.map((r, i) => (
        <div key={r.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
          style={{ display: "grid", gridTemplateColumns: "130px 1fr", gap: 10, alignItems: "center", fontSize: 13, padding: "2px 0" }}>
          <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: INK2 }} title={r.label}>{r.label}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ height: 16, width: `${Math.max(2, (r.value / max) * 85)}%`, background: SERIES[0], borderRadius: "0 4px 4px 0",
              opacity: hover === null || hover === i ? 1 : 0.55 }} />
            <strong style={{ color: INK2 }}>{r.value}</strong>
            {hover === i && r.detail && <span className="muted small">{r.detail}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}
