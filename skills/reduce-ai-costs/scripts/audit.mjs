import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { scan } from './scan.mjs';
import { compare, validateUsage } from './compare.mjs';
import { render } from './report.mjs';

const source = 'https://api.cheaperinference.com/public/models';
const help = [
  'node audit.mjs [--root DIR] [--usage FILE|-] [--catalog FILE | --scan-only] [--json]',
  'Default: scan local source and GET the entire public catalog. No key or uploads.',
  'Usage: {"models":[{"model":"gpt-5.4-mini","input":1000000,"output":100000}]}',
  'For a free local cost benchmark, replace models with requests and give one row per request.',
  'Optional: days at the top level, cache_read, cache_write and current_usd per row.',
  'Use disjoint token counts. Omit days for monthly totals. See references/usage.md.',
].join('\n');

async function load(path) {
  let text = '';
  if (path === '-') {
    for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
  } else text = await readFile(path, 'utf8');
  try { return JSON.parse(text); } catch { throw new Error('Invalid JSON input. See --help.'); }
}

async function live() {
  const res = await fetch(source, {
    signal: AbortSignal.timeout(20000), redirect: 'error', credentials: 'omit',
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  try { return await res.json(); } catch { throw new Error('Invalid public catalog response.'); }
}

async function main() {
  const { values: args } = parseArgs({ options: {
    root: { type: 'string', default: '.' }, usage: { type: 'string' }, catalog: { type: 'string' },
    'scan-only': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (args.help) return console.log(help);
  if (args['scan-only'] && (args.usage || args.catalog)) throw new Error('Use --scan-only alone or with --root and --json.');
  if (args.usage === '-' && args.catalog === '-') throw new Error('Only one input can come from stdin.');
  const inventory = await scan(args.root);
  const usage = args.usage ? validateUsage(await load(args.usage)) : undefined;
  let result = { ...inventory, source: null };
  if (!args['scan-only']) {
    try {
      const catalog = args.catalog ? await load(args.catalog) : await live();
      result = { ...compare(inventory, catalog, usage),
        source: args.catalog ? 'Local snapshot' : source + ' at ' + new Date().toISOString() };
    } catch (err) {
      result.warnings.push('Pricing unavailable. ' + err.message + ' No savings calculated.');
      process.exitCode = 2;
    }
  }
  console.log(args.json ? JSON.stringify(result, null, 2) : render(result));
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
