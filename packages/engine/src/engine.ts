import { synthesizeExpiries } from './expiry.js';
import { groupPositions } from './group.js';
import { LotBook } from './lots.js';
import type { EngineResult, ExpiryWarning, Fill, Instrument, SettlementPrice, SymbolPnl, UnresolvedExpiry } from './types.js';

export interface EngineOptions {
  /** Legs whose contract expired at or before this ISO time are closed by the engine. */
  asOf: string;
  settlements?: SettlementPrice[];
  groupWindowSeconds?: number;
  rollWindowMinutes?: number;
}

const ms = (iso: string) => Date.parse(iso);

/** Fills → FIFO lots with expiries applied in time order → positions → roll chains → P&L per symbol. */
export function runEngine(input: Fill[], options: EngineOptions): EngineResult {
  const seen = new Set<string>();
  const fills: Fill[] = [];
  for (const fill of input) {
    if (seen.has(fill.id)) continue;
    seen.add(fill.id);
    fills.push(fill);
  }
  // Stable sort keeps the broker's row order for fills in the same second.
  fills.sort((a, b) => ms(a.time) - ms(b.time));
  linkDeliverables(fills);

  const asOfMs = ms(options.asOf);
  if (Number.isNaN(asOfMs)) throw new Error(`asOf is not a valid ISO time: "${options.asOf}"`);
  const settlements = options.settlements ?? [];
  const expiryTimes = [...new Set(fills.flatMap((f) => (f.instrument.expiresAt ? [ms(f.instrument.expiresAt)] : [])))]
    .filter((t) => t <= asOfMs)
    .sort((a, b) => a - b);

  const book = new LotBook();
  const synthesized: Fill[] = [];
  const unresolvedExpiries: UnresolvedExpiry[] = [];
  const expiryWarnings: ExpiryWarning[] = [];
  let next = 0;
  // An expiry happens before any later trade, so what it delivers is there for that trade to close.
  const expireThrough = (until: number) => {
    while (next < expiryTimes.length && expiryTimes[next]! <= until) {
      const at = expiryTimes[next++]!;
      const due = book.openLots().filter((lot) => lot.instrument.expiresAt && ms(lot.instrument.expiresAt) === at);
      const result = synthesizeExpiries(due, new Date(at).toISOString(), settlements);
      for (const fill of result.fills) book.apply(fill);
      synthesized.push(...result.fills);
      unresolvedExpiries.push(...result.unresolved);
      expiryWarnings.push(...result.warnings);
    }
  };
  for (const fill of fills) {
    expireThrough(ms(fill.time) - 1);
    book.apply(fill);
  }
  expireThrough(asOfMs);

  const { positions, chains } = groupPositions(book.allocations, book.lots, {
    groupWindowSeconds: options.groupWindowSeconds ?? 60,
    rollWindowMinutes: options.rollWindowMinutes ?? 15,
  });

  return {
    fills: [...fills, ...synthesized].sort((a, b) => ms(a.time) - ms(b.time)),
    lots: book.lots,
    positions,
    chains,
    unresolvedExpiries,
    expiryWarnings,
    pnlBySymbol: pnlBySymbol(book.lots),
    duplicateFills: input.length - fills.length,
  };
}

/** Points each option's deliverable at the instrument real fills use, so expiry dates carry over. */
function linkDeliverables(fills: Fill[]) {
  const byKey = new Map<string, Instrument>();
  for (const fill of fills) if (!byKey.has(fill.instrument.key)) byKey.set(fill.instrument.key, fill.instrument);
  for (const fill of fills) {
    const deliverable = fill.instrument.deliverable;
    const known = deliverable && byKey.get(deliverable.key);
    if (known && known !== deliverable) fill.instrument = { ...fill.instrument, deliverable: known };
  }
}

function pnlBySymbol(lots: EngineResult['lots']): SymbolPnl[] {
  const rows = new Map<string, SymbolPnl>();
  for (const lot of lots) {
    const { currency, underlying, symbol } = lot.instrument;
    const key = `${currency}|${symbol}`;
    const row = rows.get(key) ?? { currency, underlying, symbol, realizedPnl: 0, closedQty: 0, openQty: 0 };
    for (const close of lot.closes) {
      row.realizedPnl += close.pnl;
      row.closedQty += close.qty;
    }
    row.openQty += lot.openQty;
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) => a.currency.localeCompare(b.currency) || a.underlying.localeCompare(b.underlying) || a.symbol.localeCompare(b.symbol),
  );
}
