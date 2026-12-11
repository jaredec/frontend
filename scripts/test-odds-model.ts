// The site's simulation (lib/scorigami-odds.ts) must match the Python one the
// model was trained and backtested with. Fixtures come from train-odds-model.py.
//   npx jiti scripts/test-odds-model.ts
import fixtures from "./odds-model-fixtures.json";
import { finalScores, simulateFinal } from "../lib/scorigami-odds";

let failed = 0;
for (const { state, top } of fixtures as { state: number[]; top: number[][] }[]) {
  const [away, home, inning, half] = state;
  const finals = finalScores(simulateFinal({ away, home, inning, half: half === 0 ? "top" : "bottom" }));
  finals.sort((x, y) => y.p - x.p);
  const ours = finals.slice(0, 3).map((f) => [f.away, f.home, Number(f.p.toFixed(6))]);
  const ok = top.every(([a, h, p], i) => ours[i][0] === a && ours[i][1] === h && Math.abs(ours[i][2] - p) < 2e-5);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${away}-${home} ${half === 0 ? "top" : "bot"} ${inning}: python ${JSON.stringify(top)} site ${JSON.stringify(ours)}`);
}
if (failed) {
  console.error(`${failed} fixture(s) differ`);
  process.exit(1);
}
