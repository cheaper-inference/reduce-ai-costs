#!/usr/bin/env node
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.includes('--demo')) {
  if (args.some(arg => !['--demo', '--json'].includes(arg))) {
    console.error('Use --demo alone or with --json.');
    process.exit(1);
  }
  const demo = path => fileURLToPath(new URL('./examples/shop/' + path, import.meta.url));
  process.argv.splice(2, args.length, '--root', demo(''), '--usage', demo('usage.json'),
    '--catalog', demo('catalog.json'), ...args.filter(arg => arg === '--json'));
  console.error('Demo only. Both the usage and the prices are illustrative. No network requests.');
}
if (args.includes('--help')) {
  console.log('Run reduce-ai-costs from the application directory or try --demo for a free offline example.');
}
await import('./skills/reduce-ai-costs/scripts/audit.mjs');
