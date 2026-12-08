import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseZerodhaTradebook, runEngine } from '@thetakeeper/engine';
import { fill, usOption } from './helpers.js';

const csv = readFileSync(new URL('../../../fixtures/zerodha/synthetic-tradebook.csv', import.meta.url), 'utf8');
const { fills, errors } = parseZerodhaTradebook(csv);
const settlements = [
  { underlying: 'NIFTY', expiry: '2026-01-08', price: 25100 },
  { underlying: 'BANKNIFTY', expiry: '2026-01-27', price: 49500 },
];
const result = runEngine(fills, { asOf: '2026-02-01T00:00:00+05:30', settlements });
const pnl = (symbol: string) => result.pnlBySymbol.find((r) => r.symbol === symbol)!;
const chainOf = (underlying: string) => result.chains.filter((c) => c.underlying === underlying);

describe('engine on the synthetic Zerodha tradebook', () => {
  it('parses every row', () => {
    expect(errors).toEqual([]);
    expect(fills).toHaveLength(17);
  });

  it('closes expired OTM legs at 0', () => {
    expect(pnl('NIFTY2610825000PE')).toMatchObject({ realizedPnl: 7500, openQty: 0 });
    expect(pnl('NIFTY2610826200CE')).toMatchObject({ realizedPnl: 6000, openQty: 0 });
    expect(pnl('NIFTY2610826000CE').realizedPnl).toBe(-4500);
  });

  it('links a close and an open in one ticket as a roll', () => {
    const [chain] = chainOf('NIFTY');
    expect(chainOf('NIFTY')).toHaveLength(1);
    expect(chain).toMatchObject({ status: 'closed', realizedPnl: 9000 });
    expect(chain!.positionIds).toHaveLength(2);
    expect(chain!.rolls).toHaveLength(1);
    const first = result.positions.find((p) => p.id === chain!.positionIds[0]);
    expect(first!.strategy).toBe('short strangle');
  });

  it('closes an ITM cash-settled leg at intrinsic value', () => {
    expect(pnl('BANKNIFTY26JAN50000PE').realizedPnl).toBe((400 - 500) * 30);
    expect(pnl('BANKNIFTY26JAN49000PE').realizedPnl).toBe((0 - 150) * 30);
    expect(chainOf('BANKNIFTY')[0]).toMatchObject({ strategy: 'bull put spread', status: 'closed', realizedPnl: -7500 });
  });

  it('reports expired legs with no settlement price and keeps them open', () => {
    expect(result.unresolvedExpiries.map((u) => [u.instrument.symbol, u.qty])).toEqual([
      ['INFY26JAN1500CE', 400],
      ['INFY26JAN1300PE', 400],
    ]);
    const [infy] = chainOf('INFY');
    expect(infy).toMatchObject({ status: 'open', strategy: 'short strangle', realizedPnl: 0 });
  });

  it('groups a four-leg MCX order into an iron condor and nets its P&L', () => {
    const [crude] = chainOf('CRUDEOIL');
    expect(chainOf('CRUDEOIL')).toHaveLength(1);
    expect(crude).toMatchObject({ strategy: 'iron condor', status: 'closed', rolls: [] });
    expect(crude!.realizedPnl).toBe(2000);
  });

  it('leaves legs open when asOf is before expiry', () => {
    const early = runEngine(fills, { asOf: '2026-01-06T00:00:00+05:30', settlements });
    expect(early.unresolvedExpiries).toEqual([]);
    expect(early.chains.find((c) => c.underlying === 'NIFTY')).toMatchObject({ status: 'open', strategy: 'short strangle' });
  });

  it('skips duplicate fills from overlapping imports', () => {
    const again = runEngine([...fills, ...fills], { asOf: '2026-02-01T00:00:00+05:30', settlements });
    expect(again.duplicateFills).toBe(17);
    expect(again.pnlBySymbol).toEqual(result.pnlBySymbol);
  });
});

