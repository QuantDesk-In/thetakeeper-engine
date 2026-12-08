import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runEngine } from '@thetakeeper/engine';
import { loadFills, report } from '../src/report.js';

/**
 * Runs against real broker exports kept outside the repo (never committed).
 * Point THETAKEEPER_PRIVATE_FIXTURES at the folder, or keep it next to the repo as ../private-fixtures.
 * Skipped when the folder is missing, so CI stays green.
 */
const dir =
  process.env.THETAKEEPER_PRIVATE_FIXTURES ?? fileURLToPath(new URL('../../../../private-fixtures', import.meta.url));
const tradebooks = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => /^tradebook-.*\.csv$/i.test(f))
      .map((f) => join(dir, f))
  : [];

describe.skipIf(tradebooks.length === 0)('private Zerodha tradebooks', () => {
  const asOf = new Date().toISOString();
  const loaded = tradebooks.length ? loadFills(tradebooks) : { fills: [], errors: [], brokers: new Set<string>() };
  const result = runEngine(loaded.fills, { asOf });

  it('reads every row', () => {
    expect(loaded.errors).toEqual([]);
  });

  it('accounts for every unit: net traded quantity equals what is still open', () => {
    const traded = new Map<string, number>();
    for (const f of result.fills) {
      const key = `${f.account}|${f.instrument.key}`;
      traded.set(key, (traded.get(key) ?? 0) + (f.side === 'buy' ? f.qty : -f.qty));
    }
    const open = new Map<string, number>();
    for (const lot of result.lots) {
      const key = `${lot.account}|${lot.instrument.key}`;
      open.set(key, (open.get(key) ?? 0) + (lot.direction === 'long' ? lot.openQty : -lot.openQty));
    }
    for (const [key, qty] of traded) expect(open.get(key) ?? 0, key).toBeCloseTo(qty, 6);
  });

  it('closes or reports every expired leg', () => {
    const unresolved = new Set(result.unresolvedExpiries.flatMap((u) => u.lotIds));
    for (const lot of result.lots) {
      const expired = lot.instrument.expiresAt && Date.parse(lot.instrument.expiresAt) <= Date.parse(asOf);
      if (expired && lot.openQty > 0) expect(unresolved.has(lot.id), lot.instrument.symbol).toBe(true);
    }
  });

  it('puts every lot in exactly one position', () => {
    const owned = result.positions.flatMap((p) => p.lotIds);
    expect(new Set(owned).size).toBe(owned.length);
    expect(owned.length).toBe(result.lots.length);
  });

  it('renders the report', () => {
    expect(report(tradebooks, { asOf })).toContain('Realized P&L by underlying');
  });
});
