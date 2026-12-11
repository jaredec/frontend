import type { TimelinePoint } from "@/lib/odds-live";

const HALF = /^(Top|Bot) (\d+), (\d) outs?$/;

/**
 * Where each point falls across the game, 0 to 1: every half-inning gets equal
 * width and plays sit by outs within it, so a long rally doesn't stretch its
 * inning. Falls back to even spacing for labels it doesn't recognize.
 */
export function timelineX(points: TimelinePoint[]): number[] {
  const even = points.map((_, i) => i / Math.max(1, points.length - 1));
  const slots: ({ half: number; outs: number } | "final" | "now")[] = [];
  for (const p of points) {
    const m = HALF.exec(p.label);
    if (m) slots.push({ half: (Number(m[2]) - 1) * 2 + (m[1] === "Bot" ? 1 : 0), outs: Number(m[3]) });
    else if (p.label === "Final") slots.push("final");
    else if (p.label === "Now") slots.push("now");
    else return even;
  }

  // Plays at the same out count share that third of the half evenly; the
  // half's first point is its start.
  const groups = new Map<string, number[]>();
  const started = new Set<number>();
  const t: number[] = new Array(points.length);
  slots.forEach((s, i) => {
    if (typeof s === "string") return;
    if (!started.has(s.half)) {
      started.add(s.half);
      t[i] = s.half;
      return;
    }
    const key = `${s.half}:${s.outs}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  for (const [key, idx] of groups) {
    const [half, outs] = key.split(":").map(Number);
    idx.forEach((i, k) => (t[i] = half + (outs + (k + 1) / (idx.length + 1)) / 3));
  }

  let last = 0;
  let lastHalf = 0;
  slots.forEach((s, i) => {
    if (s === "final") t[i] = lastHalf + 1;
    else if (s === "now") t[i] = last + 1 / 6;
    else lastHalf = s.half;
    last = t[i];
  });
  const end = Math.max(...t);
  return end > 0 ? t.map((v) => v / end) : even;
}
