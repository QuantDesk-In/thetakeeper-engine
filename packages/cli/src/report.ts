import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  isZerodhaTradebook,
  mergeLegs,
  parseCsv,
  parseZerodhaTradebook,
  runEngine,
  type EngineResult,
  type Fill,
  type SettlementPrice,
  type ZerodhaRowError,
} from '@thetakeeper/engine';

export interface ReportOptions {
  asOf: string;
  settlementsPath?: string;
  /** Show P&L per contract as well as per underlying. */
  contracts?: boolean;
}

export interface LoadedFills {
  fills: Fill[];
  errors: (ZerodhaRowError & { file: string })[];
  brokers: Set<string>;
}

export function loadFills(paths: string[]): LoadedFills {
  const loaded: LoadedFills = { fills: [], errors: [], brokers: new Set() };
  for (const path of paths) {
    const csv = readFileSync(path, 'utf8');
    if (!isZerodhaTradebook(csv)) throw new Error(`${path}: not a recognised broker export`);
    // Console names files tradebook-<client id>-<segment>.csv; one client id is one account.
    const account = /^tradebook-([A-Z0-9]+)-/i.exec(basename(path))?.[1] ?? 'zerodha';
    const { fills, errors } = parseZerodhaTradebook(csv, account);
    loaded.fills.push(...fills);
    loaded.errors.push(...errors.map((e) => ({ ...e, file: basename(path) })));
    loaded.brokers.add('zerodha');
  }
  return loaded;
}

export function loadSettlements(path: string): SettlementPrice[] {
  return parseCsv(readFileSync(path, 'utf8')).map((row, i) => {
    const price = Number(row.price);
    if (!row.underlying || !/^\d{4}-\d{2}-\d{2}$/.test(row.expiry ?? '') || !Number.isFinite(price)) {
      throw new Error(`${path} line ${i + 2}: expected underlying,expiry(YYYY-MM-DD),price`);
    }
    return { underlying: row.underlying.toUpperCase(), expiry: row.expiry!, price };
  });
}

export function report(paths: string[], options: ReportOptions): string {
  const loaded = loadFills(paths);
  const settlements = options.settlementsPath ? loadSettlements(options.settlementsPath) : [];
  const result = runEngine(loaded.fills, { asOf: options.asOf, settlements });
  return render(result, loaded, options);
}

