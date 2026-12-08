#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { report } from './report.js';

const USAGE = `Usage: thetakeeper report <tradebook.csv>... [options]

Options:
  --settlements <file>  CSV of final settlement prices: underlying,expiry,price
  --as-of <iso time>    Close legs that expired before this time (default: now)
  --contracts           Also show realized P&L per contract
`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      settlements: { type: 'string' },
      'as-of': { type: 'string' },
      contracts: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command, ...files] = positionals;
  if (values.help || command !== 'report' || files.length === 0) {
    process.stdout.write(USAGE);
    return values.help ? 0 : 1;
  }
  const options: Parameters<typeof report>[1] = {
    asOf: values['as-of'] ?? new Date().toISOString(),
    contracts: values.contracts,
  };
  if (values.settlements) options.settlementsPath = values.settlements;
  process.stdout.write(report(files, options));
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
