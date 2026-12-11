"""Train the in-game scorigami odds model.

Learns, from Retrosheet line scores, how many runs a team scores in one
half-inning given the inning, whether it's the home team, and the score
margin (multinomial logistic regression). The rest of a game is then
simulated half-inning by half-inning, with walk-offs, the skipped bottom of
the 9th, and ghost-runner extra innings, to get a distribution over final
scores. P(scorigami) is the probability mass on finals that have never
happened.

Writes lib/odds-model.json (lookup table read by lib/scorigami-odds.ts) and
prints a backtest against the old fixed-rate Poisson model on held-out seasons.

    pip3 install --user scikit-learn numpy psycopg2-binary
    python3 scripts/train-odds-model.py
"""
import csv
import json
import math
import re
from collections import Counter
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression

ROOT = Path(__file__).resolve().parent.parent
GAMELOG_DIR = ROOT.parent / "data" / "regular-season"
OUT = ROOT / "lib" / "odds-model.json"

# 2020-21 are skipped: a 60-game season and seven-inning doubleheaders.
# Extra innings only train on 2022+, the ghost-runner era.
TRAIN_YEARS = [2015, 2016, 2017, 2018, 2019, 2022, 2023, 2024, 2025]
TEST_YEARS = [2024, 2025]
GHOST_RUNNER_FROM = 2022

MAX_CLASS = 10          # runs label is capped: class 10 means "10 or more"
MAX_RUNS = 20           # the 10+ class is spread over 10..20 geometrically
TAIL_RATIO = 0.5        # P(k+1)/P(k) above 10 runs, from the observed 8-10 run tail
DIFF_RANGE = 15         # table covers batting-team margins -15..+15
INNING_CATS = 10        # innings 1-9, then 10 = any extra inning
MAX_SCORE = 70


def parse_line(s):
    return [None if t == "x" else int(t.strip("()")) for t in re.findall(r"\(\d+\)|x|\d", s)]


def load_games(years):
    games = []
    for y in years:
        for r in csv.reader(open(GAMELOG_DIR / f"gl{y}.txt", encoding="latin-1")):
            v, h = parse_line(r[19]), parse_line(r[20])
            if len(v) < 9:  # rain-shortened
                continue
            games.append({"year": y, "v": v, "h": h, "vs": int(r[9]), "hs": int(r[10])})
    return games


def diff_bucket(d):
    if d <= -7: return 0
    if d <= -5: return 1
    if d <= -3: return 2
    if d >= 7: return 10
    if d >= 5: return 9
    if d >= 3: return 8
    return d + 5  # -2..2 -> 3..7


N_BUCKETS = 11


def features(inning_cat, home, diff):
    """inning one-hot (10) + home flag + margin bucket (11) + margin bucket in innings 7+ (11)."""
    x = np.zeros(INNING_CATS + 1 + 2 * N_BUCKETS)
    x[inning_cat - 1] = 1
    x[INNING_CATS] = home
    b = diff_bucket(diff)
    x[INNING_CATS + 1 + b] = 1
    if inning_cat >= 7:
        x[INNING_CATS + 1 + N_BUCKETS + b] = 1
    return x


def half_innings(games):
    """(inning_cat, home, margin, runs) for every complete half-inning.

    Bottom halves from the 9th on are skipped: they stop the moment the home
    team takes the lead, so their run totals are cut short. The model covers
    them by extrapolating the home-team effect learned in innings 1-8.
    """
    rows = []
    walkoffs = Counter()
    for g in games:
        v, h = g["v"], g["h"]
        a = hh = 0
        for i in range(len(v)):
            inning = i + 1
            extra = inning >= 10
            if v[i] is not None:
                if not extra or g["year"] >= GHOST_RUNNER_FROM:
                    rows.append((min(inning, 10), 0, a - hh, v[i]))
                a += v[i]
            if i < len(h) and h[i] is not None:
                if inning >= 9:
                    if i == len(h) - 1 and g["hs"] > g["vs"] and hh < a:
                        walkoffs[min(g["hs"] - g["vs"], 4)] += 1
                else:
                    rows.append((inning, 1, hh - a, h[i]))
                hh += h[i]
    return rows, walkoffs