describe('MCX options devolving into futures', () => {
  const tradebook = [
    'symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time,expiry_date',
    'NATURALGAS26APR275PE,,2026-04-09,MCX,COM,,sell,false,1250,25,1,1,2026-04-09T20:30:08,2026-04-23',
    'NATURALGAS26APRFUT,,2026-04-09,MCX,COM,,buy,false,1250,254.5,2,2,2026-04-09T20:30:36,2026-04-27',
    'NATURALGAS26APRFUT,,2026-04-24,MCX,COM,,sell,false,1250,242.3,3,3,2026-04-24T09:45:55,2026-04-27',
    'NATURALGAS26APRFUT,,2026-04-24,MCX,COM,,sell,false,1250,235.3,4,4,2026-04-24T21:35:33,2026-04-27',
  ].join('\n');
  const { fills } = parseZerodhaTradebook(tradebook);
  const run = (price?: number) =>
    runEngine(fills, {
      asOf: '2026-05-01T00:00:00+05:30',
      settlements: price === undefined ? [] : [{ underlying: 'NATURALGAS', expiry: '2026-04-23', price }],
    });

  it('opens the futures position an ITM short put delivers, so the later sale closes it', () => {
    const result = run(240);
    const option = result.pnlBySymbol.find((r) => r.symbol === 'NATURALGAS26APR275PE')!;
    const future = result.pnlBySymbol.find((r) => r.symbol === 'NATURALGAS26APRFUT')!;
    expect(option.realizedPnl).toBeCloseTo((25 - 35) * 1250); // intrinsic 275 - 240
    // FIFO: the 04-09 buy closes at 242.3, the delivered long at 240 closes at 235.3.
    expect(future.realizedPnl).toBeCloseTo((242.3 - 254.5) * 1250 + (235.3 - 240) * 1250);
    expect(future.openQty).toBe(0);
    expect(result.unresolvedExpiries).toEqual([]);
    expect(result.expiryWarnings).toEqual([]);
    const chain = result.chains.find((c) => c.positionIds.length === 2)!;
    // The put sale and the futures buy went in 28 seconds apart, so they open one position.
    expect(chain.positionIds.map((id) => result.positions.find((p) => p.id === id)!.strategy)).toEqual([
      'custom',
      'long future',
    ]);
    expect(chain.status).toBe('closed');
  });

  it('delivers nothing when the put expires out of the money', () => {
    const result = run(280);
    expect(result.pnlBySymbol.find((r) => r.symbol === 'NATURALGAS26APR275PE')!.realizedPnl).toBe(25 * 1250);
    // Without a delivered long, the second sale really is a short, left open past its expiry.
    expect(result.unresolvedExpiries.map((u) => u.instrument.symbol)).toEqual(['NATURALGAS26APRFUT']);
  });

  it('reports the option, not a phantom future, when the settlement price is missing', () => {
    const result = run();
    expect(result.unresolvedExpiries.map((u) => u.instrument.symbol)).toEqual(['NATURALGAS26APR275PE', 'NATURALGAS26APRFUT']);
  });
});

describe('engine with US contracts', () => {
  const asOf = '2026-04-01T00:00:00-04:00';

  it('uses the 100 multiplier and flags physical settlement when ITM', () => {
    const put = usOption('IWM', '2026-03-20', 'put', 200);
    const result = runEngine([fill(put, 'sell', 2, 3.1, '2026-02-02T10:00:00-05:00')], {
      asOf,
      settlements: [{ underlying: 'IWM', expiry: '2026-03-20', price: 195 }],
    });
    expect(result.pnlBySymbol[0]).toMatchObject({ currency: 'USD', realizedPnl: (3.1 - 5) * 2 * 100 });
    expect(result.expiryWarnings).toHaveLength(1);
    expect(result.expiryWarnings[0]!.message).toMatch(/physically settled/);
  });

  it('links a close followed by a same-strategy open within the roll window', () => {
    const march = usOption('IWM', '2026-03-20', 'put', 200);
    const april = usOption('IWM', '2026-04-17', 'put', 195);
    const result = runEngine(
      [
        fill(march, 'sell', 1, 3.0, '2026-02-02T10:00:00-05:00'),
        fill(march, 'buy', 1, 1.0, '2026-03-10T10:00:00-05:00'),
        fill(april, 'sell', 1, 2.5, '2026-03-10T10:05:00-05:00'),
      ],
      { asOf: '2026-03-11T00:00:00-04:00' },
    );
    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]).toMatchObject({ status: 'open', strategy: 'short put', realizedPnl: 200 });
  });

  it('applies fills stamped after the close on expiry day before expiring the leg', () => {
    const csv = [
      'symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time,expiry_date',
      'NIFTY2690823600PE,,2026-09-08,NSE,FO,,buy,false,65,9.45,1,1,2026-09-08T15:24:47,2026-09-08',
      'NIFTY2690823600PE,,2026-09-08,NSE,FO,,sell,false,65,0.05,2,2,2026-09-08T15:31:26,2026-09-08',
    ].join('\n');
    const result = runEngine(parseZerodhaTradebook(csv).fills, { asOf: '2026-09-10T00:00:00+05:30' });
    expect(result.unresolvedExpiries).toEqual([]);
    expect(result.pnlBySymbol[0]!.realizedPnl).toBeCloseTo((0.05 - 9.45) * 65);
  });

  it('handles a lot opened and closed inside one ticket', () => {
    const put = usOption('SPY', '2026-03-20', 'put', 500);
    const result = runEngine(
      [fill(put, 'buy', 1, 2.0, '2026-02-02T10:00:00-05:00'), fill(put, 'sell', 1, 2.5, '2026-02-02T10:00:30-05:00')],
      { asOf: '2026-02-03T00:00:00-05:00' },
    );
    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]).toMatchObject({ status: 'closed', rolls: [], realizedPnl: 50 });
  });

  it('does not link opens outside the roll window', () => {
    const march = usOption('IWM', '2026-03-20', 'put', 200);
    const april = usOption('IWM', '2026-04-17', 'put', 195);
    const result = runEngine(
      [
        fill(march, 'sell', 1, 3.0, '2026-02-02T10:00:00-05:00'),
        fill(march, 'buy', 1, 1.0, '2026-03-10T10:00:00-05:00'),
        fill(april, 'sell', 1, 2.5, '2026-03-10T11:00:00-05:00'),
      ],
      { asOf: '2026-03-11T00:00:00-04:00' },
    );
    expect(result.chains).toHaveLength(2);
  });
});
