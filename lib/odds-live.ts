import { readFileSync } from "node:fs";
import path from "node:path";
import { TEAM_IDS } from "@/lib/mlb-data";
import { pairKey, scorigamiChance, scorigamiOdds, type GameState, type ScorigamiOdds } from "@/lib/scorigami-odds";
import { decodeYearly } from "@/lib/static-data.mjs";

type StaticRow = { year: number; score1: number; score2: number; last_date: string | null };

export const CODE_BY_ID: Record<number, string> = Object.fromEntries(
  Object.entries(TEAM_IDS).map(([code, id]) => [id, code])
);

export type GamePhase = "scheduled" | "live" | "final" | "off";

export interface TimelinePoint {
  label: string;
  p: number;
  away: number;
  home: number;
  /** Runners on: 1 = first, 2 = second, 4 = third. Absent for the final point. */
  bases?: number;
}

export interface OddsGame {
  gamePk: number;
  phase: GamePhase;
  status: string;
  startTime: string;
  away: { id: number; code: string; name: string; score: number };
  home: { id: number; code: string; name: string; score: number };
  situation: string | null;
  odds: ScorigamiOdds | null;
  wasScorigami: boolean | null;
  timeline: TimelinePoint[];
}

export interface OddsDay {
  date: string;
  games: OddsGame[];
  pAnyRemaining: number;
  scorigamisSoFar: number;
  uniqueScores: number;
}

// Read from the nightly static grid data, not the database, so the odds
// never cost Supabase egress. Same 358 scores as gamelogs (non-Negro League).
const ALL_FILE = path.join(process.cwd(), "public/scorigami-data/traditional/ALL.json");
let staticRows: StaticRow[] | null = null;

/** "win-lose" keys of every final score, optionally only games before a date (YYYY-MM-DD). */
export function getEverSet(before?: string): Set<string> {
  staticRows ??= decodeYearly(JSON.parse(readFileSync(ALL_FILE, "utf8"))).rows as StaticRow[];
  const year = before ? Number(before.slice(0, 4)) : Infinity;
  const set = new Set<string>();
  for (const r of staticRows) {
    // Rows are per season; within the season only the latest date is known.
    if (r.year < year || (r.year === year && r.last_date !== null && r.last_date < before!)) {
      set.add(pairKey(r.score1, r.score2));
    }
  }
  return set;
}

export type ApiLinescore = {
  currentInning?: number;
  currentInningOrdinal?: string;
  inningState?: string;
  outs?: number;
  offense?: { first?: unknown; second?: unknown; third?: unknown };
  innings?: { num: number; away?: { runs?: number }; home?: { runs?: number } }[];
  teams?: { away?: { runs?: number }; home?: { runs?: number } };
};

export type ApiGame = {
  gamePk: number;
  gameType: string;
  gameDate: string;
  officialDate?: string;
  resumeDate?: string;
  status: { abstractGameState: string; codedGameState: string; detailedState: string };
  teams: {
    away: { team: { id: number; name: string }; score?: number };
    home: { team: { id: number; name: string }; score?: number };
  };
  linescore?: ApiLinescore;
};

const GAME_TYPES = ["R", "F", "D", "L", "W"];

// MLB now lists Negro League games too; the site's score data leaves them
// out, so keep only the 30 franchises (under any historical name).
export const isFranchiseGame = (g: ApiGame) =>
  GAME_TYPES.includes(g.gameType) && !!CODE_BY_ID[g.teams.away.team.id] && !!CODE_BY_ID[g.teams.home.team.id];