def fit(games):
    rows, walkoffs = half_innings(games)
    X = np.array([features(c, s, d) for c, s, d, _ in rows])
    y = np.array([min(r, MAX_CLASS) for *_, r in rows])
    clf = LogisticRegression(max_iter=3000, C=1.0)
    clf.fit(X, y)

    table = np.zeros((INNING_CATS, 2, 2 * DIFF_RANGE + 1, MAX_RUNS + 1))
    tail = np.array([TAIL_RATIO ** k for k in range(MAX_RUNS - MAX_CLASS + 1)])
    tail /= tail.sum()
    for c in range(1, INNING_CATS + 1):
        for s in (0, 1):
            Xg = np.array([features(c, s, d) for d in range(-DIFF_RANGE, DIFF_RANGE + 1)])
            P = clf.predict_proba(Xg)
            full = np.zeros((P.shape[0], MAX_RUNS + 1))
            full[:, :MAX_CLASS] = P[:, :MAX_CLASS]
            full[:, MAX_CLASS:] = P[:, [MAX_CLASS]] * tail
            table[c - 1, s] = full
    wo_total = sum(walkoffs.values())
    walkoff = [walkoffs[m] / wo_total for m in range(1, 5)]
    return table, walkoff, len(rows)


A_IDX = np.arange(MAX_SCORE)[:, None]
H_IDX = np.arange(MAX_SCORE)[None, :]


def half_weights(table, inning, home):
    """[away, home, runs]: run distribution for the batting team at every score."""
    margin = (H_IDX - A_IDX) if home else (A_IDX - H_IDX)
    idx = np.clip(margin, -DIFF_RANGE, DIFF_RANGE) + DIFF_RANGE
    return table[min(inning, 10) - 1, home][idx]


def simulate(table, walkoff, away, home, inning, half):
    """Final-score distribution [away, home] from the start of (inning, half). half 0 = top, 1 = bottom.

    Scores past MAX_SCORE are dropped; their probability is negligible.
    """
    M = MAX_SCORE
    final = np.zeros((M, M))
    if half == 1 and inning >= 9 and home > away:
        final[away, home] = 1
        return final
    state = np.zeros((M, M))
    state[away, home] = 1
    rows = np.arange(M)
    while inning <= 30 and state.sum() > 1e-10:
        W = half_weights(table, inning, half)
        nxt = np.zeros((M, M))
        for r in range(W.shape[2]):
            contrib = state * W[:, :, r]
            if half == 0:
                nxt[r:, :] += contrib[: M - r, :]
            elif inning < 9:
                nxt[:, r:] += contrib[:, : M - r]
            else:
                lead = H_IDX + r - A_IDX  # home's lead after r runs
                stay = np.where(lead <= 0, contrib, 0)
                nxt[:, r:] += stay[:, : M - r]
                for k in range(1, len(walkoff) + 1):
                    mask = (lead == k) if k < len(walkoff) else (lead >= k)
                    by_away = np.where(mask, contrib, 0).sum(axis=1)
                    if not by_away.any():
                        continue
                    w = walkoff[:k]
                    tot = sum(w)
                    for m, wq in enumerate(w, start=1):
                        ok = rows + m < M
                        final[rows[ok], rows[ok] + m] += by_away[ok] * wq / tot
        if inning >= 9:
            done = (H_IDX > A_IDX) if half == 0 else (H_IDX != A_IDX)
            final += np.where(done, nxt, 0)
            nxt = np.where(done, 0, nxt)
        state = nxt
        if half == 0:
            half = 1
        else:
            half, inning = 0, inning + 1
    s = final.sum()
    return final / s if s > 0 else final


def poisson_baseline(away, home, inning):
    """The old model (lib/scorigami-probability.ts) from the start of an inning."""
    rest = max(0, 9 - (inning - 1))
    la = rest * 0.55
    lh = max(0, rest - (1 if home > away else 0)) * 0.55
    pa = np.array([math.exp(-la) * la ** k / math.factorial(k) for k in range(26)])
    ph = np.array([math.exp(-lh) * lh ** k / math.factorial(k) for k in range(26)])
    final = np.zeros((MAX_SCORE, MAX_SCORE))
    for da in range(26):
        for dh in range(26):
            a, h = away + da, home + dh
            if a != h and a < MAX_SCORE and h < MAX_SCORE:
                final[a, h] += pa[da] * ph[dh]
    return final / final.sum()


