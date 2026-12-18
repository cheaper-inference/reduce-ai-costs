#!/usr/bin/env node
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
try {
  if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
    const { readFile } = await import('node:fs/promises');
    console.log(JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).version);
  } else if (args[0] === 'install') {
    const { installAgent } = await import('./install.mjs');
    await installAgent(args.slice(1));
  } else if (args[0] === 'migrate') {
    const { runMigration } = await import('./skills/reduce-ai-costs/scripts/migrate.mjs');
    await runMigration(args.slice(1));
  } else if (args[0] === 'benchmark') {
    const { runBenchmark } = await import('./skills/reduce-ai-costs/scripts/benchmark.mjs');
    await runBenchmark(args.slice(1));
  } else if (args[0] === 'monitor') {
    const { monitor } = await import('./skills/reduce-ai-costs/scripts/monitor.mjs');
    await monitor(args.slice(1));
  } else {
    if (args[0] === 'audit') {
      process.argv.splice(2, 1);
      args.shift();
      if (args[0] && !args[0].startsWith('-')) throw new Error('Use audit with flags only.');
    }
    if (args.includes('--demo')) {
      if (args.filter(arg => arg === '--demo').length > 1) throw new Error('Specify --demo once.');
      const demo = path => fileURLToPath(new URL('./examples/shop/' + path, import.meta.url));
      const extra = args.filter(a => a !== '--demo' && a !== '--json');
      if (extra.length && (extra.length !== 2 || extra[0] !== '--html' || extra[1].startsWith('-')))
        throw new Error('Use --demo with optional --json or --html FILE.');
      process.argv.splice(2, args.length, '--root', demo(''), '--usage', demo('usage.json'),
        '--catalog', demo('catalog.json'), ...args.filter(a => a !== '--demo'));
      console.error('Demo only. Both the usage and the prices are illustrative. No network requests.');
      process.env.REDUCE_AI_COSTS_DEMO = '1';
    }
    await import('./skills/reduce-ai-costs/scripts/audit.mjs');
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
