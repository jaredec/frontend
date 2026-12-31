import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';
import TwitterApi from 'twitter-api-v2';
import { pool } from '@/lib/db';
import { formatPct, articleForPct } from '@/lib/scorigami-probability';
import { liveOdds, type GameState } from '@/lib/scorigami-odds';
import { liveState } from '@/lib/odds-live';

const TEAM_NAME_SHORTENER_MAP: { [key: string]: string } = {
  'Chicago White Sox': 'White Sox',
  'Boston Red Sox': 'Red Sox',
  'Toronto Blue Jays': 'Blue Jays',
  'Arizona Diamondbacks': 'D-backs',
};

// Per-team Franchisigami labels. "Diamondbacksigami" reads clunky, so D-backs
// drops the hyphen for "Dbacksigami". Two-word nicknames keep the space
// (e.g., "Red Soxigami") since "Redsoxigami" reads worse than the spaced form.
const TEAM_IGAMI_MAP: { [key: string]: string } = {
  'Arizona Diamondbacks': 'Dbacksigami',
  'Atlanta Braves': 'Bravesigami',
  'Baltimore Orioles': 'Oriolesigami',
  'Boston Red Sox': 'Red Soxigami',
  'Chicago Cubs': 'Cubsigami',
  'Chicago White Sox': 'White Soxigami',
  'Cincinnati Reds': 'Redsigami',
  'Cleveland Guardians': 'Guardiansigami',
  'Colorado Rockies': 'Rockiesigami',
  'Detroit Tigers': 'Tigersigami',
  'Houston Astros': 'Astrosigami',
  'Kansas City Royals': 'Royalsigami',
  'Los Angeles Angels': 'Angelsigami',
  'Los Angeles Dodgers': 'Dodgersigami',
  'Miami Marlins': 'Marlinsigami',
  'Milwaukee Brewers': 'Brewersigami',
  'Minnesota Twins': 'Twinsigami',
  'New York Mets': 'Metsigami',
  'New York Yankees': 'Yankeesigami',
  'Athletics': "A'sigami",
  'Oakland Athletics': "A'sigami",
  'Philadelphia Phillies': 'Philliesigami',
  'Pittsburgh Pirates': 'Piratesigami',
  'San Diego Padres': 'Padresigami',
  'San Francisco Giants': 'Giantsigami',
  'Seattle Mariners': 'Marinersigami',
  'St. Louis Cardinals': 'Cardinalsigami',
  'Tampa Bay Rays': 'Raysigami',
  'Texas Rangers': 'Rangersigami',
  'Toronto Blue Jays': 'Blue Jaysigami',
  'Washington Nationals': 'Natsigami',
};

function teamIgami(name: string): string {
  if (TEAM_IGAMI_MAP[name]) return TEAM_IGAMI_MAP[name];
  // Fallback for unmapped (e.g., historical) teams: shorten then suffix.
  const short = TEAM_NAME_SHORTENER_MAP[name] ?? name.split(' ').pop() ?? name;
  return `${short}igami`;
}

const TEAM_ABBR_MAP: { [key: string]: string } = {
  // Modern
  'Arizona Diamondbacks': 'ARI', 'Atlanta Braves': 'ATL', 'Baltimore Orioles': 'BAL',
  'Boston Red Sox': 'BOS', 'Chicago Cubs': 'CHC', 'Chicago White Sox': 'CWS',
  'Cincinnati Reds': 'CIN', 'Cleveland Guardians': 'CLE', 'Colorado Rockies': 'COL',
  'Detroit Tigers': 'DET', 'Houston Astros': 'HOU', 'Kansas City Royals': 'KC',
  'Los Angeles Angels': 'LAA', 'Los Angeles Dodgers': 'LAD', 'Miami Marlins': 'MIA',
  'Milwaukee Brewers': 'MIL', 'Minnesota Twins': 'MIN', 'New York Mets': 'NYM',
  'New York Yankees': 'NYY', 'Athletics': 'OAK', 'Philadelphia Phillies': 'PHI',
  'Pittsburgh Pirates': 'PIT', 'San Diego Padres': 'SD', 'San Francisco Giants': 'SFG',
  'Seattle Mariners': 'SEA', 'St. Louis Cardinals': 'STL', 'Tampa Bay Rays': 'TB',
  'Texas Rangers': 'TEX', 'Toronto Blue Jays': 'TOR', 'Washington Nationals': 'WSH',
  // Historical
  'Altoona Mountain Citys': 'ALT', 'Baltimore Lord Baltimores': 'BL1', 'Baltimore Marylands': 'BL4',
  'Baltimore Monumentals': 'BLU', 'Baltimore Terrapins': 'BLF', 'Boston Reds': 'BSU',
  'Brooklyn Atlantics': 'BR2', 'Brooklyn Eckfords': 'BR1', 'Brooklyn Gladiators': 'BR4',
  'Brooklyn Tip-Tops': 'BRF', 'Brooklyn Wonders': 'BRP', 'Buffalo Bisons': 'BFN',
  'Buffalo Blues': 'BUF', 'Chicago Pirates': 'CHP', 'Chicago Whales': 'CHF',
  'Cincinnati Outlaw Reds': 'CNU', 'Cleveland Forest Cities': 'CL1', 'Cleveland Infants': 'CLP',
  'Cleveland Spiders': 'CL2', 'Columbus Colts': 'CL5', 'Detroit Wolverines': 'DTN',
  'Elizabeth Resolutes': 'ELI', 'Ft. Wayne Kekiongas': 'FW1', 'Hartford Dark Blues': 'HAR',
  'Indianapolis Hoosiers': 'IND', 'Kansas City Cowboys': 'KCN', 'Kansas City Packers': 'KCF',
  'Keokuk Westerns': 'KEO', 'Louisville Colonels': 'LS2', 'Louisville Grays': 'LS1',
  'Milwaukee Cream Citys': 'ML2', 'Newark Peppers': 'NEW', 'New York Giants': 'NYP',
  'New York Metropolitans': 'NY4', 'New York Mutuals': 'NY2', 'Philadelphia Athletics': 'PH1',
  'Philadelphia Centennials': 'PH3', 'Philadelphia Keystones': 'PHU', 'Philadelphia Quakers': 'PHP',
  'Philadelphia White Stockings': 'PH2', 'Pittsburgh Burghers': 'PTP', 'Pittsburgh Rebels': 'PTF',
  'Providence Grays': 'PRO', 'Richmond Virginias': 'RIC', 'Rochester Hop Bitters': 'RC2',
  'Rockford Forest Citys': 'RC1', 'St. Louis Brown Stockings': 'SL2', 'St. Louis Maroons': 'SLU',
  'St. Louis Red Stockings': 'SL1', 'St.Louis Terriers': 'SLF', 'St. Paul Saints': 'SPU',
  'Syracuse Stars': 'SR1', 'Toledo Blue Stockings': 'TL1', 'Toledo Maumees': 'TL2',
  'Troy Haymakers': 'TRO', 'Troy Trojans': 'TRN', 'Washington Olympics': 'WS3',
  'Washington Senators': 'WSN', 'Wilmington Quicksteps': 'WIL', 'Worcester Ruby Legs': 'WOR',
};

