import type { Metadata } from "next";
import { preload } from "react-dom";
import ScorigamiPage from "@/components/scorigami-page";
import { staticDataUrl } from "@/lib/static-data.mjs";
import { closestGames } from "@/lib/closest-games";
import { allTimeTotals } from "@/lib/unique-scores";

export const metadata: Metadata = {
  title: "MLB Scorigami | Every Final Score in Baseball History",
  description:
    "Interactive heatmap of every unique final score in MLB history since 1871. See which scores have never happened, filter by team or era, and explore box scores.",
  alternates: { canonical: "https://mlbscorigami.com" },
  openGraph: {
    title: "MLB Scorigami | Every Final Score in Baseball History",
    description:
      "Interactive heatmap of every unique final score in MLB history since 1871. See which scores have never happened, filter by team or era, and explore box scores.",
    url: "https://mlbscorigami.com",
    images: [{ url: "/og.png?v=4", width: 1200, height: 630, alt: "MLB Scorigami heatmap" }],
  },
};

export default function Home() {
  preload(staticDataUrl("ALL", "traditional")!, { as: "fetch", crossOrigin: "anonymous" });
  return (
    <>
      <h1 className="sr-only">
        MLB Scorigami: every unique final score in Major League Baseball history
      </h1>
      <ScorigamiPage variant="classic" allTimeTotals={allTimeTotals()} closest={closestGames()} />
    </>
  );
}
