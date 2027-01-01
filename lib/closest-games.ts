import { readFileSync } from "node:fs";
import path from "node:path";
import type { TimelinePoint } from "@/lib/odds-live";

/** A game that came close to a scorigami, from scripts/build-closest.ts. */
export type ClosestGame = {
  gamePk: number;
  date: string;
  /** Highest scorigami odds at any point in the game. */
  peak: number;
  /** The game ended in a scorigami. */
  scorigami?: true;
  away: { code: string; name: string; score: number };
  home: { code: string; name: string; score: number };
  timeline: TimelinePoint[];
};

export type ClosestData = { years: number[]; year: number; games: ClosestGame[] };

const DIR = path.join(process.cwd(), "public/scorigami-data/closest");
// How many cards components/closest-section.tsx shows.
const FULL = 4;

/**
 * The latest season with enough games to fill the section, plus every year on
 * file, read at build time. A new season takes over by itself once it has enough.
 */
export function closestGames(): ClosestData | null {
  try {
    const years: number[] = JSON.parse(readFileSync(path.join(DIR, "years.json"), "utf8"));
    for (const year of years) {
      const games: ClosestGame[] = JSON.parse(readFileSync(path.join(DIR, `${year}.json`), "utf8"));
      if (games.length >= FULL) return { years, year, games };
    }
    return null;
  } catch {
    return null;
  }
}
