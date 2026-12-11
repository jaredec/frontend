"use client";

import { useMemo, useState, type PointerEvent } from "react";
import type { TimelinePoint } from "@/lib/odds-live";
import { formatPct } from "@/lib/scorigami-probability";
import { timelineX } from "@/lib/timeline-x";

const INK = "var(--ink)";
const ACCENT = "var(--team-dark)";
const BLUE = "var(--team-link)";
const GREEN = "#2d7a4f";
const MUTED = "var(--ink-2)";
const LINE = "var(--line)";

// Smallest y-scale, so a game that never got close stays flat instead of
// magnifying noise.
export const CHART_FLOOR = 0.001;

/** Second, first and third base, filled when a runner is on. */
function BaseDiamond({ bases }: { bases: number }) {
  const r = 3;
  const base = (cx: number, cy: number, on: boolean) => (
    <polygon
      points={`${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`}
      style={{ fill: on ? INK : "none", stroke: on ? INK : MUTED }}
      strokeWidth={1}
    />
  );
  return (
    <svg viewBox="0 0 20 13" aria-hidden className="h-[13px] w-5 flex-none">
      {base(10, 3.5, (bases & 2) > 0)}
      {base(16, 9.5, (bases & 1) > 0)}
      {base(4, 9.5, (bases & 4) > 0)}
    </svg>
  );
}

export function Sparkline({ points, scaleMax, awayCode, homeCode, scorigami }: {
  points: TimelinePoint[]; scaleMax: number; awayCode: string; homeCode: string; scorigami?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const xs = useMemo(() => timelineX(points), [points]);
  if (points.length < 2) return null;
  const W = 300;
  const H = 40;
  const x = (i: number) => xs[i] * W;
  const y = (p: number) => H - 3 - Math.min(p / scaleMax, 1) * (H - 6);
  const peak = points.reduce((best, p, i) => (p.p > points[best].p ? i : best), 0);
  const active = hover ?? peak;
  const pt = points[active];
  const score = `${awayCode} ${pt.away}, ${homeCode} ${pt.home}`;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    setHover(xs.reduce((best, v, i) => (Math.abs(v - f) < Math.abs(xs[best] - f) ? i : best), 0));
  };

  return (
    <div className="@container mt-2.5">
      <div className="text-[11.5px] font-medium leading-4 mb-0.5" style={{ color: MUTED }}>
        {hover === null ? "Peak scorigami odds:" : "Scorigami odds:"}
      </div>
      {/* At rest this shows the peak; narrow charts put the score on its own line. */}
      <div className="text-[12px] h-8 @min-[14rem]:h-4 tabular-nums" style={{ color: MUTED }}>
        <div className="flex justify-between gap-2">
          <span className="flex items-center gap-1.5 min-w-0">
            <span className="truncate">
              {hover === null && scorigami ? <span style={{ color: GREEN, fontWeight: 600 }}>Scorigami!</span> : pt.label}
              <span className="hidden @min-[14rem]:inline"> · {score}</span>
            </span>
            {pt.bases !== undefined && <BaseDiamond bases={pt.bases} />}
          </span>
          <span className="flex-none" style={{ color: INK, fontWeight: 600 }}>{formatPct(pt.p)}</span>
        </div>
        <div className="truncate @min-[14rem]:hidden">{score}</div>
      </div>
      <div
        className="relative mt-1 cursor-crosshair touch-none"
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-10 block overflow-visible">
          <line x1={0} x2={W} y1={H - 3} y2={H - 3} style={{ stroke: LINE }} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {hover !== null && (
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} style={{ stroke: MUTED }} strokeWidth={1} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
          )}
          <polyline
            points={points.map((p, i) => `${x(i)},${y(p.p)}`).join(" ")}
            fill="none" style={{ stroke: BLUE }} strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke"
          />
        </svg>
        {hover !== null && (
          <span
            className="absolute size-1.5 -ml-[3px] -mt-[3px] rounded-full pointer-events-none"
            style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(pt.p) / H) * 100}%`, backgroundColor: ACCENT }}
          />
        )}
      </div>
    </div>
  );
}
