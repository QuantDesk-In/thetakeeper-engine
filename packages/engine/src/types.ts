/**
 * How a contract settles when it is still open at expiry.
 * - cash: closed at intrinsic value against the final settlement price (index options, US SPX).
 * - physical: becomes a stock position at the strike (NSE stock options, US equity options).
 * - futures: devolves into a futures position (MCX options on futures).
 */
export type Settlement = 'cash' | 'physical' | 'futures';

export interface Instrument {
  /** Unique per contract, e.g. "NSE:NIFTY26DEC25500PE". */
  key: string;
  /** Broker's display symbol. */
  symbol: string;
  /** Root used for grouping and settlement lookups, e.g. "NIFTY", "GOLDM", "IWM". */
  underlying: string;
  kind: 'option' | 'future' | 'equity';
  right?: 'call' | 'put';
  strike?: number;
  /** Expiry date in exchange-local time, YYYY-MM-DD. */
  expiry?: string;
  /** Moment the contract stops trading, ISO 8601 with offset. */
  expiresAt?: string;
  /** Units per quantity. 1 when the broker reports units (Zerodha), 100 for US option contracts. */
  multiplier: number;
  currency: string;
  exchange: string;
  settlement?: Settlement;
  /** What an ITM option turns into at expiry, when the engine can track it (the MCX futures contract). */
  deliverable?: Instrument;
}

export type Side = 'buy' | 'sell';

export interface Fill {
  /** Stable id for de-duplication across overlapping imports. */
  id: string;
  broker: string;
  account: string;
  /** ISO 8601 with offset. */
  time: string;
  instrument: Instrument;
  side: Side;
  /** Positive, in the broker's quantity unit (multiplied by instrument.multiplier for value). */
  qty: number;
  price: number;
  /** Total fees for this fill, positive = cost. */
  fees: number;
  orderId?: string;
  /** trade: from the broker. expiration: engine closed a leg at expiry. assignment: engine opened what an ITM leg delivered. */
  kind: 'trade' | 'expiration' | 'assignment';
}

/** One opened quantity of a contract, closed in FIFO order. */
export interface Lot {
  id: string;
  account: string;
  instrument: Instrument;
  direction: 'long' | 'short';
  qty: number;
  openQty: number;
  openFillId: string;
  openTime: string;
  openPrice: number;
  closes: LotClose[];
}

export interface LotClose {
  fillId: string;
  time: string;
  qty: number;
  price: number;
  kind: Fill['kind'];
  /** (exit - entry) * qty * multiplier, sign-adjusted for direction. Before fees. */
  pnl: number;
}

export type StrategyName =
  | 'short put'
  | 'short call'
  | 'long put'
  | 'long call'
  | 'long future'
  | 'short future'
  | 'long stock'
  | 'short stock'
  | 'short strangle'
  | 'short straddle'
  | 'long strangle'
  | 'long straddle'
  | 'bull put spread'
  | 'bear call spread'
  | 'bear put spread'
  | 'bull call spread'
  | 'iron condor'
  | 'iron fly'
  | 'custom';

/** A leg of a position: net quantity of one contract opened together. */
export interface Leg {
  instrument: Instrument;
  direction: 'long' | 'short';
  qty: number;
  /** Quantity-weighted entry price. */
  price: number;
}

/** Lots opened together in one ticket (same order or within the grouping window). */
export interface Position {
  id: string;
  account: string;
  underlying: string;
  currency: string;
  openTime: string;
  /** Set once every lot is fully closed. */
  closeTime?: string;
  legs: Leg[];
  strategy: StrategyName;
  lotIds: string[];
  realizedPnl: number;
  status: 'open' | 'closed';
  chainId: string;
}

/** Positions linked by rolls: closing one position and opening another together. */
export interface RollChain {
  id: string;
  account: string;
  underlying: string;
  currency: string;
  positionIds: string[];
  rolls: Roll[];
  realizedPnl: number;
  status: 'open' | 'closed';
  /** Shape of what is open now across the chain, or of the last position when closed. */
  strategy: StrategyName;
  openTime: string;
  closeTime?: string;
}

export interface Roll {
  time: string;
  from: string[];
  to: string;
}

/** A leg that passed expiry with no closing trade and no settlement price to close it with. */
export interface UnresolvedExpiry {
  account: string;
  lotIds: string[];
  instrument: Instrument;
  direction: 'long' | 'short';
  qty: number;
  reason: 'missing-settlement-price';
}

/** A leg closed by the engine at expiry that needs a human to check. */
export interface ExpiryWarning {
  lotId: string;
  instrument: Instrument;
  message: string;
}

/** Final settlement price of an underlying on an expiry date. */
export interface SettlementPrice {
  underlying: string;
  expiry: string;
  price: number;
}

export interface SymbolPnl {
  currency: string;
  underlying: string;
  symbol: string;
  realizedPnl: number;
  closedQty: number;
  openQty: number;
}

export interface EngineResult {
  fills: Fill[];
  lots: Lot[];
  positions: Position[];
  chains: RollChain[];
  unresolvedExpiries: UnresolvedExpiry[];
  expiryWarnings: ExpiryWarning[];
  pnlBySymbol: SymbolPnl[];
  duplicateFills: number;
}