function teamAbbr(name: string): string {
  return TEAM_ABBR_MAP[name] ?? name.split(' ').pop() ?? name;
}

// Historical names of franchises that still exist today. Used to recognize a
// historical record (e.g., 1986 "Cleveland Indians") as belonging to a current
// MLB franchise so we use the modern abbreviation (CLE) instead of the full name.
const RENAMED_FRANCHISES: Record<string, string> = {
  'Cleveland Indians': 'Cleveland Guardians',
  'Tampa Bay Devil Rays': 'Tampa Bay Rays',
  'Florida Marlins': 'Miami Marlins',
  'Anaheim Angels': 'Los Angeles Angels',
  'California Angels': 'Los Angeles Angels',
  'Los Angeles Angels of Anaheim': 'Los Angeles Angels',
  'Houston Colt .45s': 'Houston Astros',
  'Montreal Expos': 'Washington Nationals',
  'Oakland Athletics': 'Athletics',
  // Deliberately omitted so they show as their FULL NAME in posts rather than a
  // modern code: Seattle Pilots (bbref "SE1" is meaningless), and the pre-Oakland
  // Athletics eras + Brooklyn Dodgers + New York Giants (user prefers full names).
};

function canonicalFranchise(name: string): string {
  return RENAMED_FRANCHISES[name] ?? name;
}

// Baseball-Reference era codes for historical names of still-active franchises,
// so a game reads with the identity it had at the time (e.g. the 1962 A's show
// "KCA", not the modern "OAK"). Checked before the modern-franchise squash.
const ERA_ABBR_MAP: { [key: string]: string } = {
  'Athletics': 'ATH',              // 2025-present
  'Oakland Athletics': 'OAK',      // 1968-2024
  'Montreal Expos': 'MON',
  'California Angels': 'CAL',
  'Anaheim Angels': 'ANA',
  'Florida Marlins': 'FLA',
};

// Era-accurate code when we have one, otherwise the team's modern franchise
// code (via the rename map). Genuinely defunct teams never reach here — the
// caller's gate shows their full name instead.
function displayAbbr(originalName: string): string {
  return ERA_ABBR_MAP[originalName] ?? teamAbbr(canonicalFranchise(originalName));
}

const START_YEAR = 1871;
const MODERN_ERA_YEAR = 1901;

// --- TYPES ---

interface PlayoffBreakdown {
  total: number;
  ws: number;
  lcs: number;
  ds: number;
  wc: number;
  last_date: string | null;
  // Details of the most recent postseason occurrence, for the "No playoffigami"
  // clause ("...most recently on {date} in {stage} ({team} vs {team})").
  last_game_type: string | null;
  last_year: number | null;
  last_home_team: string | null;
  last_visitor_team: string | null;
  last_home_score: number | null;
  last_visitor_score: number | null;
}

// League of each current franchise (canonical names), for rendering NLDS/ALDS and
// NLCS/ALCS. Houston (NL->AL in 2013) and Milwaukee (AL->NL in 1998) are the only
// franchises ever to switch leagues, so they're resolved by year in postseasonLeague.
const AL_TEAMS = new Set([
  'Baltimore Orioles', 'Boston Red Sox', 'New York Yankees', 'Tampa Bay Rays', 'Toronto Blue Jays',
  'Chicago White Sox', 'Cleveland Guardians', 'Detroit Tigers', 'Kansas City Royals', 'Minnesota Twins',
  'Los Angeles Angels', 'Athletics', 'Seattle Mariners', 'Texas Rangers',
]);
const NL_TEAMS = new Set([
  'Atlanta Braves', 'Miami Marlins', 'New York Mets', 'Philadelphia Phillies', 'Washington Nationals',
  'Chicago Cubs', 'Cincinnati Reds', 'Pittsburgh Pirates', 'St. Louis Cardinals',
  'Arizona Diamondbacks', 'Colorado Rockies', 'Los Angeles Dodgers', 'San Diego Padres', 'San Francisco Giants',
]);

function postseasonLeague(team: string, year: number): 'AL' | 'NL' | null {
  const c = canonicalFranchise(team);
  if (c === 'Houston Astros') return year >= 2013 ? 'AL' : 'NL';
  if (c === 'Milwaukee Brewers') return year >= 1998 ? 'NL' : 'AL';
  if (AL_TEAMS.has(c)) return 'AL';
  if (NL_TEAMS.has(c)) return 'NL';
  return null;
}

// Friendly stage name. World Series and Wild Card are league-agnostic; LCS/DS get
// the league prefix (NLCS/ALCS, NLDS/ALDS). Falls back to the plain form if the
// league can't be determined (shouldn't happen for real LCS/DS teams).
function playoffStageName(gameType: string | null, teamForLeague: string, year: number): string {
  if (gameType === 'W') return 'the World Series';
  if (gameType === 'F') return 'the Wild Card round';
  const lg = postseasonLeague(teamForLeague, year);
  if (gameType === 'L') return lg ? `the ${lg}CS` : 'the LCS';
  if (gameType === 'D') return lg ? `the ${lg}DS` : 'the Division Series';
  return 'the postseason';
}

interface ScoreHistory {
  occurrences: number;
  last_game_date: string;
  last_game_date_raw: string;
  last_home_team: string;
  last_visitor_team: string;
  last_home_score: number;
  last_visitor_score: number;
  last_ended_at: string | null;
}

// --- DATABASE HELPERS ---
// Direct Postgres (pool), not PostgREST. REST 504s are common on this project
// and a failed lookup must skip the tweet rather than guess Scorigami. The
// pool is the same path Scorigami verification already trusted.

function asIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function asDateStr(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function getFranchiseTeamIds(teamId: number): Promise<number[]> {
  const { rows: franchiseRows } = await pool.query(
    `SELECT franchise FROM teams WHERE team_id = $1`,
    [teamId]
  );
  const franchise = franchiseRows[0]?.franchise;
  if (!franchise) return [teamId];
  const { rows } = await pool.query(
    `SELECT team_id FROM teams WHERE franchise = $1`,
    [franchise]
  );
  return rows.length ? rows.map((t) => Number(t.team_id)) : [teamId];
}

async function getUniqueScoreCount(): Promise<number> {
  const result = await pool.query(`
    SELECT COUNT(DISTINCT CONCAT(GREATEST(home_score, visitor_score), '-', LEAST(home_score, visitor_score)))::int AS count
    FROM gamelogs WHERE is_negro_league = false AND EXTRACT(YEAR FROM date) >= ${START_YEAR}
  `);
  return result.rows[0]?.count ?? 0;
}

async function isModernEraScorigami(s1: number, s2: number, excludeGameId: number): Promise<boolean> {
  const win = Math.max(s1, s2);
  const lose = Math.min(s1, s2);
  const { rows } = await pool.query(
    `SELECT 1 FROM gamelogs
     WHERE is_negro_league = false
       AND game_id <> $3
       AND date >= $4
       AND ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
     LIMIT 1`,
    [win, lose, excludeGameId, `${MODERN_ERA_YEAR}-01-01`]
  );
  return rows.length === 0;
}

async function isFranchiseScorigami(franchiseIds: number[], s1: number, s2: number, excludeGameId: number): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM gamelogs
     WHERE game_id <> $4
       AND date >= $5
       AND (
         (home_team_id = ANY($1) AND home_score = $2 AND visitor_score = $3)
         OR (visitor_team_id = ANY($1) AND visitor_score = $2 AND home_score = $3)
         OR (home_team_id = ANY($1) AND home_score = $3 AND visitor_score = $2)
         OR (visitor_team_id = ANY($1) AND visitor_score = $3 AND home_score = $2)
       )
     LIMIT 1`,
    [franchiseIds, s1, s2, excludeGameId, `${START_YEAR}-01-01`]
  );
  return rows.length === 0;
}

async function getScoreHistory(s1: number, s2: number, excludeGameId: number): Promise<ScoreHistory | null> {
  const win = Math.max(s1, s2);
  const lose = Math.min(s1, s2);
  // Window count + latest row in one round trip. A failed query MUST NOT look
  // like "score never happened" — that's how a false Scorigami gets posted.
  const { rows } = await pool.query(
    `SELECT COUNT(*) OVER()::int AS n, date, home_team, visitor_team,
            home_score, visitor_score, ended_at
     FROM gamelogs
     WHERE is_negro_league = false
       AND game_id <> $3
       AND date >= $4
       AND ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
     ORDER BY date DESC, ended_at DESC NULLS LAST, game_id DESC
     LIMIT 1`,
    [win, lose, excludeGameId, `${START_YEAR}-01-01`]
  );
  if (!rows.length) return null;
  const row = rows[0];
  const lastDate = asDateStr(row.date);
  return {
    occurrences: row.n || 0,
    last_game_date: new Date(lastDate).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }),
    last_game_date_raw: lastDate,
    last_home_team: row.home_team,
    last_visitor_team: row.visitor_team,
    last_home_score: row.home_score,
    last_visitor_score: row.visitor_score,
    last_ended_at: asIso(row.ended_at),
  };
}

interface GameSnapshot {
  endedAt: string | null;
  abstractGameState: string | null;
  awayScore: number | null;
  homeScore: number | null;
  inning: number | null;
  inningState: string | null;
  inningOrdinal: string | null;
  /** Inning, outs and runners for the odds model; null without a linescore. */
  state: GameState | null;
  impossibleWalkoff: boolean;
}

// Every feed is awaited before anything posts, so one hung request would hold
// up every game. A timed-out game is skipped and retried next tick.
const FEED_TIMEOUT_MS = 8_000;

// MLB can briefly score every runner on a walk-off hit (Jul 24, 2026: LAA@SFG
// read 8-6, really 7-6). Only the winning run counts unless it's a home run, so
// any other walk-off by 2+ is a score MLB is about to correct. Games called
// early don't count, since they can end mid-inning at any margin.
function isImpossibleWalkoff(
  linescore: { currentInning?: number; scheduledInnings?: number; innings?: { home?: { runs?: number } }[] } | undefined,
  lastPlay: { result?: { eventType?: string } } | undefined,
  awayScore: number,
  homeScore: number,
): boolean {
  const lastInning = linescore?.innings?.at(-1);
  if (!lastInning || !lastPlay) return false;
  if ((linescore?.currentInning ?? 0) < (linescore?.scheduledInnings ?? 9)) return false;
  const homeBeforeLastInning = homeScore - (lastInning.home?.runs ?? 0);
  return homeScore - awayScore > 1
    && homeBeforeLastInning <= awayScore
    && lastPlay.result?.eventType !== 'home_run';
}

// How long to wait for that correction. After this the game posts with whatever
// MLB says, because it would otherwise drop off today's schedule and never post.
const WALKOFF_HOLD_MS = 60 * 60_000;

async function fetchGameSnapshot(gamePk: number): Promise<GameSnapshot> {
  const empty: GameSnapshot = {
    endedAt: null, abstractGameState: null, awayScore: null, homeScore: null,
    inning: null, inningState: null, inningOrdinal: null, state: null,
    impossibleWalkoff: false,
  };
  try {
    const res = await fetch(`https://statsapi.mlb.com/api/v1.1/game/${gamePk}/feed/live`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`MLB returned HTTP ${res.status}`);
    const d = await res.json();

    let endedAt: string | null = null;
    const plays = d?.liveData?.plays?.allPlays;
    if (Array.isArray(plays) && plays.length > 0) {
      const endTime = plays[plays.length - 1]?.about?.endTime;
      if (endTime) endedAt = endTime;
    }
    if (!endedAt) {
      const gi = d?.gameData?.gameInfo;
      if (gi?.firstPitch && typeof gi.gameDurationMinutes === 'number') {
        const fp = new Date(gi.firstPitch);
        endedAt = new Date(fp.getTime() + gi.gameDurationMinutes * 60_000).toISOString();
      }
    }

    const abstractGameState = d?.gameData?.status?.abstractGameState ?? null;
    const linescore = d?.liveData?.linescore;
    const linescoreTeams = linescore?.teams;
    const awayScore = typeof linescoreTeams?.away?.runs === 'number' ? linescoreTeams.away.runs : null;
    const homeScore = typeof linescoreTeams?.home?.runs === 'number' ? linescoreTeams.home.runs : null;

    return {
      endedAt, abstractGameState, awayScore, homeScore,
      inning: typeof linescore?.currentInning === 'number' ? linescore.currentInning : null,
      inningState: linescore?.inningState ?? null,
      inningOrdinal: linescore?.currentInningOrdinal ?? null,
      state: linescore && awayScore !== null && homeScore !== null ? liveState(linescore, awayScore, homeScore) : null,
      impossibleWalkoff: awayScore !== null && homeScore !== null
        && isImpossibleWalkoff(linescore, Array.isArray(plays) ? plays.at(-1) : undefined, awayScore, homeScore),
    };
  } catch (err) {
    console.error(`Live feed failed for game ${gamePk}, retrying next run:`, err);
    return empty;
  }
}

const COUNT_WORD: Record<number, string> = {
  2: 'twice', 3: 'three times', 4: 'four times', 5: 'five times',
  6: 'six times', 7: 'seven times', 8: 'eight times', 9: 'nine times',
};
function timesEarlierToday(n: number): string {
  return n === 1 ? 'earlier today' : `${COUNT_WORD[n] ?? `${n} times`} earlier today`;
}