def inning_start_states(g):
    """(inning, away, home) at the start of each inning 1-9, plus the final."""
    a = h = 0
    states = []
    for i in range(9):
        states.append((i + 1, a, h))
        a += g["v"][i] or 0
        if i < len(g["h"]):
            h += g["h"][i] or 0
    return states


def db_pair_counts(before):
    import psycopg2
    env = {}
    for line in (ROOT / ".env.local").read_text().splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, _, v = line.partition("=")
            env[k.strip()] = v.strip().strip('"').strip("'")
    conn = psycopg2.connect(env["DATABASE_URL"])
    cur = conn.cursor()
    cur.execute(
        """SELECT GREATEST(home_score, visitor_score), LEAST(home_score, visitor_score), COUNT(*)
           FROM gamelogs WHERE is_negro_league = false AND date < %s GROUP BY 1, 2""",
        (before,),
    )
    counts = {(w, l): n for w, l, n in cur.fetchall()}
    cur.execute(
        """SELECT date, GREATEST(home_score, visitor_score), LEAST(home_score, visitor_score)
           FROM gamelogs WHERE is_negro_league = false AND date >= %s AND game_type = 'R'
           ORDER BY date""",
        (before,),
    )
    later = cur.fetchall()
    conn.close()
    return counts, later


def pair_mask(counts, max_count):
    """Mask over final[away, home]: True where the score has happened at most max_count times."""
    m = np.zeros((MAX_SCORE, MAX_SCORE), dtype=bool)
    for a in range(MAX_SCORE):
        for h in range(MAX_SCORE):
            if a != h and counts.get((max(a, h), min(a, h)), 0) <= max_count:
                m[a, h] = True
    return m


def backtest():
    train = load_games([y for y in TRAIN_YEARS if y not in TEST_YEARS])
    test = load_games(TEST_YEARS)
    table, walkoff, n = fit(train)
    print(f"Backtest: trained on {n:,} half-innings, testing on {len(test):,} games from {TEST_YEARS}")

    counts, _ = db_pair_counts(f"{TEST_YEARS[0]}-01-01")
    rare = pair_mask(counts, 99)

    cache = {}
    def dists(inning, a, h):
        k = (inning, a, h)
        if k not in cache:
            cache[k] = (simulate(table, walkoff, a, h, inning, 0), poisson_baseline(a, h, inning))
        return cache[k]

    ll = {"new": Counter(), "old": Counter()}
    nstates = Counter()
    rare_pred = {"new": 0.0, "old": 0.0}
    rare_brier = {"new": 0.0, "old": 0.0}
    rare_actual = 0
    rare_n = 0
    for g in test:
        fa, fh = g["vs"], g["hs"]
        is_rare = bool(rare[fa, fh])
        for inning, a, h in inning_start_states(g):
            new, old = dists(inning, a, h)
            ll["new"][inning] += -math.log(max(new[fa, fh], 1e-12))
            ll["old"][inning] += -math.log(max(old[fa, fh], 1e-12))
            nstates[inning] += 1
            pn, po = float(new[rare].sum()), float(old[rare].sum())
            rare_pred["new"] += pn
            rare_pred["old"] += po
            rare_brier["new"] += (pn - is_rare) ** 2
            rare_brier["old"] += (po - is_rare) ** 2
            rare_actual += is_rare
            rare_n += 1

    print("\nLog loss of the actual final score (lower is better), from the start of each inning:")
    print("  inning   new model   old model")
    for i in sorted(nstates):
        print(f"  {i:>6}   {ll['new'][i] / nstates[i]:9.3f}   {ll['old'][i] / nstates[i]:9.3f}")
    tot_new = sum(ll["new"].values()) / sum(nstates.values())
    tot_old = sum(ll["old"].values()) / sum(nstates.values())
    print(f"  {'all':>6}   {tot_new:9.3f}   {tot_old:9.3f}")
    print(f"  On average the new model gives the actual final {math.exp(tot_old - tot_new):.2f}x the probability the old one did.")

    print("\nRare finals (score seen fewer than 100 times before the test seasons), all inning-start states:")
    print(f"  actual:            {rare_actual / rare_n * 100:.2f}% of states")
    print(f"  new model expects: {rare_pred['new'] / rare_n * 100:.2f}%   Brier {rare_brier['new'] / rare_n:.5f}")
    print(f"  old model expects: {rare_pred['old'] / rare_n * 100:.2f}%   Brier {rare_brier['old'] / rare_n:.5f}")

    return {
        "testSeasons": TEST_YEARS,
        "testGames": len(test),
        "logLossNew": round(tot_new, 3),
        "logLossOld": round(tot_old, 3),
        "likelihoodRatio": round(math.exp(tot_old - tot_new), 2),
        "rareActualPct": round(rare_actual / rare_n * 100, 2),
        "rareNewPct": round(rare_pred["new"] / rare_n * 100, 2),
        "rareOldPct": round(rare_pred["old"] / rare_n * 100, 2),
    }


