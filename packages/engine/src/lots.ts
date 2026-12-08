import type { Fill, Lot } from './types.js';

const EPSILON = 1e-9;

/** What one fill did to the book: which lots it closed, and the lot it opened with any remainder. */
export interface Allocation {
  fill: Fill;
  closed: { lotId: string; qty: number }[];
  opened?: string;
}

/**
 * FIFO lot matching per account and contract. A fill first closes the oldest lots in the
 * opposite direction; whatever is left opens a new lot. Open lots are kept, never dropped.
 */
export class LotBook {
  readonly lots: Lot[] = [];
  readonly allocations: Allocation[] = [];
  private readonly open = new Map<string, Lot[]>();

  apply(fill: Fill): Allocation {
    const bookKey = `${fill.account}|${fill.instrument.key}`;
    const queue = this.open.get(bookKey) ?? [];
    this.open.set(bookKey, queue);

    const closing = fill.side === 'buy' ? 'short' : 'long';
    const multiplier = fill.instrument.multiplier;
    const allocation: Allocation = { fill, closed: [] };
    let remaining = fill.qty;

    while (remaining > EPSILON && queue.length && queue[0]!.direction === closing) {
      const lot = queue[0]!;
      const qty = Math.min(remaining, lot.openQty);
      const perUnit = lot.direction === 'long' ? fill.price - lot.openPrice : lot.openPrice - fill.price;
      lot.closes.push({ fillId: fill.id, time: fill.time, qty, price: fill.price, kind: fill.kind, pnl: perUnit * qty * multiplier });
      lot.openQty -= qty;
      remaining -= qty;
      allocation.closed.push({ lotId: lot.id, qty });
      if (lot.openQty <= EPSILON) {
        lot.openQty = 0;
        queue.shift();
      }
    }

    if (remaining > EPSILON) {
      const lot: Lot = {
        id: `lot:${fill.id}`,
        account: fill.account,
        instrument: fill.instrument,
        direction: fill.side === 'buy' ? 'long' : 'short',
        qty: remaining,
        openQty: remaining,
        openFillId: fill.id,
        openTime: fill.time,
        openPrice: fill.price,
        closes: [],
      };
      queue.push(lot);
      this.lots.push(lot);
      allocation.opened = lot.id;
    }

    this.allocations.push(allocation);
    return allocation;
  }

  openLots(): Lot[] {
    return [...this.open.values()].flat();
  }
}