function formatRecency(
  priorEndedAtIso: string | null,
  currentEndedAtIso: string | null,
  lastDateRaw: string,
  yesterdayPT: string,
  lastGameDate: string,
  todayMatchCount: number,
): string {
  // Sub-hour precision only for the most recent prior occurrence
  if (priorEndedAtIso && currentEndedAtIso) {
    const diffMs = new Date(currentEndedAtIso).getTime() - new Date(priorEndedAtIso).getTime();
    if (diffMs >= 0) {
      const diffSec = Math.floor(diffMs / 1000);
      const diffMin = Math.floor(diffSec / 60);
      if (diffSec < 60) return `about ${diffSec} seconds ago`;
      if (diffMin < 2) return 'less than two minutes ago';
      if (diffMin < 5) return 'less than five minutes ago';
      if (diffMin < 10) return 'less than ten minutes ago';
      // 10-60 min: defer to "twice/three times earlier today" if it'd apply — punchier phrasing.
      if (diffMin < 60 && todayMatchCount < 2) return 'less than an hour ago';
    }
  }
  // 1+ hour, fall back to date phrasing — preserve "twice/three times earlier today" for repeats.
  // Prefer ended_at-derived PT date when available: it reflects when the game *actually finished*,
  // sidestepping MLB's official-date quirks for suspended/resumed games.
  const effectiveDate = priorEndedAtIso
    ? new Date(priorEndedAtIso).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    : lastDateRaw;
  if (effectiveDate === yesterdayPT) return 'yesterday';
  const todayPT = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  if (effectiveDate === todayPT) return timesEarlierToday(todayMatchCount > 0 ? todayMatchCount : 1);
  return `on ${lastGameDate}`;
}

async function getPlayoffBreakdown(s1: number, s2: number, excludeGameId: number): Promise<PlayoffBreakdown> {
  const win = Math.max(s1, s2);
  const lose = Math.min(s1, s2);
  const result = await pool.query(`
    SELECT game_type, COUNT(*)::int AS count, MAX(date) AS last_date
    FROM gamelogs
    WHERE ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
      AND game_type IN ('W','L','D','F')
      AND game_id <> $3
      AND EXTRACT(YEAR FROM date) >= ${START_YEAR}
    GROUP BY game_type
  `, [win, lose, excludeGameId]);

  const empty = {
    total: 0, ws: 0, lcs: 0, ds: 0, wc: 0, last_date: null,
    last_game_type: null, last_year: null, last_home_team: null, last_visitor_team: null,
    last_home_score: null, last_visitor_score: null,
  };
  if (result.rows.length === 0) return empty;

  let ws = 0, lcs = 0, ds = 0, wc = 0, total = 0;
  for (const row of result.rows) {
    const c = row.count as number;
    total += c;
    if (row.game_type === 'W') ws = c;
    else if (row.game_type === 'L') lcs = c;
    else if (row.game_type === 'D') ds = c;
    else if (row.game_type === 'F') wc = c;
  }

  // Fetch the single most recent postseason occurrence for the "most recently
  // ... (team vs team)" clause. Same score/round/year filters as the count above.
  const recent = await pool.query(`
    SELECT date, game_type, home_team, visitor_team, home_score, visitor_score
    FROM gamelogs
    WHERE ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
      AND game_type IN ('W','L','D','F')
      AND game_id <> $3
      AND EXTRACT(YEAR FROM date) >= ${START_YEAR}
    ORDER BY date DESC, ended_at DESC NULLS LAST, game_id DESC
    LIMIT 1
  `, [win, lose, excludeGameId]);
  const r = recent.rows[0];
  return {
    total, ws, lcs, ds, wc,
    last_date: r ? new Date(r.date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) : null,
    last_game_type: r?.game_type ?? null,
    last_year: r ? new Date(r.date).getUTCFullYear() : null,
    last_home_team: r?.home_team ?? null,
    last_visitor_team: r?.visitor_team ?? null,
    last_home_score: r?.home_score ?? null,
    last_visitor_score: r?.visitor_score ?? null,
  };
}

async function getUniquePlayoffScoreCount(): Promise<number> {
  const result = await pool.query(`
    SELECT COUNT(DISTINCT CONCAT(GREATEST(home_score, visitor_score), '-', LEAST(home_score, visitor_score)))::int AS count
    FROM gamelogs WHERE game_type IN ('W', 'L', 'D', 'F') AND EXTRACT(YEAR FROM date) >= ${START_YEAR}
  `);
  return result.rows[0]?.count ?? 0;
}

// Games posted tonight aren't in gamelogs until the nightly refresh, so the
// "Nth unique score" ordinals above undercount when an earlier game tonight was
// itself a scorigami. Count distinct recently-posted score pairs that are still
// missing from gamelogs and bump the ordinal by that many. The 30h lookback is
// self-correcting: once the nightly refresh ingests a game, its pair is no
// longer "missing" and drops out of the count.
async function countPendingNewScorePairs(
  excludeGameId: number,
  playoffOnly: boolean,
  scheduleGames: { gamePk: number; gameType: string }[],
): Promise<number> {
  const { rows: data } = await pool.query(
    `SELECT game_id, score_snapshot FROM posted_updates
     WHERE post_type = 'Final' AND game_id <> $1 AND created_at >= $2`,
    [excludeGameId, new Date(Date.now() - 30 * 3600000).toISOString()]
  );
  if (!data.length) return 0;

  const pairs = new Set<string>();
  for (const p of data) {
    if (playoffOnly) {
      const sg = scheduleGames.find((s) => s.gamePk === Number(p.game_id));
      if (!sg || !['W', 'L', 'D', 'F'].includes(sg.gameType)) continue;
    }
    const [a, b] = String(p.score_snapshot ?? '').split('-').map(Number);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    pairs.add(`${Math.max(a, b)}-${Math.min(a, b)}`);
  }

  let pending = 0;
  for (const pair of pairs) {
    const [w, l] = pair.split('-').map(Number);
    const { rows: hit } = await pool.query(
      playoffOnly
        ? `SELECT 1 FROM gamelogs
           WHERE ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
             AND game_type IN ('W','L','D','F')
           LIMIT 1`
        : `SELECT 1 FROM gamelogs
           WHERE is_negro_league = false
             AND ((home_score = $1 AND visitor_score = $2) OR (home_score = $2 AND visitor_score = $1))
           LIMIT 1`,
      [w, l]
    );
    if (!hit.length) pending++;
  }
  return pending;
}

type RecentFinalPost = {
  score_snapshot: string | null;
  created_at: string;
  ended_at: string | null;
  game_id: number;
};

async function getRecentFinalPosts(excludeGameId: number): Promise<RecentFinalPost[]> {
  const { rows } = await pool.query(
    `SELECT score_snapshot, created_at, ended_at, game_id
     FROM posted_updates
     WHERE post_type = 'Final' AND game_id <> $1 AND created_at >= $2
     ORDER BY created_at DESC`,
    [excludeGameId, new Date(Date.now() - 30 * 3600000).toISOString()]
  );
  return rows.map((p) => ({
    score_snapshot: p.score_snapshot ?? null,
    created_at: asIso(p.created_at) ?? '',
    ended_at: asIso(p.ended_at),
    game_id: Number(p.game_id),
  }));
}

