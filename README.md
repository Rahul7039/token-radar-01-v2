# token-radar-01-v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Rahul7039/token-radar-01-v2/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Rahul7039/token-radar-01-v2/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that prices all 289 pre-token protocols in the snapshot with a fitted, term-tested value model, peer launch odds (Brier 0.2008, AUC 0.7564), 200-refit bootstrap rank ranges, a full 758-protocol ledger and costed farm plans.

The board is built, not asserted. Implied value = TVL × a category multiple: each category's median market-cap-to-TVL multiple among its token-bearing peers, winsorised to [0.01×, 5×] in log space and shrunk (K = 4) toward an OLS log-log size curve fitted on the 128 protocols that already trade a token (ln mcap = 6.9646 + 0.5223 × ln TVL). Six candidate terms — momentum, track record, chain breadth, a bridge pass-through, size-curve curvature, and raw momentum as a control — are fitted one at a time and kept only if each passes both a 2-fold held-out test and a time-ordered walk-forward test; on this snapshot only size-curve curvature earns its place, and the five rejected terms are printed as rejected in the dashboard's Model & Validation tab, with their betas and test deltas.

Launch odds come from each protocol's nearest peers (leave-one-out Brier 0.2008 against a 0.2476 base-rate score, AUC 0.7564; the neighbourhood size and category bonus were chosen from a small grid by that same leave-one-out score). Every row carries a P25–P75 implied-value range and rank range from 200 bootstrap refits, the eight peers behind its odds, a per-category context, and a six-step farm plan costed step by step — net dollars per hour after gas and fees, with a Farm / Marginal / Skip verdict that the dashboard recomputes live from drop-share and horizon sliders. A ledger tab accounts for all 758 protocols: 289 ranked, 416 set aside with a token already live, 53 set aside as exchange or versioned records, each with its reason. A self-check strip at the top of the dashboard recomputes the board from its own data — ranks, ordering, watchlist coverage 40/40, total implied value and an FNV-1a checksum — and shows it matching.

The program is a single dependency-free Node program (`main.ts` + `lib/model.ts`, with the vendored make.fun board library under `vendor/`). It reads the snapshot, writes `board.json` and `data.js`, copies `dashboard/` and `screenshots/`, and finishes with `dossier.json`. Two runs on the same snapshot produce byte-identical output.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ggys4frk&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
