import { parseCsv } from '../csv.js';
import type { Fill, Instrument, Settlement } from '../types.js';

/**
 * Zerodha Console tradebook (Reports → Tradebook → CSV).
 *
 * Header: symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,
 *         price,trade_id,order_id,order_execution_time,expiry_date
 *
 * - quantity is in units, not lots, so every instrument has multiplier 1. Values are INR.
 * - order_execution_time is IST with no offset.
 * - Strike and CE/PE exist only inside the symbol: NIFTY26DEC25500PE (monthly),
 *   NIFTY26D0125500CE (weekly: year, month code 1-9/O/N/D, day).
 * - There is no row when an option expires. The engine synthesizes those closes.
 * - There are no fees. P&L from this file is before STT, brokerage and other charges.
 */

const IST = '+05:30';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKLY_MONTH_CODES = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'O', 'N', 'D'];

/** NSE and BSE index derivatives settle in cash. Everything else on NSE/BSE F&O is a stock. */
const INDICES = new Set([
  'NIFTY',
  'BANKNIFTY',
  'FINNIFTY',
  'MIDCPNIFTY',
  'NIFTYNXT50',
  'SENSEX',
  'BANKEX',
  'SENSEX50',
]);

/** MCX futures that settle in cash. Bullion and base metals go to delivery. */
const MCX_CASH_FUTURES = new Set(['CRUDEOIL', 'CRUDEOILM', 'NATURALGAS', 'NATGASMINI']);

export interface ZerodhaRowError {
  line: number;
  symbol: string;
  reason: string;
}

export interface ParseResult {
  fills: Fill[];
  errors: ZerodhaRowError[];
}

export interface ParsedSymbol {
  underlying: string;
  kind: 'option' | 'future';
  right?: 'call' | 'put';
  strike?: number;
}

/** Splits a Zerodha F&O symbol using its expiry date to find the date token. */
export function parseZerodhaSymbol(symbol: string, expiry: string): ParsedSymbol | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry);
  if (!parts) return null;
  const year = parts[1]!.slice(2);
  const month = Number(parts[2]);
  const day = parts[3]!;
  const tokens = [`${year}${MONTHS[month - 1]}`, `${year}${WEEKLY_MONTH_CODES[month - 1]}${day}`];

  for (const token of tokens) {
    const at = symbol.indexOf(token);
    if (at <= 0) continue;
    const underlying = symbol.slice(0, at);
    const rest = symbol.slice(at + token.length);
    if (rest === 'FUT') return { underlying, kind: 'future' };
    const option = /^(\d+(?:\.\d+)?)(CE|PE)$/.exec(rest);
    if (option) {
      return {
        underlying,
        kind: 'option',
        right: option[2] === 'CE' ? 'call' : 'put',
        strike: Number(option[1]),
      };
    }
  }
  return null;
}

function settlementFor(exchange: string, parsed: ParsedSymbol): Settlement {
  if (exchange === 'MCX') {
    if (parsed.kind === 'option') return 'futures';
    return MCX_CASH_FUTURES.has(parsed.underlying) ? 'cash' : 'physical';
  }
  return INDICES.has(parsed.underlying) ? 'cash' : 'physical';
}

function expiresAt(expiry: string): string {
  // End of the expiry day, not the 15:30 close: real tradebooks carry NSE fills stamped
  // after 15:30 on expiry day (one at 15:31:26), and MCX trades until late evening.
  return `${expiry}T23:59:59${IST}`;
}

/**
 * An ITM MCX option devolves into the futures contract of the same month, and the
 * tradebook never shows that futures position opening. Seen in real data: a short
 * NATURALGAS APR put expired ITM and the next row was a sale of NATURALGAS APR futures.
 */
function mcxFuture(underlying: string, optionExpiry: string): Instrument {
  const symbol = `${underlying}${optionExpiry.slice(2, 4)}${MONTHS[Number(optionExpiry.slice(5, 7)) - 1]}FUT`;
  return {
    key: `MCX:${symbol}`,
    symbol,
    underlying,
    kind: 'future',
    multiplier: 1,
    currency: 'INR',
    exchange: 'MCX',
    settlement: MCX_CASH_FUTURES.has(underlying) ? 'cash' : 'physical',
  };
}

function toInstrument(row: Record<string, string>): Instrument | string {
  const symbol = row.symbol!.toUpperCase();
  const exchange = row.exchange!.toUpperCase();
  const segment = row.segment!.toUpperCase();

  if (segment === 'EQ') {
    return {
      // NSE and BSE shares of one company are the same holding.
      key: `EQ:${row.isin || symbol}`,
      symbol,
      underlying: symbol,
      kind: 'equity',
      multiplier: 1,
      currency: 'INR',
      exchange,
    };
  }

  if (segment !== 'FO' && segment !== 'COM') return `unsupported segment "${segment}"`;
  const expiry = row.expiry_date ?? '';
  const parsed = parseZerodhaSymbol(symbol, expiry);
  if (!parsed) return `cannot parse symbol with expiry_date "${expiry}"`;

  const instrument: Instrument = {
    key: `${exchange}:${symbol}`,
    symbol,
    underlying: parsed.underlying,
    kind: parsed.kind,
    expiry,
    expiresAt: expiresAt(expiry),
    multiplier: 1,
    currency: 'INR',
    exchange,
    settlement: settlementFor(exchange, parsed),
  };
  if (parsed.right) instrument.right = parsed.right;
  if (parsed.strike !== undefined) instrument.strike = parsed.strike;
  if (exchange === 'MCX' && parsed.kind === 'option') instrument.deliverable = mcxFuture(parsed.underlying, expiry);
  return instrument;
}

export function parseZerodhaTradebook(csv: string, account = 'zerodha'): ParseResult {
  const rows = parseCsv(csv);
  const fills: Fill[] = [];
  const errors: ZerodhaRowError[] = [];

  rows.forEach((row, index) => {
    const line = index + 2;
    const symbol = row.symbol ?? '';
    const fail = (reason: string) => errors.push({ line, symbol, reason });

    const side = row.trade_type?.toLowerCase();
    if (side !== 'buy' && side !== 'sell') return fail(`unknown trade_type "${row.trade_type}"`);
    const qty = Number(row.quantity);
    const price = Number(row.price);
    if (!(qty > 0)) return fail(`bad quantity "${row.quantity}"`);
    if (!(price >= 0)) return fail(`bad price "${row.price}"`);
    const localTime = row.order_execution_time || `${row.trade_date}T00:00:00`;
    if (Number.isNaN(Date.parse(`${localTime}${IST}`))) return fail(`bad time "${localTime}"`);

    const instrument = toInstrument(row);
    if (typeof instrument === 'string') return fail(instrument);

    const fill: Fill = {
      id: `zerodha:${account}:${row.exchange}:${row.trade_date}:${row.trade_id}:${symbol}`,
      broker: 'zerodha',
      account,
      time: `${localTime}${IST}`,
      instrument,
      side,
      qty,
      price,
      fees: 0,
      kind: 'trade',
    };
    if (row.order_id) fill.orderId = row.order_id;
    fills.push(fill);
  });

  return { fills, errors };
}

/** True when the CSV header looks like a Zerodha tradebook. */
export function isZerodhaTradebook(csv: string): boolean {
  const header = csv.replace(/^﻿/, '').split(/\r?\n/, 1)[0]?.toLowerCase() ?? '';
  return ['symbol', 'trade_date', 'trade_type', 'order_execution_time', 'trade_id'].every((c) =>
    header.split(',').includes(c),
  );
}