async function hasFinalPost(gameId: number): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM posted_updates WHERE game_id = $1 AND post_type = 'Final' LIMIT 1`,
    [gameId]
  );
  return rows.length > 0;
}



function formatNum(n: number): string {
  return n.toLocaleString('en-US');
}

function getOrdinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

async function postTweet(twitterClient: TwitterApi, postText: string): Promise<string | null> {
  if (process.env.ENABLE_POSTING === 'true') {
    const tweet = await twitterClient.v2.tweet(postText);
    return tweet.data.id;
  } else {
    console.log("WOULD TWEET:", postText);
    return null;
  }
}

// The tweet is already out by now, so losing this row means posting it again next
// tick. Retry before giving up. A failed tweet never gets here, so it stays
// unrecorded and retries next tick.
async function recordPost(sql: string, params: unknown[]): Promise<void> {
  const delaysMs = [1_000, 2_000, 4_000];
  for (let attempt = 0; ; attempt++) {
    try {
      await pool.query(sql, params);
      return;
    } catch (err) {
      const alreadySaved = (err as { code?: string }).code === '23505';
      // An attempt that lost its connection may still have saved the row.
      if (alreadySaved && attempt > 0) return;
      if (alreadySaved || attempt === delaysMs.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
    }
  }
}

// --- MAIN HANDLER ---

export async function GET(request: NextRequest): Promise<NextResponse> {
  const authHeader = request.headers.get('authorization');
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const twitterClient = new TwitterApi({
    appKey: process.env.X_APP_KEY!, appSecret: process.env.X_APP_SECRET!,
    accessToken: process.env.X_ACCESS_TOKEN!, accessSecret: process.env.X_ACCESS_SECRET!,
  });

  const res = await fetch('https://statsapi.mlb.com/api/v1/schedule/games/?sportId=1', { cache: 'no-store' });
  const scheduleData = await res.json();
  if (!scheduleData.dates || scheduleData.dates.length === 0) return NextResponse.json({ message: "No games" });

  type ScheduleGame = {
    gamePk: number;
    gameType: string;
    status: { codedGameState: string };
    teams: {
      away: { team: { id: number; name: string }; score: number };
      home: { team: { id: number; name: string }; score: number };
    };
  };
  // Reads only dates[0] (today's bucket). This LOOKS like a bug — a late West
  // Coast game finishing after midnight ET seems like it'd roll off "today" and
  // never post — but it isn't. The MLB schedule endpoint keeps a game on its
  // date's list until well past midnight ET: proven empirically by an 18-inning
  // World Series game (2025-10-27, TOR@LAD) that ended 2:50am ET and still posted
  // its Final. No realistic game runs later than that, so the game is always still
  // in dates[0] when it goes Final. A yesterday+today merge (like the ingest script
  // fetch_daily_gamelogs.py does) would be belt-and-suspenders, not a fix. Verified
  // Aug 2026: full season, zero missed Finals, including 41 games ending after 10pm PT.
  const scheduleGames: ScheduleGame[] = scheduleData.dates[0].games;

  // Filter to candidates first, then fetch ended_at for each, then sort by ended_at
  // ascending. This guarantees that if multiple games end inside the same cron window,
  // they post in the order they actually finished — so "less than five minutes ago"
  // is always relative to a strictly-earlier-ending game.
  const candidates = scheduleGames.filter((g) =>
    (g.status.codedGameState === 'F' || g.status.codedGameState === 'O') &&
    ['R', 'F', 'D', 'L', 'W'].includes(g.gameType)
  );
  const enriched = await Promise.all(
    candidates.map(async (g) => ({ g, snapshot: await fetchGameSnapshot(g.gamePk) }))
  );
  enriched.sort((a, b) => {
    const ta = a.snapshot.endedAt ? new Date(a.snapshot.endedAt).getTime() : Number.MAX_SAFE_INTEGER;
    const tb = b.snapshot.endedAt ? new Date(b.snapshot.endedAt).getTime() : Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  for (const { g, snapshot } of enriched) {
    try {
    const game_id = g.gamePk;
    const away_id = g.teams.away.team.id;
    const home_id = g.teams.home.team.id;

    // Trust the live feed over the schedule API. The schedule endpoint can
    // briefly mark a game Final with stale (regulation-end) scores during the
    // flip to extras — the live feed always has the truth. Skip until both
    // endpoints converge.
    if (snapshot.abstractGameState !== 'Final' || snapshot.awayScore === null || snapshot.homeScore === null) {
      continue;
    }
    const away_score = snapshot.awayScore;
    const home_score = snapshot.homeScore;
    const endedAt = snapshot.endedAt;
    const away_name = g.teams.away.team.name;
    const home_name = g.teams.home.team.name;

    // A failed dedup check must NOT look like "never posted" — that's how a
    // duplicate tweet happens. Skip this game and retry next tick (pool throw).
    if (await hasFinalPost(game_id)) continue;

    if (snapshot.impossibleWalkoff && endedAt) {
      const minutes = Math.floor((Date.now() - new Date(endedAt).getTime()) / 60_000);
      const score = `${away_name} ${away_score}, ${home_name} ${home_score}`;
      if (minutes * 60_000 < WALKOFF_HOLD_MS) {
        console.warn(`HOLDING game ${game_id} (${score}): walk-off by more than one run without a home run, ended ${minutes} min ago. Waiting for MLB to correct it.`);
        continue;
      }
      console.error(`HOLD EXPIRED for game ${game_id} (${score}): MLB never corrected it in ${minutes} min, posting as is.`);
    }

    const isPostseason = ['F', 'D', 'L', 'W'].includes(g.gameType);
    const winnerIsAway = away_score > home_score;

    const winnerName = winnerIsAway
      ? (TEAM_NAME_SHORTENER_MAP[away_name] || away_name.split(' ').pop())
      : (TEAM_NAME_SHORTENER_MAP[home_name] || home_name.split(' ').pop());
    const loserName = winnerIsAway
      ? (TEAM_NAME_SHORTENER_MAP[home_name] || home_name.split(' ').pop())
      : (TEAM_NAME_SHORTENER_MAP[away_name] || away_name.split(' ').pop());

    const hashtag = isPostseason ? '\n#Postseason' : '';
    const header = `FINAL: ${winnerName} ${Math.max(away_score, home_score)}, ${loserName} ${Math.min(away_score, home_score)}${hashtag}`;

    const [franchiseIdsAway, franchiseIdsHome, history, playoffBreakdown] = await Promise.all([
      getFranchiseTeamIds(away_id),
      getFranchiseTeamIds(home_id),
      getScoreHistory(away_score, home_score, game_id),
      isPostseason ? getPlayoffBreakdown(away_score, home_score, game_id) : Promise.resolve(null),
    ]);

    const isScorigami = history === null;
    let postText = "";

    if (isScorigami) {
      // 1. True Scorigami — verify over the direct Postgres connection before
      // posting. A dropped/failed REST query upstream must never survive this.
      const verify = await pool.query(
        `SELECT COUNT(*)::int AS n FROM gamelogs WHERE is_negro_league = false
           AND GREATEST(home_score, visitor_score) = $1 AND LEAST(home_score, visitor_score) = $2
           AND game_id <> $3`,
        [Math.max(away_score, home_score), Math.min(away_score, home_score), game_id]
      );
      const priorN = verify.rows[0]?.n ?? -1;
      if (priorN !== 0) {
        throw new Error(`Scorigami verification failed for ${away_score}-${home_score}: pg reports ${priorN} prior occurrences — skipping game`);
      }
      const [baseCount, pendingPairs] = await Promise.all([
        getUniqueScoreCount(),
        countPendingNewScorePairs(game_id, false, scheduleGames),
      ]);
      const newCount = baseCount + pendingPairs + 1;
      postText = `${header}\n\nThat's Scorigami! It's the ${getOrdinal(newCount)} unique final score in MLB history.`;
      revalidateTag('archive');

    } else if (await isModernEraScorigami(away_score, home_score, game_id)) {
      // 2. Modern Era Scorigami — first time this score has occurred since 1901.
      // Checked before Playoffigami: a score last seen pre-1901 that resurfaces
      // in a playoff game is a bigger story as "first since 18xx" than as a
      // playoff first. Winner-first ordering to match header convention.
      const homeWon = history.last_home_score > history.last_visitor_score;
      const lastWinner = homeWon ? history.last_home_team : history.last_visitor_team;
      const lastLoser  = homeWon ? history.last_visitor_team : history.last_home_team;
      const winnerCanonical = canonicalFranchise(lastWinner);
      const loserCanonical = canonicalFranchise(lastLoser);
      const winnerModern = winnerCanonical in TEAM_IGAMI_MAP;
      const loserModern = loserCanonical in TEAM_IGAMI_MAP;
      const winnerDisplay = winnerModern && loserModern ? displayAbbr(lastWinner) : lastWinner;
      const loserDisplay = winnerModern && loserModern ? displayAbbr(lastLoser) : lastLoser;
      const occurrencesPhrase = history.occurrences === 1 ? 'only once' : `only ${formatNum(history.occurrences)} times`;
      postText = `${header}\n\nThat's Modern Era Scorigami!\nIt's the first time this score has occurred in baseball's modern era.\n\nIt's happened ${occurrencesPhrase} in MLB history, most recently on ${history.last_game_date} (${winnerDisplay} vs. ${loserDisplay}).`;
      revalidateTag('archive');

    } else if (isPostseason && playoffBreakdown && playoffBreakdown.total === 0) {
      // 3. Playoffigami
      const [playoffCount, pendingPlayoffPairs] = await Promise.all([
        getUniquePlayoffScoreCount(),
        countPendingNewScorePairs(game_id, true, scheduleGames),
      ]);
      postText = `${header}\n\nThat's Playoffigami! It's the ${getOrdinal(playoffCount + pendingPlayoffPairs + 1)} unique final score in MLB playoff history.`;
      revalidateTag('archive');

    } else {
      // 4. Franchisigami or No Scorigami
      const [isAwayS, isHomeS] = await Promise.all([
        isFranchiseScorigami(franchiseIdsAway, away_score, home_score, game_id),
        isFranchiseScorigami(franchiseIdsHome, home_score, away_score, game_id),
      ]);

      // Same-day recency lookup applies to both branches: Franchisigami now also
      // surfaces "most recently …" using the same-PT-day prior + history record.
      const win = Math.max(away_score, home_score);
      const lose = Math.min(away_score, home_score);
      // Use PT dates so cron crossing midnight UTC during US evening doesn't
      // mis-bucket same-PT-day games.
      const yesterdayPT = new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
      // Look back 30h to catch any same-day prior posts regardless of UTC rollover.
      // Also pulls each prior post's ended_at so we can compute precise minute/second
      // recency rather than relying on cron-jittery created_at.
      const recentPosts = await getRecentFinalPosts(game_id);
      const todayPT = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
      const sameScoreToday = recentPosts.filter(p => {
        const scoreMatches =
          p.score_snapshot === `${win}-${lose}` ||
          p.score_snapshot === `${lose}-${win}` ||
          p.score_snapshot === `${away_score}-${home_score}` ||
          p.score_snapshot === `${home_score}-${away_score}`;
        if (!scoreMatches) return false;
        // Confirm the prior post actually happened today in PT — the 30h lookback
        // window catches yesterday too, so without this filter a same-score game
        // from yesterday would inflate today's count.
        const postPT = new Date(p.ended_at ?? p.created_at).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
        return postPT === todayPT;
      });
      // Re-sort by ended_at (when the game actually finished), not created_at
      // (when the cron posted). Those can drift apart when the MLB API lags on
      // flipping a game to Final — and we want sameScoreToday[0] to be the
      // truly most-recently-finished prior for both the recency clause and
      // the (TEAM vs. TEAM) context.
      sameScoreToday.sort((a, b) => {
        const ta = new Date(a.ended_at ?? a.created_at).getTime();
        const tb = new Date(b.ended_at ?? b.created_at).getTime();
        return tb - ta;
      });
      const todayMatchCount = sameScoreToday.length;
      const priorEndedAt = sameScoreToday[0]?.ended_at ?? history?.last_ended_at ?? null;
      const totalOccurrences = (history?.occurrences ?? 0) + todayMatchCount;
      const lastDateRaw = todayMatchCount > 0
        ? new Date(sameScoreToday[0].ended_at ?? sameScoreToday[0].created_at).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
        : (history?.last_game_date_raw?.slice(0, 10) ?? '');
      const mostRecently = formatRecency(priorEndedAt, endedAt, lastDateRaw, yesterdayPT, history?.last_game_date ?? '', todayMatchCount);
      // Doubleheader rematch: a prior same-score post today involves these same
      // two teams. Two teams only play twice on one day in a doubleheader, so this
      // is sufficient — no need to inspect the API's doubleHeader field.
      const isDoubleheaderRematch = sameScoreToday.some((p) => {
        const priorGame = scheduleGames.find((sg) => sg.gamePk === p.game_id);
        if (!priorGame) return false;
        const priorAwayId = priorGame.teams.away.team.id;
        const priorHomeId = priorGame.teams.home.team.id;
        return (priorAwayId === away_id && priorHomeId === home_id)
            || (priorAwayId === home_id && priorHomeId === away_id);
      });
      // Team context for the prior occurrence. Sources, in priority order:
      //   1. Doubleheader rematch — skip; the recency clause is already self-explanatory.
      //   2. Same-day prior — look up the prior game's teams in today's schedule.
      //   3. Older historical prior — use the names stored on the history row.
      // Use 3-letter abbreviations only when both teams are current MLB franchises
      // (TEAM_IGAMI_MAP doubles as the modern-team set). For matchups involving
      // historical teams (Brooklyn Bridegrooms, Cleveland Naps, etc.) the abbr
      // map has gaps, so fall back to full team names — clearer than guessing codes.
      // Winner-first ordering: matches the header ("White Sox 22, Royals 1")
      // and avoids the confusion of naming the loser first as the away team.
      const buildTeamContext = (winnerName: string, loserName: string): string => {
        const winnerCanonical = canonicalFranchise(winnerName);
        const loserCanonical = canonicalFranchise(loserName);
        const winnerModern = winnerCanonical in TEAM_IGAMI_MAP;
        const loserModern = loserCanonical in TEAM_IGAMI_MAP;
        const winnerDisplay = winnerModern && loserModern ? displayAbbr(winnerName) : winnerName;
        const loserDisplay = winnerModern && loserModern ? displayAbbr(loserName) : loserName;
        return ` (${winnerDisplay} vs. ${loserDisplay})`;
      };
      let teamContext = '';
      if (isDoubleheaderRematch) {
        // skip
      } else if (todayMatchCount > 0) {
        const priorGame = scheduleGames.find((sg) => sg.gamePk === sameScoreToday[0].game_id);
        if (priorGame) {
          // score_snapshot is `${away_score}-${home_score}` — decide winner from that.
          const [priorAwayStr, priorHomeStr] = (sameScoreToday[0].score_snapshot ?? '').split('-');
          const priorAwayScore = Number(priorAwayStr);
          const priorHomeScore = Number(priorHomeStr);
          const awayWon = priorAwayScore > priorHomeScore;
          const winner = awayWon ? priorGame.teams.away.team.name : priorGame.teams.home.team.name;
          const loser  = awayWon ? priorGame.teams.home.team.name : priorGame.teams.away.team.name;
          teamContext = buildTeamContext(winner, loser);
        }
      } else if (history) {
        const homeWon = history.last_home_score > history.last_visitor_score;
        const winner = homeWon ? history.last_home_team : history.last_visitor_team;
        const loser  = homeWon ? history.last_visitor_team : history.last_home_team;
        teamContext = buildTeamContext(winner, loser);
      }
      const recencyClause = isDoubleheaderRematch
        ? `, most recently when these same two teams played earlier today`
        : `, most recently ${mostRecently}`;

      if (totalOccurrences >= 1 && totalOccurrences <= 4) {
        // Socloseigami — the score has happened only a handful of times ever, so
        // this game is its 2nd-5th occurrence. Outranks Franchisigami (checked
        // first): a score this rare is a bigger story than a franchise-first.
        // totalOccurrences is the prior count (excludes tonight), so 1-4 priors
        // means this is the 2nd-5th time in history. Singular drops "most
        // recently" and uses "once before … on {date}".
        const rarityClause = totalOccurrences === 1
          ? `only once before in MLB history${isDoubleheaderRematch ? ', when these same two teams played earlier today' : `, ${mostRecently}`}`
          : `only ${formatNum(totalOccurrences)} other times in MLB history${recencyClause}`;
        postText = `${header}\n\nSocloseigami! This score has happened ${rarityClause}${teamContext}.`;
        revalidateTag('archive');
      } else if (isAwayS || isHomeS) {
        const onlyWord = totalOccurrences < 25 ? 'only ' : '';
        const occurrencesPhrase = totalOccurrences === 1
          ? 'only once'
          : `${onlyWord}${formatNum(totalOccurrences)} times`;
        const historyLine = history
          ? `\n\nIt's happened ${occurrencesPhrase} in MLB history${recencyClause}${teamContext}.`
          : '';

        const awayShort = TEAM_NAME_SHORTENER_MAP[away_name] || away_name.split(' ').pop();
        const homeShort = TEAM_NAME_SHORTENER_MAP[home_name] || home_name.split(' ').pop();

        let firstLine: string;
        let igamiLabel: string;
        if (isAwayS && isHomeS) {
          firstLine = `It's the first time either franchise has played a game with this score.`;
          igamiLabel = 'Franchisigami';
        } else {
          const teamShort = isAwayS ? awayShort : homeShort;
          const teamFull = isAwayS ? away_name : home_name;
          firstLine = `It's the first time the ${teamShort} have played a game with this score.`;
          igamiLabel = teamIgami(teamFull);
        }

        postText = `${header}\n\nThat's ${igamiLabel}!\n${firstLine}${historyLine}`;
      } else {
        const isRarigami = totalOccurrences < 100;
        if (isRarigami && history) {
          const rarePhrase = totalOccurrences === 1 ? 'only once' : `only ${formatNum(totalOccurrences)} times`;
          postText = `${header}\n\nRarigami. This score has happened ${rarePhrase} in MLB history${recencyClause}${teamContext}.`;
          revalidateTag('archive');
        } else if (isPostseason && playoffBreakdown && playoffBreakdown.total > 0) {
          // No playoffigami — a common score, framed in postseason terms rather
          // than all-time. (A postseason-first score would have hit Playoffigami
          // above, so total > 0 here means it has happened in October before.)
          const n = playoffBreakdown.total;
          const homeWon = (playoffBreakdown.last_home_score ?? 0) > (playoffBreakdown.last_visitor_score ?? 0);
          const winner = (homeWon ? playoffBreakdown.last_home_team : playoffBreakdown.last_visitor_team) ?? '';
          const loser  = (homeWon ? playoffBreakdown.last_visitor_team : playoffBreakdown.last_home_team) ?? '';
          // League-aware round name (NLDS/ALCS etc.), derived from that game's teams + year.
          const stage = playoffStageName(playoffBreakdown.last_game_type, winner, playoffBreakdown.last_year ?? 0);
          // Same convention as every other post: 3-letter codes when both are
          // current franchises, full names otherwise. Returns " (WIN vs. LOSE)".
          const teams = buildTeamContext(winner, loser);
          postText = n === 1
            ? `${header}\n\nNo playoffigami. This score has happened once before in the postseason, on ${playoffBreakdown.last_date} in ${stage}${teams}.`
            : `${header}\n\nNo playoffigami. This score has happened ${formatNum(n)} times in the postseason, most recently on ${playoffBreakdown.last_date} in ${stage}${teams}.`;
        } else {
          postText = `${header}\n\nNo scorigami. This score has happened ${formatNum(totalOccurrences)} times in MLB history${recencyClause}${teamContext}.`;
        }
      }
    }

    const tweetId = await postTweet(twitterClient, postText);

    try {
      await recordPost(
        `INSERT INTO posted_updates (game_id, post_type, details, score_snapshot, tweet_id, ended_at)
         VALUES ($1, 'Final', 'Final Score', $2, $3, $4)`,
        [game_id, `${away_score}-${home_score}`, tweetId, endedAt]
      );
    } catch (insertErr) {
      // Tweet is already out; losing this row means a duplicate next tick.
      console.error(`CRITICAL: posted_updates insert failed for game ${game_id} (tweet ${tweetId}): ${insertErr instanceof Error ? insertErr.message : insertErr}`);
    }

    // Bust per-team yearly caches only for the teams that actually played, plus
    // the ALL view (team_id=0). The 'scorigami' tag handles the aggregated blobs
    // that contain all teams in one cached payload.
    revalidateTag(`team-${away_id}`);
    revalidateTag(`team-${home_id}`);
    revalidateTag('team-0');
    revalidateTag('scorigami');
    } catch (err) {
      console.error(`Error processing game ${g.gamePk}:`, err);
    }
  }

  // --- In-progress Score Updates: scorigami probability for blowouts ---
  // Trigger: live game, one team at 20+ runs or 30+ combined, 4th inning
  // through the TOP of the 9th. Top 9 only posts if the home team isn't
  // leading — a leading home team never bats again, so the odds are dead.
  // At most one post per game per inning, only when the score changed
  // since the last update, and never more than 3 per game.
  const meetsScoreTrigger = (away: number, home: number) =>
    away >= 20 || home >= 20 || away + home >= 30;
  const liveCandidates = scheduleGames.filter((g) =>
    g.status.codedGameState === 'I' &&
    ['R', 'F', 'D', 'L', 'W'].includes(g.gameType) &&
    meetsScoreTrigger(g.teams.away.score ?? 0, g.teams.home.score ?? 0)
  );

  for (const g of liveCandidates) {
    try {
      const snapshot = await fetchGameSnapshot(g.gamePk);
      const { inning, inningState, inningOrdinal, awayScore, homeScore, state } = snapshot;
      if (inning === null || awayScore === null || homeScore === null || !inningState || !state) continue;
      const inWindow =
        inning >= 4 &&
        (inning <= 8 ||
          (inning === 9 &&
            inningState.toLowerCase().startsWith('top') &&
            homeScore <= awayScore));
      if (!inWindow) continue;
      if (!meetsScoreTrigger(awayScore, homeScore)) continue;

      const details = `In-Progress Update - Inning ${inning}`;
      const { rows: priorUpdates } = await pool.query(
        `SELECT details FROM posted_updates WHERE game_id = $1 AND post_type = 'Score_Update'`,
        [g.gamePk]
      );
      if (priorUpdates.length >= 3) continue;
      if (priorUpdates.some((p) => p.details === details)) continue;

      const scoreSnapshot = `${awayScore}-${homeScore}`;
      const { rows: lastUpdate } = await pool.query(
        `SELECT score_snapshot, prob_snapshot FROM posted_updates
         WHERE game_id = $1 AND post_type = 'Score_Update'
         ORDER BY created_at DESC LIMIT 1`,
        [g.gamePk]
      );
      if (lastUpdate[0]?.score_snapshot === scoreSnapshot) continue;
      const lastProbs = (lastUpdate[0]?.prob_snapshot ?? null) as { s: number; f: number } | null;

      // Score-pair history, fetched in three bulk queries. Scores only go up,
      // so candidate finals live in a bounded rectangle above the current score.
      const K = 25;
      const winCur = Math.max(awayScore, homeScore);
      const loseCur = Math.min(awayScore, homeScore);
      const [everRes, awayIds, homeIds] = await Promise.all([
        pool.query(`
          SELECT DISTINCT GREATEST(home_score, visitor_score) AS w, LEAST(home_score, visitor_score) AS l
          FROM gamelogs
          WHERE is_negro_league = false
            AND GREATEST(home_score, visitor_score) BETWEEN $1 AND $2
            AND LEAST(home_score, visitor_score) BETWEEN $3 AND $4
        `, [winCur, winCur + K, loseCur, loseCur + K]),
        getFranchiseTeamIds(g.teams.away.team.id),
        getFranchiseTeamIds(g.teams.home.team.id),
      ]);
      const franchisePairsSql = `
        SELECT DISTINCT GREATEST(home_score, visitor_score) AS w, LEAST(home_score, visitor_score) AS l
        FROM gamelogs WHERE home_team_id = ANY($1) OR visitor_team_id = ANY($1)
      `;
      const [awayRes, homeRes] = await Promise.all([
        pool.query(franchisePairsSql, [awayIds]),
        pool.query(franchisePairsSql, [homeIds]),
      ]);
      const toSet = (rows: { w: number; l: number }[]) => new Set(rows.map((r) => `${r.w}-${r.l}`));

      const prob = liveOdds(state, toSet(everRes.rows), toSet(awayRes.rows), toSet(homeRes.rows));

      // No reachable scorigami at all (e.g. a leading home team frozen on a
      // score whose every continuation has happened) — the story is over.
      if (!prob.mostLikelyScorigami) continue;

      const scorigamiPct = prob.scorigami * 100;
      const franchisePct = prob.franchisigami * 100;

      // Repost only when the odds meaningfully improved on the last update:
      // Scorigami at least 1.5x higher (and up ≥0.05 points), or
      // Franchisigami up ≥10 points. Flat or falling odds — e.g. the score
      // drifting from 20-1 to 20-6, or plain time decay — stay silent.
      if (lastProbs) {
        const scorigamiJump =
          scorigamiPct >= lastProbs.s * 1.5 && scorigamiPct >= lastProbs.s + 0.05;
        const franchiseJump = franchisePct >= lastProbs.f + 10;
        if (!scorigamiJump && !franchiseJump) continue;
      }

      const awayAbbr = displayAbbr(g.teams.away.team.name);
      const homeAbbr = displayAbbr(g.teams.home.team.name);
      // Leader first, matching the Final post convention (ties: away first).
      const awayLeadsOrTied = awayScore >= homeScore;
      const scoreLine = awayLeadsOrTied
        ? `${awayAbbr} ${awayScore} - ${homeScore} ${homeAbbr}`
        : `${homeAbbr} ${homeScore} - ${awayScore} ${awayAbbr}`;
      const stateWord = inningState.toLowerCase().startsWith('mid') ? 'Mid' : inningState;
      const inningLine = `${stateWord} ${inningOrdinal ?? inning}`;

      const fStr = formatPct(prob.franchisigami);
      const sStr = formatPct(prob.scorigami);
      const sentence = `This game has ${articleForPct(sStr)} ${sStr} chance of ending in Scorigami and ${articleForPct(fStr)} ${fStr} chance of ending in Franchisigami.`;

      let postText = `Score Update\n${scoreLine}\n${inningLine}\n\n${sentence}`;
      if (prob.mostLikelyScorigami) {
        const m = prob.mostLikelyScorigami;
        postText += `\nMost likely Scorigami: ${m.win}-${m.lose} (${formatPct(m.probability)})`;
      }

      const tweetId = await postTweet(twitterClient, postText);
      await recordPost(
        `INSERT INTO posted_updates (game_id, post_type, details, score_snapshot, prob_snapshot, tweet_id)
         VALUES ($1, 'Score_Update', $2, $3, $4::jsonb, $5)`,
        [g.gamePk, details, scoreSnapshot, JSON.stringify({ s: scorigamiPct, f: franchisePct }), tweetId]
      );
    } catch (err) {
      console.error(`Error processing live game ${g.gamePk}:`, err);
    }
  }

  return NextResponse.json({ success: true });
}
