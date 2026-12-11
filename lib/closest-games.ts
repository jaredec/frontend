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

/** The latest season's closest calls plus every year on file, read at build time. */
export function closestGames(): ClosestData | null {
  try {
    const years: number[] = JSON.parse(readFileSync(path.join(DIR, "years.json"), "utf8"));
    const year = years[0];
    const games: ClosestGame[] = JSON.parse(readFileSync(path.join(DIR, `${year}.json`), "utf8"));
    return { years, year, games };
  } catch {
    return null;
  }
}
