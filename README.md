# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/sansanf2/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/sansanf2/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that ranks pre-token protocols by implied value from a sealed DefiLlama snapshot, with a farm plan for each protocol and a static dashboard to decide what to farm next.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=e54mjndd&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>

## Model (radar-2)

Implied value is the entry's own claim, computed only from the snapshot's figures. No protocol name is special-cased, and no token price is invented.

```
comparable = trimmed median(mcap_usd / tvl_usd) over live-token protocols
             in this snapshot (category != CEX, ratio in [0.01, 5])
             — this snapshot: 0.2515
base       = tvl_usd x comparable
growth     = clamp(change_7d, -60, 120) per cent
growthMult = 1 + (growth / 100) x 0.5
maturity   = 0.6 + 0.4 x sqrt(min(age_days, 1095) / 1095)
             age_days unknown: 365; staying power shows early
chainMult  = 1 + 0.01 x min(max(chains - 1, 0), 5)
implied    = max(1, round(base x growthMult x maturity x chainMult))
```

Per-category multiples were checked and rejected: most watchlist categories have 0–2 live comparables in this snapshot, so a per-category median would be one outlier, not a market.

The board covers all 40 watchlist protocols plus 186 pre-token protocols below the $50M floor, by TVL (226 rows). Live-token protocols are set aside with their market caps shown, never mixed into the ranking.

## Farm plans

Each row carries 8 steps (20–600 characters each), derived from the protocol's category, chains, TVL, age and 7-day change: a primary action, a second qualifying action, a weekly action, a hold period, a risk check, a claim-safety step, and a farm log / exit plan, with a cost and a time for each step.

## Dashboard

`dashboard/` is a static page with no network requests. It shows the ranked board, a Top 10 view, a detail view for each protocol (score breakdown and farm plan), and filters by search, category, chain, TVL and 7-day change, plus a live-token tab.

## Output

`main.ts` writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to `/output` (or `$MAKEFUN_OUTPUT_DIR`).

Implied value is a model, not a price, and not a prediction of whether or when a token launches.
