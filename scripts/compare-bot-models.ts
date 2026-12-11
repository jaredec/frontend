// Replays past blowouts through the X bot's Score Update rules (mirrors the
// gates in check-games) with the old Poisson model and the new one, and prints
// what each would have posted. Reads the static grid files, not the database.
//
//   JITI_ALIAS='{"@/":"<abs frontend>/"}' npx jiti scripts/compare-bot-models.ts [2015-2026]
import { readFileSync } from "node:fs";
import path from "node:path";
import { CODE_BY_ID, getEverSet, isFranchiseGame, liveState, type ApiGame, type ApiLinescore } from "@/lib/odds-live";
import { liveOdds, pairKey } from "@/lib/scorigami-odds";
import { calculateScoreProbabilities, formatPct, lambdasFor } from "@/lib/scorigami-probability";
import { decodeYearly } from "@/lib/static-data.mjs";

type Odds = { s: number; f: number; best: { win: number; lose: number; probability: number } | null };
type Tick = { inning: number; inningState: string; ls: ApiLinescore; away: number; home: number };
type Post = { inning: number; label: string; score: string; odds: Odds };

const trigger = (a: number, h: number) => a >= 20 || h >= 20 || a + h >= 30;

const teamRows = new Map<string, { year: number; score1: number; score2: number; last_date: string | null }[]>();
/** Scores a franchise had played before a date, from its static grid file. */
function franchiseSet(code: string, before: string): Set<string> {
  if (!teamRows.has(code)) {
    const file = path.join(process.cwd(), `public/scorigami-data/traditional/${code}.json`);
    teamRows.set(code, decodeYearly(JSON.parse(readFileSync(file, "utf8"))).rows);
  }
  const year = Number(before.slice(0, 4));
  const set = new Set<string>();
  for (const r of teamRows.get(code)!) {
    if (r.year < year || (r.year === year && r.last_date !== null && r.last_date < before)) set.add(pairKey(r.score1, r.score2));
  }
  return set;
}

type Play = {
  result: { awayScore: number; homeScore: number };
  about: { inning: number; isTopInning: boolean; isComplete?: boolean };
  count: { outs: number };
  matchup: { postOnFirst?: unknown; postOnSecond?: unknown; postOnThird?: unknown };
};

/** What the live linescore would have said after each completed play. */
async function ticks(gamePk: number): Promise<Tick[]> {
  const fields = "allPlays,about,inning,isTopInning,isComplete,result,awayScore,homeScore,count,outs,matchup,postOnFirst,postOnSecond,postOnThird";
  const res = await fetch(`https://statsapi.mlb.com/api/v1/game/${gamePk}/playByPlay?fields=${fields}`);
  if (!res.ok) return [];
  const plays: Play[] = ((await res.json()).allPlays ?? []).filter((p: Play) => p.about.isComplete !== false);
  return plays.slice(0, -1).map((p) => {
    const top = p.about.isTopInning;
    const over = p.count.outs >= 3;
    const inningState = over ? (top ? "Middle" : "End") : top ? "Top" : "Bottom";
    const ls: ApiLinescore = {
      currentInning: p.about.inning,
      inningState,
      outs: p.count.outs,
      offense: { first: p.matchup.postOnFirst, second: p.matchup.postOnSecond, third: p.matchup.postOnThird },
    };
    return { inning: p.about.inning, inningState, ls, away: p.result.awayScore, home: p.result.homeScore };
  });
}

/** One model's posts for a game, through the same gates as check-games. */
function simulate(game: Tick[], odds: (t: Tick) => Odds): Post[] {
  const posts: Post[] = [];
  for (const t of game) {
    if (!trigger(t.away, t.home)) continue;
    const top9 = t.inning === 9 && t.inningState.toLowerCase().startsWith("top");
    if (!(t.inning >= 4 && (t.inning <= 8 || (top9 && t.home <= t.away)))) continue;
    if (posts.length >= 3 || posts.some((p) => p.inning === t.inning)) continue;
    const score = `${t.away}-${t.home}`;
    if (posts.at(-1)?.score === score) continue;
    const o = odds(t);
    if (!o.best) continue;
    const last = posts.at(-1)?.odds;
    if (last && !(o.s >= last.s * 1.5 && o.s >= last.s + 0.05) && !(o.f >= last.f + 10)) continue;
    const word = t.inningState.toLowerCase().startsWith("mid") ? "Mid" : t.inningState;
    posts.push({ inning: t.inning, label: `${word} ${t.inning}`, score, odds: o });
  }
  return posts;
}

const describe = (p: Post) =>
  `${p.label.padEnd(9)} ${p.score.padEnd(6)} S ${formatPct(p.odds.s / 100).padStart(7)}  F ${formatPct(p.odds.f / 100).padStart(5)}` +
  (p.odds.best ? `  likely ${p.odds.best.win}-${p.odds.best.lose} (${formatPct(p.odds.best.probability)})` : "");

const [from, to = from] = (process.argv[2] ?? "2015-2026").split("-").map(Number);
let oldPosts = 0;
let newPosts = 0;
let games = 0;
for (let year = from; year <= to; year++) {
  const q = new URLSearchParams({ sportId: "1", startDate: `${year}-01-01`, endDate: `${year}-12-31` });
  const days: { date: string; games: ApiGame[] }[] = (await (await fetch(`https://statsapi.mlb.com/api/v1/schedule?${q}`)).json()).dates ?? [];
  for (const day of days) {
    for (const g of day.games.filter(isFranchiseGame)) {
      const a = g.teams.away.score ?? 0;
      const h = g.teams.home.score ?? 0;
      if (g.status.abstractGameState !== "Final" || !trigger(a, h)) continue;
      const everSet = getEverSet(day.date);
      const awaySet = franchiseSet(CODE_BY_ID[g.teams.away.team.id], day.date);
      const homeSet = franchiseSet(CODE_BY_ID[g.teams.home.team.id], day.date);
      const game = await ticks(g.gamePk);
      if (!game.length) continue;

      const old = simulate(game, (t) => {
        const l = lambdasFor(t.inning, t.inningState, t.home > t.away);
        const p = calculateScoreProbabilities({
          awayScore: t.away, homeScore: t.home, awayLambda: l.away, homeLambda: l.home,
          everSet, awayFranchiseSet: awaySet, homeFranchiseSet: homeSet,
        });
        return { s: p.scorigami * 100, f: p.franchisigami * 100, best: p.mostLikelyScorigami };
      });
      const fresh = simulate(game, (t) => {
        const p = liveOdds(liveState(t.ls, t.away, t.home), everSet, awaySet, homeSet);
        return { s: p.scorigami * 100, f: p.franchisigami * 100, best: p.mostLikelyScorigami };
      });
      games++;
      oldPosts += old.length;
      newPosts += fresh.length;
      console.log(`\n${day.date}  ${CODE_BY_ID[g.teams.away.team.id]} ${a} @ ${CODE_BY_ID[g.teams.home.team.id]} ${h}  (gamePk ${g.gamePk})`);
      const rows = Math.max(old.length, fresh.length);
      if (!rows) console.log("  (neither model posts)");
      for (let i = 0; i < rows; i++) {
        console.log(`  old: ${old[i] ? describe(old[i]) : "-".padEnd(60)}`);
        console.log(`  new: ${fresh[i] ? describe(fresh[i]) : "-"}`);
      }
    }
  }
}
console.log(`\n${games} games · old model ${oldPosts} posts · new model ${newPosts} posts`);
