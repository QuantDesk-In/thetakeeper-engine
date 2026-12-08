import { classify } from './classify.js';
import type { Allocation } from './lots.js';
import type { Lot, Position, Roll, RollChain } from './types.js';

export interface GroupOptions {
  /** Fills on one underlying within this many seconds of a ticket's first fill join that ticket. */
  groupWindowSeconds: number;
  /** A close-only ticket followed by an open of the same strategy within this window is a roll. */
  rollWindowMinutes: number;
}

interface Ticket {
  account: string;
  underlying: string;
  start: number;
  end: number;
  orderIds: Set<string>;
  allocations: Allocation[];
}

const ms = (iso: string) => Date.parse(iso);

/**
 * Groups trade fills into tickets (one order, or legs sent together), turns each ticket's
 * opened lots into a Position, and links positions into roll chains.
 */
export function groupPositions(
  allocations: Allocation[],
  lots: Lot[],
  options: GroupOptions,
): { positions: Position[]; chains: RollChain[] } {
  const lotById = new Map(lots.map((lot) => [lot.id, lot]));
  // Expiry and assignment fills group too: an ITM option turning into futures is a roll into that position.
  const tickets = buildTickets(
    [...allocations].sort((a, b) => ms(a.fill.time) - ms(b.fill.time)),
    options.groupWindowSeconds,
  );

  const positions: Position[] = [];
  const ownerOfLot = new Map<string, Position>();
  const rolls: Roll[] = [];
  const lastCloseOnly = new Map<string, { time: number; closed: Position[] }>();

  for (const ticket of tickets) {
    const scope = `${ticket.account}|${ticket.underlying}`;
    const opened = ticket.allocations.flatMap((a) => (a.opened ? [lotById.get(a.opened)!] : []));
    // Lots opened and closed inside the same ticket belong to this ticket's position, not an earlier one.
    const closedPositions = unique(
      ticket.allocations.flatMap((a) => a.closed.flatMap((c) => ownerOfLot.get(c.lotId) ?? [])),
    );

    if (opened.length === 0) {
      if (closedPositions.length) {
        const fullyClosed = closedPositions.filter((p) => isFullyClosedBy(p, lotById, ticket.end));
        lastCloseOnly.set(scope, { time: ticket.end, closed: fullyClosed });
      }
      continue;
    }

    const position = newPosition(ticket, opened);
    positions.push(position);
    for (const lot of opened) ownerOfLot.set(lot.id, position);

    if (closedPositions.length) {
      rolls.push({ time: new Date(ticket.start).toISOString(), from: closedPositions.map((p) => p.id), to: position.id });
    } else {
      const recent = lastCloseOnly.get(scope);
      const withinWindow = recent && ticket.start - recent.time <= options.rollWindowMinutes * 60_000;
      if (withinWindow && recent.closed.length && recent.closed.every((p) => p.strategy === position.strategy)) {
        rolls.push({ time: new Date(ticket.start).toISOString(), from: recent.closed.map((p) => p.id), to: position.id });
      }
    }
    lastCloseOnly.delete(scope);
  }

  for (const position of positions) finishPosition(position, lotById);
  const chains = buildChains(positions, rolls, lotById);
  return { positions, chains };
}

function buildTickets(allocations: Allocation[], windowSeconds: number): Ticket[] {
  const open = new Map<string, Ticket>();
  const tickets: Ticket[] = [];
  for (const allocation of allocations) {
    const { fill } = allocation;
    const scope = `${fill.account}|${fill.instrument.underlying}`;
    const time = ms(fill.time);
    const current = open.get(scope);
    const sameOrder = fill.orderId !== undefined && current?.orderIds.has(fill.orderId);
    if (current && (sameOrder || time - current.start <= windowSeconds * 1000)) {
      current.allocations.push(allocation);
      current.end = Math.max(current.end, time);
      if (fill.orderId) current.orderIds.add(fill.orderId);
      continue;
    }
    const ticket: Ticket = {
      account: fill.account,
      underlying: fill.instrument.underlying,
      start: time,
      end: time,
      orderIds: new Set(fill.orderId ? [fill.orderId] : []),
      allocations: [allocation],
    };
    open.set(scope, ticket);
    tickets.push(ticket);
  }
  return tickets;
}

