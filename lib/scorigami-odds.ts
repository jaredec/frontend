// Trained in-game scorigami odds (scripts/train-odds-model.py).
//
// The model is a lookup table of how many runs a team scores in one
// half-inning, by inning, home/away, and score margin, learned from
// Retrosheet line scores. simulateFinal() plays out the rest of the game
// half-inning by half-inning (walk-offs, the skipped bottom of the 9th,
// ghost-runner extras) to get a probability for every possible final score.
import model from "./odds-model.json";

type OddsModel = {
  maxRuns: number;
  diffRange: number;
  inningCats: number;
  walkoffMargins: number[];
  table: number[][][][];
  trainedOn: string;
  backtest: {
    testSeasons: number[];
    testGames: number;
    likelihoodRatio: number;
    rareActualPct: number;
    rareNewPct: number;
    rareOldPct: number;
  };
  seasons: Record<string, { actual: number; expected: number }>;
};

export const ODDS_MODEL = model as OddsModel;

const MAX_SCORE = 70;
const MAX_INNING = 30;

// Expected runs from now to the end of the half-inning by base-out state
// (FanGraphs RE24, 2010-15). Index: bases bitmask (1B=1, 2B=2, 3B=4), outs.
const RE24: number[][] = [
  [0.481, 0.254, 0.098],
  [0.859, 0.509, 0.224],
  [1.1, 0.664, 0.319],
  [1.437, 0.884, 0.429],
  [1.357, 0.95, 0.353],
  [1.784, 1.13, 0.478],
  [1.964, 1.376, 0.58],
  [2.292, 1.541, 0.752],
];

export type Half = "top" | "bottom";

export interface GameState {
  away: number;
  home: number;
  inning: number;
  half: Half;
  // Only for a half-inning already under way. Omit for its start.
  outs?: number;
  bases?: { first?: boolean; second?: boolean; third?: boolean };
}

function runDist(inning: number, home: boolean, margin: number): number[] {
  const m = ODDS_MODEL;
  const c = Math.max(1, Math.min(Math.trunc(inning), m.inningCats));
  const d = Math.max(-m.diffRange, Math.min(m.diffRange, margin));
  return m.table[c - 1][home ? 1 : 0][d + m.diffRange];
}

// Remaining-runs distribution for a half-inning in progress: keep the shape
// of a fresh half-inning's scoring innings but rescale how often any more
// runs score, so the mean matches the RE24 expectation for the base-out state.
function partialDist(fresh: number[], outs: number, bases: number): number[] {
  if (outs >= 3) return [1];
  const o = Math.max(0, Math.min(2, Math.trunc(outs)));
  const factor = RE24[bases & 7][o] / RE24[0][0];
  const pZero = fresh[0];
  const scale = Math.min(factor, 1 / (1 - pZero));
  return fresh.map((p, k) => (k === 0 ? 1 - scale * (1 - pZero) : p * scale));
}

const cell = (a: number, h: number) => Math.min(a, MAX_SCORE - 1) * MAX_SCORE + Math.min(h, MAX_SCORE - 1);

/** Probability of every final score: index away * 70 + home (see finalScores). */
export function simulateFinal(start: GameState): Float64Array {
  const final = new Float64Array(MAX_SCORE * MAX_SCORE);
  const walkoff = ODDS_MODEL.walkoffMargins;
  const basesMask = start.bases
    ? (start.bases.first ? 1 : 0) | (start.bases.second ? 2 : 0) | (start.bases.third ? 4 : 0)
    : 0;
  const inProgress = start.outs !== undefined;

  // Home leading in the bottom of the 9th or later: it never bats (or just walked off).
  if (start.half === "bottom" && start.inning >= 9 && start.home > start.away) {
    final[cell(start.away, start.home)] = 1;
    return final;
  }

  let state = new Float64Array(MAX_SCORE * MAX_SCORE);
  state[cell(start.away, start.home)] = 1;
  let inning = Math.max(1, Math.trunc(start.inning));
  let half: Half = start.half;
  let first = true;
  let live = true;
  // Scores only go up, so live cells sit in a box that grows from the start score.
  const loA = Math.min(start.away, MAX_SCORE - 1);
  const loH = Math.min(start.home, MAX_SCORE - 1);
  let hiA = loA;
  let hiH = loH;

  while (inning <= MAX_INNING && live) {
    const next = new Float64Array(MAX_SCORE * MAX_SCORE);
    const homeBats = half === "bottom";
    const boxA = hiA;
    const boxH = hiH;
    for (let a = loA; a <= boxA; a++) for (let h = loH; h <= boxH; h++) {
      const p = state[a * MAX_SCORE + h];
      if (p < 1e-13) continue;
      let dist = runDist(inning, homeBats, homeBats ? h - a : a - h);
      if (first && inProgress) dist = partialDist(dist, start.outs!, basesMask);
      for (let r = 0; r < dist.length; r++) {
        const q = dist[r];
        if (q < 1e-12) continue;
        if (!homeBats) {
          next[cell(a + r, h)] += p * q;
          if (a + r > hiA) hiA = Math.min(a + r, MAX_SCORE - 1);
        } else if (inning >= 9 && h + r > a) {
          const cap = Math.min(h + r - a, walkoff.length);
          let tot = 0;
          for (let m = 0; m < cap; m++) tot += walkoff[m];
          for (let m = 0; m < cap; m++) final[cell(a, a + m + 1)] += (p * q * walkoff[m]) / tot;
        } else {
          next[cell(a, h + r)] += p * q;
          if (h + r > hiH) hiH = Math.min(h + r, MAX_SCORE - 1);
        }
      }
    }
    first = false;

    live = false;
    for (let a = loA; a <= hiA; a++) for (let h = loH; h <= hiH; h++) {
      const i = a * MAX_SCORE + h;
      const p = next[i];
      if (p === 0) continue;
      if (inning >= 9 && ((half === "top" && h > a) || (half === "bottom" && a !== h))) {
        final[i] += p;
        next[i] = 0;
      } else {
        live = true;
      }
    }
    state = next;
    if (half === "top") half = "bottom";
    else {
      half = "top";
      inning++;
    }
  }

  let total = 0;
  for (let i = 0; i < final.length; i++) total += final[i];
  if (total > 0) for (let i = 0; i < final.length; i++) final[i] /= total;
  return final;
}

