import { synthesizeExpiries } from './expiry.js';
import { groupPositions } from './group.js';
import { LotBook } from './lots.js';
import type { EngineResult, Fill, SettlementPrice, SymbolPnl } from './types.js';

export interface EngineOptions {
  /** Legs whose contract expired at or before this ISO time are closed by the engine. */
  asOf: string;
  settlements?: SettlementPrice[];
  groupWindowSeconds?: number;
  rollWindowMinutes?: number;
}

/** Fills → FIFO lots → synthesized expiries → positions → roll chains → P&L per symbol. */
export function runEngine(input: Fill[], options: EngineOptions): EngineResult {
  const seen = new Set<string>();
  const fills: Fill[] = [];
  for (const fill of input) {
    if (seen.has(fill.id)) continue;
    seen.add(fill.id);
    fills.push(fill);
  }
  // Stable sort keeps the broker's row order for fills in the same second.
  fills.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));

  const book = new LotBook();
  for (const fill of fills) book.apply(fill);

  const expiry = synthesizeExpiries(book.openLots(), options.asOf, options.settlements ?? []);
  for (const fill of expiry.fills) book.apply(fill);

  const { positions, chains } = groupPositions(book.allocations, book.lots, {
    groupWindowSeconds: options.groupWindowSeconds ?? 60,
    rollWindowMinutes: options.rollWindowMinutes ?? 15,
  });

  return {
    fills: [...fills, ...expiry.fills],
    lots: book.lots,
    positions,
    chains,
    unresolvedExpiries: expiry.unresolved,
    expiryWarnings: expiry.warnings,
    pnlBySymbol: pnlBySymbol(book.lots),
    duplicateFills: input.length - fills.length,
  };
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
