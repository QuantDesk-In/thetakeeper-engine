# thetakeeper-engine

Turns options broker exports into positions, roll chains and realized P&L. TypeScript engine and CLI behind ThetaKeeper.

The engine is pure TypeScript with no runtime dependencies and no DOM or storage code. It runs in a browser Web Worker and in Node, so trade data never has to leave the machine it's on.

## Packages

- `packages/engine` (`@thetakeeper/engine`): broker adapters and the accounting pipeline.
- `packages/cli` (`@thetakeeper/cli`): `thetakeeper report` prints positions, roll chains and P&L for a CSV.

## Pipeline

1. **Adapter**: broker CSV rows become `Fill`s. Every instrument carries its currency and multiplier, so the same engine handles Zerodha (units, multiplier 1, INR) and US options (contracts, multiplier 100, USD).
2. **FIFO lots** per account and contract. Open lots are kept, never dropped.
3. **Synthesized expiry**: legs still open after expiry are closed at intrinsic value against a final settlement price you supply. Without a price the engine can't tell ITM from OTM, so it reports the leg instead of guessing.
4. **Position grouping**: fills on one underlying in the same order, or within 60 seconds, open one position. The strategy is named from leg shapes: short put/call, strangle, straddle, verticals, iron condor, iron fly.
5. **Roll linking**: a ticket that closes one position and opens another is a roll. So is a close followed within 15 minutes by an open of the same strategy. Linked positions form a roll chain.

## Brokers

| Broker | Status | Notes |
|---|---|---|
| Zerodha tradebook (NSE, BSE, MCX) | Beta | No expiry rows and no charges in the file, so P&L is before STT and brokerage |

## CLI

```bash
npm install
npm run build
node packages/cli/dist/main.js report tradebook-FO.csv tradebook-COM.csv --settlements settlements.csv --contracts
```

`settlements.csv` holds final settlement prices for expired contracts:

```csv
underlying,expiry,price
NIFTY,2026-01-08,25100
```

## Development

Node 24. `npm run typecheck` and `npm test`.

Tests use synthetic fixtures in `fixtures/`. Tests in `packages/cli/test/private.test.ts` also run against real exports in a `private-fixtures/` folder next to the repo, or wherever `THETAKEEPER_PRIVATE_FIXTURES` points. They skip when it's missing. Real broker files never go in this repo.

## License

MIT
