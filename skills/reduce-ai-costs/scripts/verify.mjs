import { parseArgs } from 'node:util';
import { stat } from 'node:fs/promises';
import { compare, validateUsage } from './compare.mjs';
import { normalizeUsage } from './imports.mjs';
import { money } from './report.mjs';

const help = `reduce-ai-costs verify [--before FILE] [--after FILE] [--days N] [--catalog FILE] [--json]
Compare two request logs for matching model, endpoint and optional source path.
Defaults to ai-usage-before.jsonl and ai-usage-after.jsonl in this directory.
Use trackUsage(client, { verify: true }) or track_usage(client, verify=True).
--days N describes each complete file. It does not filter dates or project savings.
Use current_usd throughout for reported costs. For token-only logs this downloads
one public catalog for estimates, or uses --catalog FILE offline. No inference.`;

const buckets = ['input', 'output', 'cache_read', 'cache_write'];
const rate = (x, n) => n > 0 && x !== null ? x / n : null;

function summarize(records, cost) {
  const tokens = {};
  for (const key of buckets) {
    tokens[key] = records.reduce((sum, r) => sum + (r[key] ?? 0), 0);
    if (!Number.isSafeInteger(tokens[key])) throw new Error('Unsafe token total. Split the log.');
  }
  const outcomes = records.filter(r => r.success !== undefined);
  const successes = outcomes.filter(r => r.success).length;
  const times = records.filter(r => r.success !== false && r.latency_ms !== undefined)
    .map(r => r.latency_ms).sort((a, b) => a - b);
  const percentile = q => times.length ? times[Math.ceil(times.length * q) - 1] : null;
  return { requests: records.length, tokens, costUsd: cost, knownOutcomes: outcomes.length,
    successes, failures: outcomes.length - successes,
    failureRate: outcomes.length === records.length ? rate(outcomes.length - successes, records.length) : null,
    costPerSuccessUsd: outcomes.length === records.length ? rate(cost, successes) : null,
    timed: times.length, p50Ms: percentile(.5), p95Ms: percentile(.95) };
}

// Only token-only pairs reach this function. Price both with the same snapshot
// using the original provider namespace for aliases, even on the pilot side.
function estimate(records, catalog, pilot) {
  if (!catalog || records.some(r => r.success === false)) return null;
  const requests = records.map(({ model, endpoint, input, output, cache_read, cache_write }) =>
    ({ model, endpoint, input, output, cache_read, cache_write,
      provider: endpoint === 'messages' ? 'anthropic' : 'openai' }));
  const priced = compare({ warnings: [], files: 0, sdks: [], calls: [] }, catalog, { requests });
  if (priced.coverage.comparedRequests !== requests.length) return null;
  return pilot ? priced.totals.estimated : priced.totals.current;
}

export function verifyReport(before, after, catalog) {
  const groups = new Map();
  for (const [side, usage] of [['before', before], ['after', after]]) {
    if (!validateUsage(usage).requests) throw new Error('Use request logs, not model totals, for verification.');
    for (const r of usage.requests) {
      if (!['chat', 'messages', 'responses', 'embeddings'].includes(r.endpoint) ||
          (side === 'after' ? r.provider !== 'cheaper-inference' :
            r.provider !== (r.endpoint === 'messages' ? 'anthropic' : 'openai')))
        throw new Error('Expected a direct OpenAI or Anthropic control and a Cheaper Inference pilot. Check provider and endpoint on each request.');
      const key = JSON.stringify([r.model, r.endpoint, r.path]);
      if (!groups.has(key)) groups.set(key, { model: r.model, endpoint: r.endpoint, path: r.path, before: [], after: [] });
      groups.get(key)[side].push(r);
    }
  }
  if (before.days !== after.days) throw new Error('Use logs from equal periods.');
  const rows = [];
  for (const { model, endpoint, path, before: a, after: b } of groups.values()) {
    const both = [...a, ...b];
    const billed = both.every(r => r.current_usd !== undefined);
    let issue = null;
    if (!a.length || !b.length) issue = 'unmatched route';
    else if (both.some(r => r.unsupported)) issue = 'unsupported usage';
    else if (!billed && both.some(r => r.current_usd !== undefined)) issue = 'incomplete reported charges';
    else if (!billed && both.some(r => r.success === false)) issue = 'failed requests require reported charges';
    const cost = (records, pilot) => issue ? null : billed
      ? records.reduce((sum, r) => sum + r.current_usd, 0) : estimate(records, catalog, pilot);
    const old = summarize(a, cost(a, false)), current = summarize(b, cost(b, true));
    const priced = old.costUsd !== null && current.costUsd !== null;
    if (!priced && !issue) issue = catalog ? 'unavailable rates or limits exceeded' : 'catalog required';
    const perSuccess = priced && old.costPerSuccessUsd !== null && current.costPerSuccessUsd !== null;
    rows.push({ model, endpoint, path, before: old, after: current,
      issue,
      basis: priced ? (billed ? 'reported' : 'catalog') : null,
      // Raw totals include changes in traffic. Per-success cost includes any reported failed attempts.
      spendDeltaUsd: priced ? current.costUsd - old.costUsd : null,
      savingsPerSuccessUsd: perSuccess ? old.costPerSuccessUsd - current.costPerSuccessUsd : null });
  }
  return { days: before.days ?? null, rows, matched: rows.filter(r => !r.issue).length,
    note: 'Differences reflect the recorded traffic, including token mix and retries. Compare equivalent tasks and check coverage and quality before expanding.' };
}

