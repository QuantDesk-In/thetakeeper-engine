import { describe, expect, it } from 'vitest';
import { isZerodhaTradebook, parseZerodhaSymbol, parseZerodhaTradebook } from '@thetakeeper/engine';

const HEADER =
  'symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time,expiry_date';

describe('parseZerodhaSymbol', () => {
  it.each([
    ['NIFTY25JUN24000CE', '2025-06-26', { underlying: 'NIFTY', kind: 'option', right: 'call', strike: 24000 }],
    ['NIFTY2560524750PE', '2025-06-05', { underlying: 'NIFTY', kind: 'option', right: 'put', strike: 24750 }],
    ['NIFTY26D0125500CE', '2026-12-01', { underlying: 'NIFTY', kind: 'option', right: 'call', strike: 25500 }],
    ['NIFTY26O0625500CE', '2026-10-06', { underlying: 'NIFTY', kind: 'option', right: 'call', strike: 25500 }],
    ['SENSEX26N2083800CE', '2026-11-20', { underlying: 'SENSEX', kind: 'option', right: 'call', strike: 83800 }],
    ['NIFTYNXT5026DEC70000PE', '2026-12-29', { underlying: 'NIFTYNXT50', kind: 'option', right: 'put', strike: 70000 }],
    ['BAJAJ-AUTO26DEC9000CE', '2026-12-29', { underlying: 'BAJAJ-AUTO', kind: 'option', right: 'call', strike: 9000 }],
    ['M&M26DEC3200.5PE', '2026-12-29', { underlying: 'M&M', kind: 'option', right: 'put', strike: 3200.5 }],
    ['GOLDM26DEC135000PE', '2026-12-29', { underlying: 'GOLDM', kind: 'option', right: 'put', strike: 135000 }],
    ['CRUDEOILM26NOVFUT', '2026-11-19', { underlying: 'CRUDEOILM', kind: 'future' }],
  ])('%s', (symbol, expiry, expected) => {
    expect(parseZerodhaSymbol(symbol, expiry)).toEqual(expected);
  });

  it('returns null when the symbol does not contain the expiry token', () => {
    expect(parseZerodhaSymbol('NIFTY26DEC25500CE', '2026-11-27')).toBeNull();
    expect(parseZerodhaSymbol('NIFTY26DEC25500CE', '')).toBeNull();
  });
});

describe('parseZerodhaTradebook', () => {
  it('builds INR fills with multiplier 1 and an IST offset', () => {
    const csv = `${HEADER}\nNIFTY26DEC25500PE,,2026-11-23,NSE,FO,,sell,false,65.000000,428.550000,77,88,2026-11-23T13:57:50,2026-12-29\n`;
    const { fills, errors } = parseZerodhaTradebook(csv, 'acct');
    expect(errors).toEqual([]);
    expect(fills).toHaveLength(1);
    const fill = fills[0]!;
    expect(fill).toMatchObject({ side: 'sell', qty: 65, price: 428.55, time: '2026-11-23T13:57:50+05:30', orderId: '88', fees: 0 });
    expect(fill.instrument).toMatchObject({
      key: 'NSE:NIFTY26DEC25500PE',
      underlying: 'NIFTY',
      multiplier: 1,
      currency: 'INR',
      settlement: 'cash',
      expiresAt: '2026-12-29T23:59:59+05:30',
    });
  });

  it('marks stock options physical and MCX options as devolving into futures', () => {
    const csv = [
      HEADER,
      'SBIN26DEC1150CE,,2026-11-16,NSE,FO,,sell,false,750,11.7,1,1,2026-11-16T11:05:45,2026-12-29',
      'GOLDM26DEC135000PE,,2026-11-13,MCX,COM,,sell,false,10,3517.5,2,2,2026-11-13T18:46:21,2026-12-29',
      'CRUDEOILM26DECFUT,,2026-11-19,MCX,COM,,buy,false,30,7794,3,3,2026-11-19T18:21:13,2026-12-18',
      'GOLDPETAL26DECFUT,,2026-11-19,MCX,COM,,buy,false,2,13190,4,4,2026-11-19T12:49:56,2026-12-31',
    ].join('\n');
    const parsed = parseZerodhaTradebook(csv).fills;
    expect(parsed.map((f) => f.instrument.settlement)).toEqual(['physical', 'futures', 'cash', 'physical']);
    expect(parsed[1]!.instrument.deliverable).toMatchObject({ key: 'MCX:GOLDM26DECFUT', kind: 'future' });
    expect(parsed[0]!.instrument.deliverable).toBeUndefined();
  });

  it('reads equity rows without an expiry and keys them by ISIN', () => {
    const csv = `symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time\nCOCHINSHIP,INE704P01025,2026-11-11,NSE,EQ,EQ,buy,false,2,1208.5,5,6,2026-11-11T09:54:36\n`;
    const { fills } = parseZerodhaTradebook(csv);
    expect(fills[0]!.instrument).toMatchObject({ key: 'EQ:INE704P01025', kind: 'equity', underlying: 'COCHINSHIP' });
  });

  it('reports rows it cannot read instead of dropping them', () => {
    const csv = [
      HEADER,
      'NIFTY26DEC25500PE,,2026-11-23,NSE,FO,,short,false,65,1,1,1,2026-11-23T13:57:50,2026-12-29',
      'NIFTY26DEC25500PE,,2026-11-23,NSE,FO,,sell,false,65,1,2,2,2026-11-23T13:57:50,2026-11-27',
      'USDINR26DECFUT,,2026-11-23,NSE,CDS,,sell,false,1,1,3,3,2026-11-23T13:57:50,2026-12-29',
    ].join('\n');
    const { fills, errors } = parseZerodhaTradebook(csv);
    expect(fills).toEqual([]);
    expect(errors.map((e) => e.line)).toEqual([2, 3, 4]);
  });

  it('recognises the tradebook header', () => {
    expect(isZerodhaTradebook(`${HEADER}\n`)).toBe(true);
    expect(isZerodhaTradebook('Date,Action,Symbol\n')).toBe(false);
  });
});
