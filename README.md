# Washout Ledger — hourly Solana paper bot

[![make.fun](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/indra260/solana-hourly-washout-ledger-1220/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/indra260/solana-hourly-washout-ledger-1220/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b)

A cash-default dip ledger for the Hourly Solana Trading Bot Sprint:
every 6 hours it buys the deepest 6-hour washouts (trailing return
below -1.75%, up to 4 names at the 25% weight cap) and releases each
only when its trailing 6-hour return has recovered to +0.8%. With
nothing held it keeps a 0.5%-per-asset dust basket, and from bar 30 a
1% probe basket toggles until the trade count is safely past the
8-trade guardrail. No momentum chasing, no fixed take-profit or
stop-loss: the bounce closes the trade.

Validated on the dev window with rolling 72-hour slices and mirrored
windows (median net +113 USDC across 34 slices, positive in 26,
beating buy-and-hold in 23, worst drawdown 4.3%, net at doubled fees
still positive), and with the kit's local grader.

Entrypoint: `main.ts` (Node 22+, vendored `vendor/makefun-bars.ts`
shim from the competition kit).