def scorigami_check(table, walkoff):
    """Expected vs actual scorigamis per season since 2022, using pregame odds."""
    counts, later = db_pair_counts("2022-01-01")
    pregame = simulate(table, walkoff, 0, 0, 1, 0)
    pre_old = poisson_baseline(0, 0, 1)
    seen = {k for k, n in counts.items() if n > 0}
    print("\nScorigamis per season (regular season, pregame odds summed over every game):")
    print("  season   actual   new expects   old expects")
    by_year = {}
    mask = pair_mask({k: 1 for k in seen}, 0)
    for d, w, l in later:
        y = d.year
        e = by_year.setdefault(y, [0, 0.0, 0.0])
        e[1] += float(pregame[mask].sum())
        e[2] += float(pre_old[mask].sum())
        if (w, l) not in seen:
            e[0] += 1
            seen.add((w, l))
            for a, h in ((w, l), (l, w)):
                if a < MAX_SCORE and h < MAX_SCORE:
                    mask[a, h] = False
    for y, (act, en, eo) in sorted(by_year.items()):
        print(f"  {y}     {act:>4}   {en:11.2f}   {eo:11.2f}")
    return {str(y): {"actual": v[0], "expected": round(v[1], 2)} for y, v in sorted(by_year.items())}


def main():
    metrics = backtest()
    table, walkoff, n = fit(load_games(TRAIN_YEARS))
    seasons = scorigami_check(table, walkoff)
    pre = simulate(table, walkoff, 0, 0, 1, 0)
    print(f"\nFinal model: {n:,} half-innings from {TRAIN_YEARS[0]}-{TRAIN_YEARS[-1]} (no 2020-21)")
    print(f"Walk-off margins 1-4: {[round(w, 3) for w in walkoff]}")
    print(f"Pregame expected runs per team: away {sum(a * pre[a].sum() for a in range(MAX_SCORE)):.2f}, "
          f"home {sum(h * pre[:, h].sum() for h in range(MAX_SCORE)):.2f}")

    OUT.write_text(json.dumps({
        "version": 1,
        "trainedOn": f"{n} half-innings, {TRAIN_YEARS[0]}-{TRAIN_YEARS[-1]} regular seasons (excluding 2020-21)",
        "maxRuns": MAX_RUNS,
        "diffRange": DIFF_RANGE,
        "inningCats": INNING_CATS,
        "walkoffMargins": [round(w, 5) for w in walkoff],
        # table[inning 1-10][home 0/1][batting-team margin + diffRange][runs 0..maxRuns]
        "table": [[[[round(float(p), 7) for p in row] for row in side] for side in inn] for inn in table],
        "backtest": metrics,
        "seasons": seasons,
    }, separators=(",", ":")) + "\n")
    print(f"Wrote {OUT.relative_to(ROOT)}")

    fixtures = []
    for a, h, inning, half in [(0, 0, 1, 0), (3, 2, 5, 0), (12, 1, 7, 0), (4, 5, 9, 1), (20, 2, 8, 1), (6, 6, 10, 0)]:
        f = simulate(table, walkoff, a, h, inning, half)
        top = sorted(((float(f[i, j]), i, j) for i in range(MAX_SCORE) for j in range(MAX_SCORE) if f[i, j] > 0), reverse=True)[:3]
        fixtures.append({"state": [a, h, inning, half], "top": [[i, j, round(p, 6)] for p, i, j in top]})
    (ROOT / "scripts" / "odds-model-fixtures.json").write_text(json.dumps(fixtures, indent=1) + "\n")


if __name__ == "__main__":
    main()
