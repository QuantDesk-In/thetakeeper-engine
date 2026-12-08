import type { Leg, StrategyName } from './types.js';

/** Names the strategy from leg shapes. Anything outside the known shapes is "custom". */
export function classify(input: Leg[]): StrategyName {
  const legs = mergeLegs(input);
  if (legs.length === 0) return 'custom';
  if (new Set(legs.map((l) => l.instrument.underlying)).size > 1) return 'custom';

  if (legs.length === 1) {
    const { instrument, direction } = legs[0]!;
    if (instrument.kind === 'equity') return direction === 'long' ? 'long stock' : 'short stock';
    if (instrument.kind === 'future') return direction === 'long' ? 'long future' : 'short future';
    return `${direction} ${instrument.right}` as StrategyName;
  }

  const allOptions = legs.every((l) => l.instrument.kind === 'option' && l.instrument.strike !== undefined);
  const sameExpiry = new Set(legs.map((l) => l.instrument.expiry)).size === 1;
  const sameQty = new Set(legs.map((l) => l.qty)).size === 1;
  if (!allOptions || !sameExpiry || !sameQty) return 'custom';

  const strike = (l: Leg) => l.instrument.strike!;
  const puts = legs.filter((l) => l.instrument.right === 'put');
  const calls = legs.filter((l) => l.instrument.right === 'call');

  if (legs.length === 2) {
    const [a, b] = legs as [Leg, Leg];
    if (puts.length === 1 && calls.length === 1 && a.direction === b.direction) {
      const put = puts[0]!;
      const call = calls[0]!;
      if (strike(put) === strike(call)) return a.direction === 'short' ? 'short straddle' : 'long straddle';
      if (strike(put) < strike(call)) return a.direction === 'short' ? 'short strangle' : 'long strangle';
      return 'custom';
    }
    if (a.direction !== b.direction && a.instrument.right === b.instrument.right) {
      const short = a.direction === 'short' ? a : b;
      const long = a.direction === 'short' ? b : a;
      if (a.instrument.right === 'put') return strike(short) > strike(long) ? 'bull put spread' : 'bear put spread';
      return strike(short) < strike(long) ? 'bear call spread' : 'bull call spread';
    }
    return 'custom';
  }

  if (legs.length === 4 && puts.length === 2 && calls.length === 2) {
    const shortPut = puts.find((l) => l.direction === 'short');
    const longPut = puts.find((l) => l.direction === 'long');
    const shortCall = calls.find((l) => l.direction === 'short');
    const longCall = calls.find((l) => l.direction === 'long');
    if (
      shortPut &&
      longPut &&
      shortCall &&
      longCall &&
      strike(longPut) < strike(shortPut) &&
      strike(shortPut) <= strike(shortCall) &&
      strike(shortCall) < strike(longCall)
    ) {
      return strike(shortPut) === strike(shortCall) ? 'iron fly' : 'iron condor';
    }
  }
  return 'custom';
}

/** Nets legs on the same contract, so two partial fills count as one leg. */
export function mergeLegs(legs: Leg[]): Leg[] {
  const byKey = new Map<string, { instrument: Leg['instrument']; signed: number; cost: number; gross: number }>();
  for (const leg of legs) {
    const sign = leg.direction === 'long' ? 1 : -1;
    const entry = byKey.get(leg.instrument.key) ?? { instrument: leg.instrument, signed: 0, cost: 0, gross: 0 };
    entry.signed += sign * leg.qty;
    entry.cost += leg.price * leg.qty;
    entry.gross += leg.qty;
    byKey.set(leg.instrument.key, entry);
  }
  const merged: Leg[] = [];
  for (const { instrument, signed, cost, gross } of byKey.values()) {
    if (Math.abs(signed) < 1e-9) continue;
    merged.push({ instrument, direction: signed > 0 ? 'long' : 'short', qty: Math.abs(signed), price: cost / gross });
  }
  return merged.sort((a, b) => a.instrument.key.localeCompare(b.instrument.key));
}
