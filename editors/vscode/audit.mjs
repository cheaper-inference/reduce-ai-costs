import { parentPort, workerData } from 'node:worker_threads';
import { lstat, readFile } from 'node:fs/promises';
import { scan } from './skills/reduce-ai-costs/scripts/scan.mjs';
import { compare, validateUsage } from './skills/reduce-ai-costs/scripts/compare.mjs';
import { insights } from './skills/reduce-ai-costs/scripts/insights.mjs';
import { render } from './skills/reduce-ai-costs/scripts/report.mjs';

async function json(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid local file');
  return JSON.parse(await readFile(path, 'utf8'));
}

const { root, catalog, usage } = workerData;
const inventory = await scan(root);
let report = inventory;
let tokens;
if (catalog && usage) {
  const snapshot = await json(catalog);
  if (!Array.isArray(snapshot?.models) || !snapshot.models.length) throw new Error('Invalid catalog');
  tokens = validateUsage(await json(usage));
  report = { ...compare(inventory, snapshot, tokens), source: 'Local pricing snapshot' };
}
report.insights = insights(inventory, tokens, report.rows);
const lines = ['Reduce AI Costs  /  Offline review', '', render(report).replace(/\*\*/g, '')];
if (!tokens) {
  if (!inventory.calls.length) lines.push('No recognized calls. Check for wrappers or dynamically selected models.');
  lines.push('', 'Source files alone cannot establish spend.',
    'For a cost estimate, run “Reduce AI Costs: Compare Local Pricing and Usage”.');
}
parentPort.postMessage(lines.join('\n'));
