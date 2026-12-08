import type { Fill, Instrument, Side } from '@thetakeeper/engine';

/** A US equity option: quantity in contracts, multiplier 100, USD. */
export function usOption(underlying: string, expiry: string, right: 'call' | 'put', strike: number): Instrument {
  return {
    key: `${underlying} ${expiry} ${strike}${right[0]!.toUpperCase()}`,
    symbol: `${underlying} ${expiry} ${strike}${right[0]!.toUpperCase()}`,
    underlying,
    kind: 'option',
    right,
    strike,
    expiry,
    expiresAt: `${expiry}T16:00:00-05:00`,
    multiplier: 100,
    currency: 'USD',
    exchange: 'US',
    settlement: 'physical',
  };
}

let seq = 0;
export function fill(instrument: Instrument, side: Side, qty: number, price: number, time: string, orderId?: string): Fill {
  seq += 1;
  const result: Fill = {
    id: `t${seq}`,
    broker: 'test',
    account: 'a',
    time,
    instrument,
    side,
    qty,
    price,
    fees: 0,
    kind: 'trade',
  };
  if (orderId) result.orderId = orderId;
  return result;
}
