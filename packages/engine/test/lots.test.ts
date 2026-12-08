import { describe, expect, it } from 'vitest';
import { LotBook } from '@thetakeeper/engine';
import { fill, usOption } from './helpers.js';

const put = usOption('IWM', '2026-03-20', 'put', 200);

describe('LotBook FIFO', () => {
  it('closes the oldest lot first and applies the multiplier', () => {
    const book = new LotBook();
    book.apply(fill(put, 'sell', 1, 2.0, '2026-01-02T10:00:00-05:00'));
    book.apply(fill(put, 'sell', 1, 3.0, '2026-01-03T10:00:00-05:00'));
    const close = book.apply(fill(put, 'buy', 1, 1.0, '2026-01-04T10:00:00-05:00'));

    const [first, second] = book.lots;
    expect(close.closed).toEqual([{ lotId: first!.id, qty: 1 }]);
    expect(first!.closes[0]!.pnl).toBeCloseTo(100); // (2 - 1) * 1 * 100
    expect(second!.openQty).toBe(1);
  });

  it('splits a close across lots on partial fills', () => {
    const book = new LotBook();
    book.apply(fill(put, 'sell', 2, 2.0, '2026-01-02T10:00:00-05:00'));
    book.apply(fill(put, 'sell', 3, 2.5, '2026-01-02T10:00:01-05:00'));
    book.apply(fill(put, 'buy', 4, 1.0, '2026-01-05T10:00:00-05:00'));

    const pnl = book.lots.flatMap((l) => l.closes).reduce((s, c) => s + c.pnl, 0);
    expect(pnl).toBeCloseTo(2 * 1.0 * 100 + 2 * 1.5 * 100);
    expect(book.openLots().map((l) => l.openQty)).toEqual([1]);
  });

  it('keeps open lots and flips direction when a fill overshoots', () => {
    const book = new LotBook();
    book.apply(fill(put, 'buy', 1, 1.0, '2026-01-02T10:00:00-05:00'));
    const flip = book.apply(fill(put, 'sell', 3, 1.5, '2026-01-03T10:00:00-05:00'));

    expect(flip.closed).toHaveLength(1);
    expect(flip.opened).toBeDefined();
    const open = book.openLots();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ direction: 'short', openQty: 2, openPrice: 1.5 });
  });
});