async function fetchSchedule(date?: string): Promise<{ date: string; games: ApiGame[] }> {
  const q = new URLSearchParams({ sportId: "1", hydrate: "linescore" });
  if (date) q.set("date", date);
  const res = await fetch(`https://statsapi.mlb.com/api/v1/schedule?${q}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`MLB schedule ${res.status}`);
  const d = await res.json();
  const day = d.dates?.[0];
  return {
    date: day?.date ?? date ?? new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }),
    games: (day?.games ?? []).filter(isFranchiseGame),
  };
}

export function phaseOf(g: ApiGame): GamePhase {
  const s = g.status.abstractGameState;
  const coded = g.status.codedGameState;
  if (["D", "C", "U", "T"].includes(coded) && s !== "Final") return "off";
  if (s === "Final") return /postponed|cancel|suspend/i.test(g.status.detailedState) ? "off" : "final";
  if (s === "Live") return "live";
  return "scheduled";
}

/** The game state a live linescore describes, moving past a finished half-inning. */
export function liveState(ls: ApiLinescore, away: number, home: number): GameState {
  const inning = ls.currentInning ?? 1;
  const st = (ls.inningState ?? "Top").toLowerCase();
  const outs = ls.outs ?? 0;
  if (st.startsWith("mid") || (st.startsWith("top") && outs >= 3)) {
    return { away, home, inning, half: "bottom" };
  }
  if (st.startsWith("end") || (st.startsWith("bot") && outs >= 3)) {
    return { away, home, inning: inning + 1, half: "top" };
  }
  const o = ls.offense ?? {};
  return {
    away, home, inning,
    half: st.startsWith("bot") ? "bottom" : "top",
    outs,
    bases: { first: !!o.first, second: !!o.second, third: !!o.third },
  };
}

const outsText = (outs: number) => `${outs} out${outs === 1 ? "" : "s"}`;

const baseBits = (b?: GameState["bases"]) =>
  b ? (b.first ? 1 : 0) | (b.second ? 2 : 0) | (b.third ? 4 : 0) : 0;

function situationText(ls: ApiLinescore): string {
  const st = ls.inningState ?? "";
  const ord = ls.currentInningOrdinal ?? String(ls.currentInning ?? "");
  if (/^(mid|end)/i.test(st)) return `${st} ${ord}`;
  const o = ls.offense ?? {};
  const on = [o.first && "1st", o.second && "2nd", o.third && "3rd"].filter(Boolean);
  const outs = ls.outs ?? 0;
  const bases = on.length === 0 ? "bases empty" : on.length === 3 ? "bases loaded" : `on ${on.join(" & ")}`;
  return `${st} ${ord} · ${outsText(outs)}, ${bases}`;
}

type ApiPlay = {
  result: { awayScore: number; homeScore: number };
  about: { inning: number; isTopInning: boolean; isComplete?: boolean };
  count: { outs: number };
  matchup: { postOnFirst?: unknown; postOnSecond?: unknown; postOnThird?: unknown };
};

const PLAY_FIELDS =
  "allPlays,about,inning,isTopInning,isComplete,result,awayScore,homeScore,count,outs,matchup,postOnFirst,postOnSecond,postOnThird";

/** Completed plays, grouped by half-inning ("7b"), or null if MLB doesn't answer. */
export async function fetchPlays(gamePk: number): Promise<Map<string, ApiPlay[]> | null> {
  try {
    const res = await fetch(`https://statsapi.mlb.com/api/v1/game/${gamePk}/playByPlay?fields=${PLAY_FIELDS}`, { cache: "no-store" });
    if (!res.ok) return null;
    const byHalf = new Map<string, ApiPlay[]>();
    for (const play of ((await res.json()).allPlays ?? []) as ApiPlay[]) {
      if (play.about.isComplete === false) continue;
      const key = `${play.about.inning}${play.about.isTopInning ? "t" : "b"}`;
      byHalf.set(key, [...(byHalf.get(key) ?? []), play]);
    }
    return byHalf;
  } catch {
    return null;
  }
}

/**
 * Odds at the start of every half-inning so far, plus after each play in
 * half-innings where runs scored, since a big inning's peak comes mid-rally.
 */
export function timeline(
  ls: ApiLinescore | undefined,
  plays: Map<string, ApiPlay[]> | null,
  everSet: Set<string>,
  current: GameState | null
): TimelinePoint[] {
  const points: TimelinePoint[] = [];
  const pos = (inning: number, half: "top" | "bottom") => inning * 2 + (half === "bottom" ? 1 : 0);
  const stop = current ? pos(current.inning, current.half) : Infinity;
  const begun = (k: number) => k < stop || (k === stop && current?.outs !== undefined);
  const odds = (s: GameState) => scorigamiChance(s, everSet);
  const rally = (inning: number, half: "top" | "bottom", runs: number) => {
    if (runs <= 0 || !plays) return;
    const short = half === "top" ? "Top" : "Bot";
    for (const play of plays.get(`${inning}${half === "top" ? "t" : "b"}`) ?? []) {
      const outs = play.count.outs;
      const { awayScore: away, homeScore: home } = play.result;
      // The half's last out (or a walk-off) is covered by the next start point or the final.
      if (outs >= 3 || (half === "bottom" && inning >= 9 && home > away)) continue;
      const m = play.matchup;
      const bases = { first: !!m.postOnFirst, second: !!m.postOnSecond, third: !!m.postOnThird };
      points.push({ label: `${short} ${inning}, ${outsText(outs)}`, p: odds({ away, home, inning, half, outs, bases }), away, home, bases: baseBits(bases) });
    }
  };
  let a = 0;
  let h = 0;
  for (const inn of ls?.innings ?? []) {
    if (!begun(pos(inn.num, "top"))) break;
    points.push({ label: `Top ${inn.num}, ${outsText(0)}`, p: odds({ away: a, home: h, inning: inn.num, half: "top" }), away: a, home: h, bases: 0 });
    rally(inn.num, "top", inn.away?.runs ?? 0);
    a += inn.away?.runs ?? 0;
    if (inn.home?.runs === undefined || !begun(pos(inn.num, "bottom"))) break;
    if (inn.num >= 9 && h > a) break;
    points.push({ label: `Bot ${inn.num}, ${outsText(0)}`, p: odds({ away: a, home: h, inning: inn.num, half: "bottom" }), away: a, home: h, bases: 0 });
    rally(inn.num, "bottom", inn.home.runs);
    h += inn.home.runs;
  }
  return points;
}

