import { describe, expect, it } from 'vitest';
import { classify, type Leg } from '@thetakeeper/engine';
import { usOption } from './helpers.js';

const E = '2026-03-20';
const leg = (right: 'call' | 'put', strike: number, direction: 'long' | 'short', qty = 1, expiry = E): Leg => ({
  instrument: usOption('SPY', expiry, right, strike),
  direction,
  qty,
  price: 1,
});

describe('classify', () => {
  it.each<[string, Leg[]]>([
    ['short put', [leg('put', 500, 'short')]],
    ['short call', [leg('call', 600, 'short')]],
    ['long put', [leg('put', 500, 'long')]],
    ['short strangle', [leg('put', 500, 'short'), leg('call', 600, 'short')]],
    ['short straddle', [leg('put', 550, 'short'), leg('call', 550, 'short')]],
    ['long strangle', [leg('put', 500, 'long'), leg('call', 600, 'long')]],
    ['bull put spread', [leg('put', 500, 'short'), leg('put', 490, 'long')]],
    ['bear put spread', [leg('put', 500, 'long'), leg('put', 490, 'short')]],
    ['bear call spread', [leg('call', 600, 'short'), leg('call', 610, 'long')]],
    ['bull call spread', [leg('call', 600, 'long'), leg('call', 610, 'short')]],
    [
      'iron condor',
      [leg('put', 490, 'long'), leg('put', 500, 'short'), leg('call', 600, 'short'), leg('call', 610, 'long')],
    ],
    ['iron fly', [leg('put', 540, 'long'), leg('put', 550, 'short'), leg('call', 550, 'short'), leg('call', 560, 'long')]],
    ['custom', [leg('put', 500, 'short', 2), leg('call', 600, 'short', 1)]],
    ['custom', [leg('put', 500, 'short'), leg('call', 600, 'short', 1, '2026-04-17')]],
    ['custom', [leg('put', 600, 'short'), leg('call', 500, 'short')]],
  ])('%s', (expected, legs) => {
    expect(classify(legs)).toBe(expected);
  });

  it('merges partial fills on one contract into one leg', () => {
    expect(classify([leg('put', 500, 'short'), leg('put', 500, 'short'), leg('call', 600, 'short', 2)])).toBe(
      'short strangle',
    );
  });
});