/** Nonzero entries of a simulateFinal result. */
export function finalScores(final: Float64Array): { away: number; home: number; p: number }[] {
  const out: { away: number; home: number; p: number }[] = [];
  for (let i = 0; i < final.length; i++) {
    if (final[i] > 0) out.push({ away: Math.floor(i / MAX_SCORE), home: i % MAX_SCORE, p: final[i] });
  }
  return out;
}

export function pairKey(a: number, b: number): string {
  return `${Math.max(a, b)}-${Math.min(a, b)}`;
}

export interface ScoreChance {
  win: number;
  lose: number;
  probability: number;
}

export interface ScorigamiOdds {
  scorigami: number;
  mostLikely: ScoreChance | null;
  top: ScoreChance[];
}

const seenGrids = new WeakMap<Set<string>, { seen: Uint8Array; sig: string }>();
// Game states repeat across games and days, and the set of past scores rarely
// changes, so results are reused by (set contents, state).
const chanceCache = new Map<string, number>();

function seenGrid(everSet: Set<string>) {
  let g = seenGrids.get(everSet);
  if (!g) {
    const seen = new Uint8Array(MAX_SCORE * MAX_SCORE);
    for (let a = 0; a < MAX_SCORE; a++) {
      for (let h = 0; h < MAX_SCORE; h++) seen[a * MAX_SCORE + h] = everSet.has(pairKey(a, h)) ? 1 : 0;
    }
    let hash = 0x811c9dc5;
    for (const ch of [...everSet].sort().join(",")) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193);
    g = { seen, sig: `${everSet.size}.${(hash >>> 0).toString(36)}` };
    seenGrids.set(everSet, g);
  }
  return g;
}

/** Just P(scorigami), skipping the per-score breakdown; for charts that need many points. */
export function scorigamiChance(start: GameState, everSet: Set<string>): number {
  const { seen, sig } = seenGrid(everSet);
  const b = start.bases;
  const key = `${sig}|${start.away}-${start.home}|${start.inning}${start.half}|${start.outs ?? ""}${b ? `${+!!b.first}${+!!b.second}${+!!b.third}` : ""}`;
  const hit = chanceCache.get(key);
  if (hit !== undefined) return hit;
  const final = simulateFinal(start);
  let p = 0;
  for (let i = 0; i < final.length; i++) if (!seen[i]) p += final[i];
  if (chanceCache.size > 50_000) chanceCache.clear();
  chanceCache.set(key, p);
  return p;
}

/** everSet holds "win-lose" keys of every final score that has already happened. */
export function scorigamiOdds(start: GameState, everSet: Set<string>): ScorigamiOdds {
  const byPair = new Map<string, number>();
  for (const { away, home, p } of finalScores(simulateFinal(start))) {
    const pk = pairKey(away, home);
    if (!everSet.has(pk)) byPair.set(pk, (byPair.get(pk) ?? 0) + p);
  }
  let scorigami = 0;
  const top: ScoreChance[] = [];
  for (const [pk, p] of byPair) {
    scorigami += p;
    const [win, lose] = pk.split("-").map(Number);
    top.push({ win, lose, probability: p });
  }
  top.sort((x, y) => y.probability - x.probability);
  return { scorigami, mostLikely: top[0] ?? null, top: top.slice(0, 5) };
}

export interface LiveOdds {
  scorigami: number;
  franchisigami: number;
  mostLikelyScorigami: ScoreChance | null;
}

/**
 * The X bot's in-game odds: P(new score for MLB) and P(new score for either
 * franchise), from one simulation. Same shape as calculateScoreProbabilities
 * in scorigami-probability.ts, which this replaces.
 */
export function liveOdds(
  start: GameState,
  everSet: Set<string>,
  awayFranchiseSet: Set<string>,
  homeFranchiseSet: Set<string>
): LiveOdds {
  const byPair = new Map<string, number>();
  let franchisigami = 0;
  for (const { away, home, p } of finalScores(simulateFinal(start))) {
    const pk = pairKey(away, home);
    if (!everSet.has(pk)) byPair.set(pk, (byPair.get(pk) ?? 0) + p);
    if (!awayFranchiseSet.has(pk) || !homeFranchiseSet.has(pk)) franchisigami += p;
  }
  let scorigami = 0;
  let mostLikelyScorigami: ScoreChance | null = null;
  for (const [pk, p] of byPair) {
    scorigami += p;
    if (!mostLikelyScorigami || p > mostLikelyScorigami.probability) {
      const [win, lose] = pk.split("-").map(Number);
      mostLikelyScorigami = { win, lose, probability: p };
    }
  }
  return { scorigami, franchisigami, mostLikelyScorigami };
}