function newPosition(ticket: Ticket, opened: Lot[]): Position {
  const first = opened[0]!;
  const legs = opened.map((lot) => ({ instrument: lot.instrument, direction: lot.direction, qty: lot.qty, price: lot.openPrice }));
  return {
    id: `pos:${first.openFillId}`,
    account: ticket.account,
    underlying: ticket.underlying,
    currency: first.instrument.currency,
    openTime: first.openTime,
    legs,
    strategy: classify(legs),
    lotIds: opened.map((lot) => lot.id),
    realizedPnl: 0,
    status: 'open',
    chainId: '',
  };
}

function finishPosition(position: Position, lotById: Map<string, Lot>) {
  const lots = position.lotIds.map((id) => lotById.get(id)!);
  position.realizedPnl = lots.reduce((sum, lot) => sum + lot.closes.reduce((s, c) => s + c.pnl, 0), 0);
  if (lots.every((lot) => lot.openQty === 0)) {
    position.status = 'closed';
    position.closeTime = latest(lots.flatMap((lot) => lot.closes.map((c) => c.time)));
  }
}

function isFullyClosedBy(position: Position, lotById: Map<string, Lot>, atMs: number): boolean {
  return position.lotIds.every((id) => {
    const lot = lotById.get(id)!;
    const closedQty = lot.closes.filter((c) => ms(c.time) <= atMs).reduce((sum, c) => sum + c.qty, 0);
    return closedQty >= lot.qty - 1e-9;
  });
}

function buildChains(positions: Position[], rolls: Roll[], lotById: Map<string, Lot>): RollChain[] {
  const parent = new Map(positions.map((p) => [p.id, p.id]));
  const find = (id: string): string => {
    const up = parent.get(id)!;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  for (const roll of rolls) {
    for (const from of roll.from) {
      const a = find(from);
      const b = find(roll.to);
      // Keep the earliest position as the root so the chain id is stable.
      if (a !== b) parent.set(b, a);
    }
  }

  const chains = new Map<string, RollChain>();
  for (const position of positions) {
    const chainId = `chain:${find(position.id).slice('pos:'.length)}`;
    position.chainId = chainId;
    let chain = chains.get(chainId);
    if (!chain) {
      chain = {
        id: chainId,
        account: position.account,
        underlying: position.underlying,
        currency: position.currency,
        positionIds: [],
        rolls: [],
        realizedPnl: 0,
        status: 'closed',
        strategy: position.strategy,
        openTime: position.openTime,
      };
      chains.set(chainId, chain);
    }
    chain.positionIds.push(position.id);
    chain.realizedPnl += position.realizedPnl;
    if (position.status === 'open') chain.status = 'open';
  }

  const positionById = new Map(positions.map((p) => [p.id, p]));
  for (const roll of rolls) chains.get(positionById.get(roll.to)!.chainId)!.rolls.push(roll);

  for (const chain of chains.values()) {
    const members = chain.positionIds.map((id) => positionById.get(id)!);
    const lots = members.flatMap((p) => p.lotIds.map((id) => lotById.get(id)!));
    if (chain.status === 'open') {
      const openLegs = lots
        .filter((lot) => lot.openQty > 0)
        .map((lot) => ({ instrument: lot.instrument, direction: lot.direction, qty: lot.openQty, price: lot.openPrice }));
      chain.strategy = classify(openLegs);
    } else {
      chain.strategy = members[members.length - 1]!.strategy;
      chain.closeTime = latest(members.map((p) => p.closeTime!));
    }
  }
  return [...chains.values()];
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function latest(times: string[]): string {
  return times.reduce((a, b) => (ms(b) > ms(a) ? b : a));
}
