import type { ExpiryWarning, Fill, Lot, SettlementPrice, UnresolvedExpiry } from './types.js';

export interface ExpiryResult {
  fills: Fill[];
  unresolved: UnresolvedExpiry[];
  warnings: ExpiryWarning[];
}

export function settlementKey(underlying: string, expiry: string): string {
  return `${underlying}|${expiry}`;
}

/**
 * Closes legs still open after their contract expired, for brokers that write no row at expiry.
 * Options close at intrinsic value against the final settlement price (0 when out of the money),
 * futures at the settlement price. Without a settlement price we cannot tell ITM from OTM,
 * so the leg stays open and is reported instead of guessed.
 *
 * An ITM option with a known deliverable also opens that position at the settlement price,
 * so a later trade in the deliverable closes it instead of looking like a new position.
 */
export function synthesizeExpiries(openLots: Lot[], asOf: string, settlements: SettlementPrice[]): ExpiryResult {
  const asOfMs = Date.parse(asOf);
  if (Number.isNaN(asOfMs)) throw new Error(`asOf is not a valid ISO time: "${asOf}"`);
  const prices = new Map(settlements.map((s) => [settlementKey(s.underlying, s.expiry), s.price]));

  const byContract = new Map<string, Lot[]>();
  for (const lot of openLots) {
    const { expiresAt } = lot.instrument;
    if (!expiresAt || Date.parse(expiresAt) > asOfMs) continue;
    const key = `${lot.account}|${lot.instrument.key}`;
    byContract.set(key, [...(byContract.get(key) ?? []), lot]);
  }

  const result: ExpiryResult = { fills: [], unresolved: [], warnings: [] };
  for (const lots of byContract.values()) {
    const { instrument, account, direction } = lots[0]!;
    const settle = prices.get(settlementKey(instrument.underlying, instrument.expiry!));
    const qty = lots.reduce((sum, lot) => sum + lot.openQty, 0);
    if (settle === undefined) {
      result.unresolved.push({
        account,
        lotIds: lots.map((lot) => lot.id),
        instrument,
        direction,
        qty,
        reason: 'missing-settlement-price',
      });
      continue;
    }

    let price = settle;
    if (instrument.kind === 'option') {
      const strike = instrument.strike!;
      price = Math.max(0, instrument.right === 'call' ? settle - strike : strike - settle);
      if (price > 0 && instrument.settlement !== 'cash') {
        if (instrument.deliverable) {
          // Long call or short put ends long the deliverable; short call or long put ends short.
          const endsLong = (instrument.right === 'call') === (direction === 'long');
          result.fills.push({
            id: `assignment:${account}:${instrument.key}`,
            broker: 'engine',
            account,
            time: instrument.expiresAt!,
            instrument: instrument.deliverable,
            side: endsLong ? 'buy' : 'sell',
            qty,
            price: settle,
            fees: 0,
            kind: 'assignment',
          });
        } else {
          for (const lot of lots) {
            result.warnings.push({
              lotId: lot.id,
              instrument,
              message: `ITM at expiry (settle ${settle}) and physically settled at the strike. Closed here at intrinsic ${price}; the delivered position is not tracked.`,
            });
          }
        }
      }
    }

    result.fills.unshift({
      id: `expiry:${account}:${instrument.key}`,
      broker: 'engine',
      account,
      time: instrument.expiresAt!,
      instrument,
      side: direction === 'long' ? 'sell' : 'buy',
      qty,
      price,
      fees: 0,
      kind: 'expiration',
    });
  }
  return result;
}