export function render(result: EngineResult, loaded: LoadedFills, options: ReportOptions): string {
  const out: string[] = [];
  const trades = result.fills.filter((f) => f.kind === 'trade').length;
  const expiries = result.fills.length - trades;
  out.push(`ThetaKeeper report as of ${options.asOf}`);
  out.push(
    `${trades} fills, ${expiries} expiries closed by the engine, ${result.duplicateFills} duplicates skipped, ${loaded.errors.length} rows not understood`,
  );
  if (loaded.brokers.has('zerodha')) {
    out.push('Zerodha P&L is before charges: the tradebook has no STT, brokerage or exchange fees.');
  }

  if (loaded.errors.length) {
    section(out, 'Rows not understood');
    out.push(...table(['File', 'Line', 'Symbol', 'Reason'], loaded.errors.map((e) => [e.file, String(e.line), e.symbol, e.reason])));
  }

  const lotById = new Map(result.lots.map((l) => [l.id, l]));
  const positionById = new Map(result.positions.map((p) => [p.id, p]));

  section(out, 'Open positions');
  const open = result.chains.filter((c) => c.status === 'open');
  out.push(
    ...table(
      ['Underlying', 'Strategy', 'Open legs', 'Opened', 'Rolls', 'Realized'],
      open.map((chain) => {
        const lots = chain.positionIds.flatMap((id) => positionById.get(id)!.lotIds.map((l) => lotById.get(l)!));
        const legs = mergeLegs(
          lots
            .filter((l) => l.openQty > 0)
            .map((l) => ({ instrument: l.instrument, direction: l.direction, qty: l.openQty, price: l.openPrice })),
        );
        const legText = legs.map((l) => `${l.direction === 'short' ? '-' : '+'}${num(l.qty, 0)} ${l.instrument.symbol} @${num(l.price)}`);
        return [chain.underlying, chain.strategy, legText.join('  '), day(chain.openTime), String(chain.rolls.length), money(chain.realizedPnl, chain.currency)];
      }),
    ),
  );

  section(out, 'Roll chains');
  const rolled = result.chains.filter((c) => c.rolls.length > 0);
  out.push(
    ...table(
      ['Underlying', 'Path', 'Status', 'Opened', 'Closed', 'Realized'],
      rolled.map((chain) => {
        const path = chain.positionIds.map((id) => positionById.get(id)!.strategy).join(' → ');
        return [chain.underlying, path, chain.status, day(chain.openTime), chain.closeTime ? day(chain.closeTime) : '', money(chain.realizedPnl, chain.currency)];
      }),
    ),
  );

  section(out, 'Realized P&L by underlying');
  const byUnderlying = new Map<string, { currency: string; underlying: string; pnl: number; open: number }>();
  for (const row of result.pnlBySymbol) {
    const key = `${row.currency}|${row.underlying}`;
    const entry = byUnderlying.get(key) ?? { currency: row.currency, underlying: row.underlying, pnl: 0, open: 0 };
    entry.pnl += row.realizedPnl;
    entry.open += row.openQty > 0 ? 1 : 0;
    byUnderlying.set(key, entry);
  }
  out.push(
    ...table(
      ['Underlying', 'Realized', 'Open contracts'],
      [...byUnderlying.values()].map((r) => [r.underlying, money(r.pnl, r.currency), String(r.open)]),
    ),
  );
  for (const [currency, total] of totals(result)) out.push(`Total ${currency}: ${money(total, currency)}`);

  if (options.contracts) {
    section(out, 'Realized P&L by contract');
    out.push(
      ...table(
        ['Symbol', 'Closed qty', 'Open qty', 'Realized'],
        result.pnlBySymbol.map((r) => [r.symbol, num(r.closedQty, 0), num(r.openQty, 0), money(r.realizedPnl, r.currency)]),
      ),
    );
  }

  if (result.unresolvedExpiries.length) {
    section(out, 'Expired with no settlement price (still counted as open)');
    out.push(
      ...table(
        ['Symbol', 'Expiry', 'Side', 'Qty', 'Needs'],
        result.unresolvedExpiries.map((u) => [
          u.instrument.symbol,
          u.instrument.expiry ?? '',
          u.direction,
          num(u.qty, 0),
          `${u.instrument.underlying},${u.instrument.expiry},<price>`,
        ]),
      ),
    );
    out.push('Add the final settlement price for each to a CSV (underlying,expiry,price) and pass --settlements.');
  }

  if (result.expiryWarnings.length) {
    section(out, 'Check these expiries');
    for (const w of result.expiryWarnings) out.push(`${w.instrument.symbol}: ${w.message}`);
  }
  return out.join('\n') + '\n';
}

function totals(result: EngineResult): Map<string, number> {
  const sums = new Map<string, number>();
  for (const row of result.pnlBySymbol) sums.set(row.currency, (sums.get(row.currency) ?? 0) + row.realizedPnl);
  return sums;
}

function section(out: string[], title: string) {
  out.push('', title, '-'.repeat(title.length));
}

function table(header: string[], rows: string[][]): string[] {
  if (!rows.length) return ['(none)'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const numeric = header.map((_, i) => rows.every((r) => /^-?[\d,.]+( [A-Z]{3})?$|^$/.test(r[i]!)));
  const line = (cells: string[]) =>
    cells.map((c, i) => (numeric[i] ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join('  ').trimEnd();
  return [line(header), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)];
}

function num(value: number, digits = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function money(value: number, currency: string): string {
  return `${num(Math.abs(value) < 0.005 ? 0 : value)} ${currency}`;
}

function day(iso: string): string {
  return iso.slice(0, 10);
}
