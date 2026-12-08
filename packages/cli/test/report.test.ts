import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { report } from '../src/report.js';

const fixture = fileURLToPath(new URL('../../../fixtures/zerodha/synthetic-tradebook.csv', import.meta.url));
const asOf = '2026-02-01T00:00:00+05:30';

describe('report', () => {
  it('lists unresolved expiries when no settlement prices are given', () => {
    const text = report([fixture], { asOf });
    expect(text).toContain('17 fills, 0 expiries closed by the engine');
    expect(text).toContain('before charges');
    expect(text).toMatch(/NIFTY2610825000PE\s+2026-01-08\s+short\s+75\s+NIFTY,2026-01-08,<price>/);
  });

  it('closes expiries from a settlement file and prints chains and totals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'thetakeeper-'));
    const prices = join(dir, 'settlements.csv');
    writeFileSync(prices, 'underlying,expiry,price\nNIFTY,2026-01-08,25100\nBANKNIFTY,2026-01-27,49500\n');
    const text = report([fixture], { asOf, settlementsPath: prices, contracts: true });

    expect(text).toMatch(/NIFTY\s+short strangle → short call\s+closed\s+2026-01-05\s+2026-01-08\s+9,000.00 INR/);
    expect(text).toMatch(/INFY\s+short strangle\s+-400 INFY26JAN1300PE @15.00\s+-400 INFY26JAN1500CE @20.00/);
    expect(text).toMatch(/CRUDEOIL\s+2,000.00 INR/);
    expect(text).toContain('Total INR: 3,500.00 INR');
    expect(text).toMatch(/BANKNIFTY26JAN50000PE\s+30\s+0\s+-3,000.00 INR/);
  });
});