// A finished game's chart never changes (the static data only moves on deploy).
const finalTimelines = new Map<number, TimelinePoint[]>();

export async function getOddsDay(date?: string): Promise<OddsDay> {
  const sched = await fetchSchedule(date);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const isPast = sched.date < today;
  // Past days: only scores from before that day count as "already happened".
  const everSet = getEverSet(isPast ? sched.date : undefined);
  const uniqueScores = everSet.size;

  // Tonight's finals aren't in gamelogs until the nightly ingest.
  const finalsToday = new Set<string>();
  let scorigamisSoFar = 0;
  const games: OddsGame[] = [];
  const pending: { game: OddsGame; state: GameState; ls?: ApiLinescore }[] = [];
  const finals: { game: OddsGame; ls?: ApiLinescore }[] = [];

  for (const g of sched.games.sort((x, y) => x.gameDate.localeCompare(y.gameDate))) {
    const phase = phaseOf(g);
    const ls = g.linescore;
    const awayScore = ls?.teams?.away?.runs ?? g.teams.away.score ?? 0;
    const homeScore = ls?.teams?.home?.runs ?? g.teams.home.score ?? 0;
    const game: OddsGame = {
      gamePk: g.gamePk,
      phase,
      status: g.status.detailedState,
      startTime: g.gameDate,
      away: { id: g.teams.away.team.id, code: CODE_BY_ID[g.teams.away.team.id] ?? "", name: g.teams.away.team.name, score: awayScore },
      home: { id: g.teams.home.team.id, code: CODE_BY_ID[g.teams.home.team.id] ?? "", name: g.teams.home.team.name, score: homeScore },
      situation: phase === "live" && ls ? situationText(ls) : null,
      odds: null,
      wasScorigami: null,
      timeline: [],
    };
    games.push(game);
    if (phase === "final") {
      const pk = pairKey(awayScore, homeScore);
      game.wasScorigami = !everSet.has(pk) && !finalsToday.has(pk);
      if (game.wasScorigami) scorigamisSoFar++;
      finalsToday.add(pk);
      finals.push({ game, ls });
    } else if (phase === "live" && ls) {
      pending.push({ game, state: liveState(ls, awayScore, homeScore), ls });
    } else if (phase === "scheduled") {
      pending.push({ game, state: { away: 0, home: 0, inning: 1, half: "top" } });
    }
  }

  const toFetch = [
    ...finals.filter(({ game }) => !finalTimelines.has(game.gamePk)).map(({ game }) => game.gamePk),
    ...pending.filter(({ game }) => game.phase === "live").map(({ game }) => game.gamePk),
  ];
  const plays = new Map(await Promise.all(toFetch.map(async (pk) => [pk, await fetchPlays(pk)] as const)));

  for (const { game, ls } of finals) {
    let t = finalTimelines.get(game.gamePk);
    if (!t) {
      t = timeline(ls, plays.get(game.gamePk) ?? null, everSet, null);
      // Don't pin a linescore-only fallback; retry play-by-play next time.
      if (plays.get(game.gamePk)) {
        if (finalTimelines.size > 5000) finalTimelines.clear();
        finalTimelines.set(game.gamePk, t);
      }
    }
    // Once it's over the odds are settled: 100% if it ended on a new score.
    game.timeline = [...t, { label: "Final", p: game.wasScorigami ? 1 : 0, away: game.away.score, home: game.home.score }];
  }

  const liveEver = new Set([...everSet, ...finalsToday]);
  let pNone = 1;
  for (const { game, state, ls } of pending) {
    game.odds = scorigamiOdds(state, liveEver);
    if (game.phase === "live") {
      game.timeline = [
        ...timeline(ls, plays.get(game.gamePk) ?? null, liveEver, state),
        { label: "Now", p: game.odds.scorigami, away: state.away, home: state.home, bases: baseBits(state.bases) },
      ];
    }
    pNone *= 1 - game.odds.scorigami;
  }

  return { date: sched.date, games, pAnyRemaining: 1 - pNone, scorigamisSoFar, uniqueScores };
}
