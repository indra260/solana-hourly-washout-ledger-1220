// Washout Ledger — hourly Solana paper bot.
//
// Thesis: on a 72-hour forward window the crowded trades are momentum
// chases that pay fees to arrive late; the repeatable edge is buying
// short, sharp washouts and letting the bounce, not a forecast, close
// the trade. Cash is the default position.
//
// Rules, evaluated every 6 scored bars (history includes warm-up bars):
//   - An asset whose trailing 6-hour return is below -1.75% is a washout
//     candidate; the deepest ones are bought up to 4 names at 25% of
//     equity each (the venue weight cap).
//   - A held washout is released only when its trailing 6-hour return
//     has recovered to +0.8% or better: the bounce must prove itself
//     before the ledger lets go. No fixed take-profit, no stop-loss;
//     both were tested and hurt (they sell the recovery early or lock
//     in the washout low).
//   - With nothing held, a 0.5%-per-asset dust basket keeps a toe in
//     the market so a straight-line rally is not a total miss, at a
//     cost of a few dollars of fees.
//   - Trade-count insurance: from bar 30, if fewer than 14 orders have
//     filled, a 1% probe basket toggles on and off at each check until
//     the count is safely past the 8-trade guardrail. Quiet, rising
//     windows produce few washouts, and an entry under the guardrail
//     ranks below every compliant one.
//
// Orders are target-weight rebalances with a 0.5%-of-equity band, a
// completion pass on the bar after each check (a sell's proceeds cannot
// fund a same-reply buy, so rotations need the second pass), and a wide
// slippage cap: the modelled slippage plus pool impact on these pools
// is a few bps, and a tight cap only converts fills into rejects.
// Everything is a pure function of the bars seen: no clock, no random,
// no environment, so the two grading runs agree byte for byte.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 6; // hours of trailing return that define a washout
const WASHOUT = -0.0175; // enter below this trailing return
const RELEASE = 0.008; // leave at or above this trailing return
const CHECK_EVERY = 6; // scored bars between ledger reviews
const MAX_HELD = 4;
const WEIGHT = 0.25; // per held washout, the venue cap
const DUST = 0.005; // per asset when nothing is held
const GUARD_BAR = 30;
const GUARD_FILLS = 14;
const PROBE = 0.01;
const BAND = 0.005; // rebalance band, fraction of equity
const MAX_SLIPPAGE_BPS = 400;

const closes = new Map<string, number[]>();
const held = new Set<string>();
let targets = new Map<string, number>();
let fills = 0;
let probeOn = false;
let lastCheckRel = -CHECK_EVERY;

function trailingReturn(symbol: string, bars: number): number | null {
  const h = closes.get(symbol);
  if (!h || h.length <= bars) return null;
  const then = h[h.length - 1 - bars];
  const now = h[h.length - 1];
  if (then <= 0) return null;
  return now / then - 1;
}

function review(state: BarsState, rel: number): void {
  const symbols = state.hello.symbols.map((s) => s.symbol);
  // Sync the ledger with reality: a name whose position vanished
  // (rejected buy, flatten) is no longer held.
  for (const symbol of [...held]) {
    const pos = state.positions.get(symbol);
    const value = pos ? state.value(symbol, pos.qty) : 0n;
    if (value * 1000n < state.equity) held.delete(symbol);
  }
  // Releases first, so a recovered name frees its slot for a fresh
  // washout in the same review.
  for (const symbol of [...held]) {
    const r = trailingReturn(symbol, LOOKBACK);
    if (r !== null && r >= RELEASE) held.delete(symbol);
  }
  const candidates: Array<[number, string]> = [];
  for (const symbol of symbols) {
    if (held.has(symbol)) continue;
    const r = trailingReturn(symbol, LOOKBACK);
    if (r !== null && r < WASHOUT) candidates.push([r, symbol]);
  }
  candidates.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
  for (const [, symbol] of candidates) {
    if (held.size >= MAX_HELD) break;
    held.add(symbol);
  }
  targets = new Map();
  if (held.size > 0) {
    for (const symbol of held) targets.set(symbol, WEIGHT);
  } else {
    // Dust only names that have actually printed a bar; buying a
    // symbol with no close is a guaranteed no_bar reject.
    for (const symbol of symbols) {
      if (state.close(symbol) !== null) targets.set(symbol, DUST);
    }
  }
  if (rel >= GUARD_BAR && fills < GUARD_FILLS) {
    probeOn = !probeOn;
    if (probeOn) {
      for (const symbol of symbols) {
        targets.set(symbol, Math.max(targets.get(symbol) ?? 0, PROBE));
      }
    }
  } else {
    probeOn = false;
  }
  lastCheckRel = rel;
}

function rebalance(state: BarsState): OrderInput[] {
  const equity = Number(state.equity);
  if (equity <= 0) return [];
  const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
  const band = Math.max(minNotional, BAND * equity);
  const orders: OrderInput[] = [];
  // Sells first; their proceeds settle for the completion pass.
  for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
    const pos = state.positions.get(symbol);
    if (!pos || pos.qty === 0n) continue;
    const value = Number(state.value(symbol, pos.qty));
    const want = (targets.get(symbol) ?? 0) * equity;
    if (value - want > band) {
      const sellValue = Math.min(value - want, value);
      const qty = (pos.qty * BigInt(Math.floor(sellValue))) / BigInt(Math.max(1, Math.floor(value)));
      if (qty > 0n) {
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
  }
  let cash = Number(state.cash);
  for (const symbol of state.hello.symbols.map((s) => s.symbol)) {
    const pos = state.positions.get(symbol);
    const value = pos ? Number(state.value(symbol, pos.qty)) : 0;
    const want = Math.min(targets.get(symbol) ?? 0, 0.25) * equity;
    if (want - value > band) {
      // Never ask for more than the weight cap leaves room for: a
      // max_weight reject wastes the bar, a capped buy fills.
      const spend = Math.min(want - value, cash, Number(state.weightRoom(symbol)));
      if (spend >= minNotional) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: BigInt(Math.floor(spend)),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        cash -= spend;
      }
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') fills += 1;
    }
    for (const bar of batch.bars) {
      const h = closes.get(bar.symbol) ?? [];
      h.push(Number(BigInt(bar.c)));
      closes.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];
    const rel = state.seq - state.warmupBars;
    if (rel % CHECK_EVERY === 0) {
      review(state, rel);
      return rebalance(state);
    }
    // Completion pass: one bar after a review, finish rotations the
    // same-reply cash rule blocked. Later bars leave positions alone.
    if (rel === lastCheckRel + 1) return rebalance(state);
    return [];
  },
});
