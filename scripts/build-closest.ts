// Writes public/scorigami-data/closest/{year}.json: each season's games that
// came closest to a scorigami (highest odds at any point). Games that ended in
// one peak at 100% at the final out, so they rank first.
//
//   JITI_ALIAS='{"@/":"<abs frontend>/"}' npx jiti scripts/build-closest.ts 2026 [1990-2025 ...]
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CODE_BY_ID, fetchPlays, getEverSet, isFranchiseGame, phaseOf, timeline, type ApiGame, type ApiLinescore, type TimelinePoint } from "@/lib/odds-live";
import type { ClosestGame } from "@/lib/closest-games";
import { pairKey, scorigamiChance } from "@/lib/scorigami-odds";

const OUT = path.join(process.cwd(), "public/scorigami-data/closest");
const TOP = 4;
// A cheap estimate ranks every game; only these get play-by-play.
const CANDIDATES = Number(process.env.CANDIDATES ?? 40);

type Candidate = { g: ApiGame; date: string; everSet: Set<string>; peak: number; runs: number; scorigami: boolean };

const peakOf = (t: TimelinePoint[]) => Math.max(0, ...t.map((p) => p.p));
type Ranked = { peak: number; runs: number; g: { gamePk: number } };
// Ties (several real scorigamis in a season) go to the higher-scoring game,
// then by id so the order never depends on which request finished first.
const byPeak = (a: Ranked, b: Ranked) => b.peak - a.peak || b.runs - a.runs || a.g.gamePk - b.g.gamePk;

/**
 * Peak odds from the linescore alone: each inning start, plus each run of a
 * rally scored one at a time with one out, since most peaks come mid-rally.
 */
function estimatePeak(ls: ApiLinescore, everSet: Set<string>): number {
  let peak = peakOf(timeline(ls, null, everSet, null));
  let a = 0;
  let h = 0;
  for (const inn of ls.innings ?? []) {
    const inning = inn.num;
    for (let k = 1; k < (inn.away?.runs ?? 0); k++) {
      peak = Math.max(peak, scorigamiChance({ away: a + k, home: h, inning, half: "top", outs: 1, bases: { first: false, second: false, third: false } }, everSet));
    }
    a += inn.away?.runs ?? 0;
    for (let k = 1; k < (inn.home?.runs ?? 0); k++) {
      if (inning >= 9 && h + k > a) break;
      peak = Math.max(peak, scorigamiChance({ away: a, home: h + k, inning, half: "bottom", outs: 1, bases: { first: false, second: false, third: false } }, everSet));
    }
    h += inn.home?.runs ?? 0;
  }
  return peak;
}
const round = (t: TimelinePoint[]) => t.map((p) => ({ ...p, p: Number(p.p.toPrecision(3)) }));

async function season(year: number): Promise<ClosestGame[]> {
  const q = new URLSearchParams({ sportId: "1", startDate: `${year}-01-01`, endDate: `${year}-12-31`, hydrate: "linescore" });
  const res = await fetch(`https://statsapi.mlb.com/api/v1/schedule?${q}`);
  if (!res.ok) throw new Error(`MLB schedule ${year}: ${res.status}`);
  const days: { date: string; games: ApiGame[] }[] = (await res.json()).dates ?? [];

  // The static data only knows each score's last date per season, so build the
  // season's "already happened" set game by game.
  const seen = getEverSet(`${year}-01-01`);
  const seenGames = new Set<number>();
  const pool: Candidate[] = [];
  for (const day of days) {
    const everSet = new Set(seen);
    for (const g of day.games.filter(isFranchiseGame).sort((a, b) => a.gameDate.localeCompare(b.gameDate))) {
      // Suspended games appear on both start and completion dates; skip the
      // earlier entry (which carries resumeDate) and dedupe by gamePk.
      if (phaseOf(g) !== "final" || !g.linescore || g.resumeDate || seenGames.has(g.gamePk)) continue;
      seenGames.add(g.gamePk);
      const away = g.linescore.teams?.away?.runs ?? 0;
      const home = g.linescore.teams?.home?.runs ?? 0;
      const pk = pairKey(away, home);
      const scorigami = !seen.has(pk);
      seen.add(pk);
      pool.push({ g, date: g.officialDate ?? day.date, everSet, scorigami, runs: away + home, peak: scorigami ? 1 : estimatePeak(g.linescore, everSet) });
    }
  }

  const candidates = pool.sort(byPeak).slice(0, CANDIDATES);
  const games: ClosestGame[] = [];
  for (let i = 0; i < candidates.length; i += 8) {
    await Promise.all(candidates.slice(i, i + 8).map(async ({ g, date, everSet, scorigami }) => {
      const ls = g.linescore!;
      const away = ls.teams?.away?.runs ?? 0;
      const home = ls.teams?.home?.runs ?? 0;
      const t = [...timeline(ls, await fetchPlays(g.gamePk), everSet, null), { label: "Final", p: scorigami ? 1 : 0, away, home }];
      games.push({
        gamePk: g.gamePk,
        date,
        peak: Number(peakOf(t).toPrecision(3)),
        ...(scorigami && { scorigami: true }),
        away: { code: CODE_BY_ID[g.teams.away.team.id], name: g.teams.away.team.name, score: away },
        home: { code: CODE_BY_ID[g.teams.home.team.id], name: g.teams.home.team.name, score: home },
        timeline: round(t),
      });
    }));
  }
  return games
    .map((g) => ({ g, peak: g.peak, runs: g.away.score + g.home.score }))
    .sort(byPeak)
    .slice(0, TOP)
    .map(({ g }) => g);
}

const years = process.argv.slice(2).flatMap((arg) => {
  const [a, b = a] = arg.split("-").map(Number);
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
});
mkdirSync(OUT, { recursive: true });
for (const year of years.sort((a, b) => b - a)) {
  const t0 = Date.now();
  const games = await season(year);
  if (games.length) writeFileSync(path.join(OUT, `${year}.json`), JSON.stringify(games));
  console.log(year, games.length, games[0] ? `${games[0].away.code} ${games[0].away.score}-${games[0].home.score} ${games[0].home.code} ${(games[0].peak * 100).toFixed(1)}%` : "", `${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
const available = readdirSync(OUT).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort((a, b) => b - a);
writeFileSync(path.join(OUT, "years.json"), JSON.stringify(available));
