"use client";
import { money0, monthLabel } from "@/lib/types";

/** Grouped bars: income vs expense per month. */
export function MonthBars({ data }: { data: { month: string; income: number; expense: number }[] }) {
  if (!data.length) return <p className="muted">No data for this period yet.</p>;
  const max = Math.max(1, ...data.flatMap((d) => [d.income, d.expense]));
  const W = 1100,
    H = 230,
    pad = 28,
    slot = (W - pad) / data.length,
    bw = Math.min(26, slot / 3);
  return (
    <svg viewBox={`0 0 ${W} ${H + 34}`} className="chart" role="img" aria-label="Monthly income and expenses">
      {[0.25, 0.5, 0.75, 1].map((g) => (
        <line key={g} x1={pad} x2={W} y1={H - g * (H - 10)} y2={H - g * (H - 10)} className="grid" />
      ))}
      {data.map((d, i) => {
        const x = pad + i * slot + slot / 2;
        const hi = (d.income / max) * (H - 10),
          he = (d.expense / max) * (H - 10);
        return (
          <g key={d.month}>
            <rect x={x - bw - 1} y={H - hi} width={bw} height={hi} rx={3} className="bar-in">
              <title>{`${monthLabel(d.month)} income ${money0(d.income)}`}</title>
            </rect>
            <rect x={x + 1} y={H - he} width={bw} height={he} rx={3} className="bar-out">
              <title>{`${monthLabel(d.month)} expenses ${money0(d.expense)}`}</title>
            </rect>
            <text x={x} y={H + 16} textAnchor="middle" className="axis">
              {monthLabel(d.month).replace(" 20", " ’")}
            </text>
          </g>
        );
      })}
      <text x={pad} y={12} className="axis">
        max {money0(max)}
      </text>
    </svg>
  );
}

/** Horizontal bars for a ranked list. */
export function RankBars({ rows, tone = "out" }: { rows: { label: string; value: number; note?: string }[]; tone?: "in" | "out" }) {
  if (!rows.length) return <p className="muted">Nothing to show.</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="rank">
      {rows.map((r) => (
        <div className="rank-row" key={r.label}>
          <div className="rank-label" title={r.label}>
            {r.label}
          </div>
          <div className="rank-track">
            <div className={"rank-fill " + tone} style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
          </div>
          <div className="rank-value">
            {money0(r.value)}
            {r.note ? <small> {r.note}</small> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
