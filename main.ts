// Hourly Solana bot (Dec 22): momentum rank across the universe.
// Each bar, rank symbols by 12-bar return; hold the top names that are
// above their 24-bar mean, drop anything that falls out of the top half
// or loses 10% from cost. Deterministic, long only, paper capital.
import { BPS, runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const LOOK = 12, MEAN = 24, SLIP = 100; // rank on 12 bars, gate on the 24-bar mean
const hist = new Map<string, number[]>();

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      fresh.add(bar.symbol);
      const h = hist.get(bar.symbol) ?? [];
      h.push(Number(bar.c));
      if (h.length > MEAN + 2) h.shift();
      hist.set(bar.symbol, h);
    }
    if (state.warmingUp) return [];
    const scored = state.hello.symbols
      .map(({ symbol }) => {
        const h = hist.get(symbol) ?? [];
        if (h.length < MEAN) return { symbol, score: -Infinity, above: false };
        const ret = h[h.length - 1] / h[h.length - 1 - LOOK] - 1;
        const mean = h.slice(-MEAN).reduce((a, x) => a + x, 0) / MEAN;
        return { symbol, score: ret, above: h[h.length - 1] > mean };
      })
      .sort((a, b) => b.score - a.score);
    const topHalf = new Set(scored.slice(0, Math.ceil(scored.length / 2)).map((x) => x.symbol));
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (!held || !fresh.has(symbol)) continue;
      const value = state.value(symbol, held.qty);
      if (!topHalf.has(symbol) || value * 100n <= held.cost * 90n) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIP });
      }
    }
    const slots = Math.min(state.hello.symbols.length, caps.max_open_positions);
    const stake = state.equity / BigInt(Math.max(1, slots));
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = slots - state.positions.size + sells.length;
    let cash = state.cash;
    const buys: BuyInput[] = [];
    for (const { symbol, score, above } of scored) {
      if (room <= 0) break;
      if (!fresh.has(symbol) || state.positions.has(symbol)) continue;
      if (!(score > 0.01 && above)) continue;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice >= BigInt(fees.min_notional_quote_units) && slice > 0n) {
        buys.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: SLIP });
        cash -= slice; room--;
      }
    }
    return [...sells, ...buys].slice(0, caps.max_orders_per_bar);
  },
});
