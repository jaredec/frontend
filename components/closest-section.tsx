"use client";

import { useEffect, useRef, useState } from "react";
import * as Select from "@radix-ui/react-select";
import { ChevronDown } from "lucide-react";
import { CHART_FLOOR, Sparkline } from "@/components/sparkline";
import TeamLogo from "@/components/team-logo";
import type { ClosestData, ClosestGame } from "@/lib/closest-games";

// Hidden in production until launch: set NEXT_PUBLIC_SHOW_ODDS_LINK=true in
// Vercel (or delete this check) to show it to everyone.
export const SHOW_CLOSEST =
  process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_SHOW_ODDS_LINK === "true";

// Same card as the FAQ dropdowns below (v2-about.tsx), and the filter bar's select.
const CARD = "rounded-[12px] border border-[var(--control-line)] bg-[var(--surface)]";
const TRIGGER =
  "group flex items-center gap-1.5 h-8 rounded-[10px] border border-[var(--control-line)] bg-[var(--surface)] pl-3 pr-2 text-[14px] font-medium text-[var(--ink)] shadow-[var(--shadow-soft)] hover:border-[var(--control-line-hover)] data-[state=open]:border-[var(--control-line-hover)] focus:outline-none focus-visible:border-[var(--team-accent)] focus-visible:ring-[3px] focus-visible:ring-[color-mix(in_srgb,var(--team-accent)_28%,transparent)]";
const MENU =
  "animate-fade z-[99] max-h-72 overflow-y-auto rounded-[12px] border border-[var(--control-line)] bg-[var(--surface)] p-1 text-[var(--ink)] shadow-[var(--shadow-pop)]";
const ITEM =
  "cursor-pointer select-none rounded-[8px] px-2 py-1.5 text-[14px] tabular-nums outline-none text-[var(--ink)] data-[highlighted]:bg-[var(--hl)] data-[highlighted]:text-[var(--hl-fg)]";

const SHOWN = 4;

const seasons = new Map<number, Promise<ClosestGame[]>>();
function loadSeason(year: number): Promise<ClosestGame[]> {
  let p = seasons.get(year);
  if (!p) {
    p = fetch(`/scorigami-data/closest/${year}.json`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => seasons.delete(year));
    seasons.set(year, p);
  }
  return p;
}

function shortDate(d: string): string {
  return new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function Team({ team, bold }: { team: ClosestGame["away"]; bold: boolean }) {
  return (
    <div className="flex items-center gap-1.5 h-5 min-w-0">
      <TeamLogo code={team.code} className="h-4 w-4 object-contain flex-none" />
      <span className="text-[14px] w-9" style={{ fontWeight: bold ? 700 : 500 }}>{team.code || team.name}</span>
      <span className="text-[14px] tabular-nums" style={{ fontWeight: bold ? 700 : 500 }}>{team.score}</span>
    </div>
  );
}

function GameCard({ g }: { g: ClosestGame }) {
  return (
    <div className={`${CARD} px-3 py-2.5`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Team team={g.away} bold={g.away.score > g.home.score} />
          <Team team={g.home} bold={g.home.score > g.away.score} />
        </div>
        <span className="flex-none h-5 flex items-center text-[12.5px] text-[var(--ink-2)]">{shortDate(g.date)}</span>
      </div>
      <Sparkline
        points={g.timeline}
        scaleMax={Math.max(CHART_FLOOR, g.peak)}
        awayCode={g.away.code || g.away.name}
        homeCode={g.home.code || g.home.name}
        scorigami={g.scorigami}
      />
    </div>
  );
}

/** Each season's games that came closest to a scorigami, under the grid. */
export default function ClosestSection({ data, className = "" }: { data: ClosestData; className?: string }) {
  const [year, setYear] = useState(data.year);
  const [shown, setShown] = useState({ year: data.year, games: data.games });
  const reqYear = useRef(data.year);
  const shownYear = useRef(data.year);

  useEffect(() => {
    if (!seasons.has(data.year)) seasons.set(data.year, Promise.resolve(data.games));
  }, [data]);

  const pick = (value: string) => {
    const y = Number(value);
    reqYear.current = y;
    setYear(y);
    loadSeason(y)
      .then((games) => {
        if (reqYear.current !== y) return;
        shownYear.current = y;
        setShown((cur) => (y === cur.year ? cur : { year: y, games }));
      })
      .catch(() => {
        if (reqYear.current !== y) return;
        reqYear.current = shownYear.current;
        setYear(shownYear.current);
      });
  };

  return (
    <section
      aria-label="Closest to Scorigami"
      className={`${className} mt-8 sm:mt-10 text-[var(--ink)]`}
      style={{ fontFamily: "var(--v2-ui-font), system-ui, sans-serif" }}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-[16px] sm:text-[17px] font-semibold leading-[1.35]">Closest to Scorigami</h2>
        <Select.Root value={String(year)} onValueChange={pick}>
          <Select.Trigger aria-label="Season" className={TRIGGER}>
            <Select.Value />
            <Select.Icon>
              <ChevronDown className="size-3.5 text-[var(--team-ink)] transition-transform group-data-[state=open]:rotate-180" />
            </Select.Icon>
          </Select.Trigger>
          <Select.Portal>
            <Select.Content position="popper" sideOffset={4} align="end" className={`${MENU} min-w-[var(--radix-select-trigger-width)]`} style={{ fontFamily: "var(--v2-ui-font), system-ui, sans-serif" }}>
              <Select.Viewport>
                {data.years.map((y) => (
                  <Select.Item key={y} value={String(y)} className={ITEM} onPointerEnter={() => loadSeason(y)}>
                    <Select.ItemText>{y}</Select.ItemText>
                  </Select.Item>
                ))}
              </Select.Viewport>
            </Select.Content>
          </Select.Portal>
        </Select.Root>
      </div>
      <div
        className={`grid grid-cols-2 gap-2 items-start transition-opacity duration-150 ${year === shown.year ? "" : "opacity-50"}`}
      >
        {shown.games.slice(0, SHOWN).map((g) => <GameCard key={g.gamePk} g={g} />)}
      </div>
    </section>
  );
}