function render(report) {
  const text = ['Control → Cheaper Inference pilot · ' + (report.days ? report.days + ' complete days each' : 'samples'),
    report.matched + ' of ' + report.rows.length + ' routes priced. ' + report.source];
  const ms = x => x === null ? 'unknown' : Number(x.toFixed(2)) + ' ms';
  const pct = x => x === null ? 'unknown' : Number((100 * x).toFixed(2)) + '%';
  for (const row of report.rows) {
    const { before: a, after: b } = row;
    const pair = fn => fn(a) + ' → ' + fn(b);
    text.push('', [row.model, row.endpoint, row.path && JSON.stringify(row.path)].filter(Boolean).join(' · '),
      'Requests  ' + pair(r => r.requests),
      'Tokens (ordinary input / output / cache read / cache write)  ' + pair(r => buckets.map(k => r.tokens[k]).join(' / ')),
      'Failure rate  ' + pair(r => pct(r.failureRate) + ' (' + r.knownOutcomes + ' known outcomes)'),
      'Latency p50 / p95  ' + pair(r => ms(r.p50Ms) + ' / ' + ms(r.p95Ms) + ' (' + r.timed + ' timed)'));
    if (row.issue) { text.push('Cost comparison withheld · ' + row.issue); continue; }
    text.push((row.basis === 'reported' ? 'Reported token charges' : 'Catalog estimate only') +
      '  ' + pair(r => money(r.costUsd)) + ' (volume can differ)',
      'Cost per successful request  ' + pair(r => money(r.costPerSuccessUsd)));
    const difference = row.savingsPerSuccessUsd;
    if (difference !== null) text.push(difference === 0 ? 'Same cost per success.' :
      money(Math.abs(difference)) + (difference > 0 ? ' less' : ' more') + ' per success.');
  }
  return [...text, '', report.note].join('\n');
}

export async function verify(argv, input, readCatalog) {
  const string = { type: 'string' };
  const { values: args } = parseArgs({ args: argv, options: {
    before: string, after: string, days: string, catalog: string, json: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (args.help) return console.log(help);
  const paths = [args.before ?? 'ai-usage-before.jsonl', args.after ?? 'ai-usage-after.jsonl'];
  const days = args.days === undefined ? undefined : Number(args.days);
  if (days !== undefined && (!Number.isSafeInteger(days) || days <= 0)) throw new Error('Use a positive whole number for --days.');
  const files = await Promise.all(paths.map(p => stat(p))).catch(() => { throw new Error('Supply both logs with --before and --after. See verify --help.'); });
  if (files[0].dev === files[1].dev && files[0].ino === files[1].ino)
    throw new Error('Choose distinct control and pilot logs.');
  const data = await Promise.all(paths.map(async p => normalizeUsage(await input(p), { days, strictRoutes: true })));
  let report = verifyReport(...data);
  report.source = 'Local logs only.';
  if (report.rows.some(r => r.issue === 'catalog required')) {
    try {
      const { catalog, source } = await readCatalog(args.catalog);
      report = verifyReport(...data, catalog);
      report.source = source + ' · catalog estimates are not billed costs.';
    } catch {
      report.source = 'Pricing unavailable. No missing charges estimated.';
    }
  }
  console.log(args.json ? JSON.stringify(report, null, 2) : render(report));
  if (report.matched !== report.rows.length) process.exitCode = 2;
}
