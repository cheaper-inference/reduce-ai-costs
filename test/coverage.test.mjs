import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compare, validateUsage } from '../skills/reduce-ai-costs/scripts/compare.mjs';
import { render } from '../skills/reduce-ai-costs/scripts/report.mjs';
import { buildBrowserHTML } from '../web/build.mjs';

const call = { model: 'm', endpoint: 'chat', sdk: 'openai', provider: 'openai',
  path: 'private-app.py', line: 3, features: [] };
const model = { id: 'm', supported_endpoints: ['/v1/chat/completions'], model_type: 'text',
  reference_input_per_million: 2, reference_output_per_million: 6,
  input_per_million: 1, output_per_million: 4, input_token_price_threshold: 8000 };
const request = { model: 'm', input: 1000, output: 100, current_usd: 0.008 };
const audit = (usage, calls = [call]) => compare({ warnings: [], calls, sdks: [], files: calls.length },
  { models: [model] }, usage);

test('one long request leaves all 99 ordinary requests eligible and shows uncovered spend', () => {
  const report = audit({ requests: [...Array(99).fill(request), { ...request, input: 8001, current_usd: 2 }] });
  assert.equal(report.coverage.comparedRequests, 99);
  assert.equal(report.coverage.requests, 100);
  assert.equal(report.coverage.excludedRows, 1);
  assert.equal(report.coverage.knownUsd, report.totals.current + 2);
  assert.equal(report.sampleOnly, true);
  assert.match(render(report), /99 of 100 requests/);
  assert.doesNotMatch(render(report), /month|year/i);
});

test('separately attributed endpoints are priced independently of unsupported usage', () => {
  const calls = [call, { ...call, endpoint: 'responses', line: 7 }];
  const report = audit({ days: 3, requests: [{ ...request, endpoint: 'chat' }, { ...request, endpoint: 'responses' }] }, calls);
  assert.equal(report.coverage.comparedRequests, 1);
  assert.equal(report.totals.current, 0.08);
  assert.equal(report.coverage.knownUsd, 0.16);
  assert.match(render(report), /12 months/);
  assert.equal(audit({ models: [request] }, calls).totals, null);
});

test('a bill without source is a price comparison with no compatibility claims', () => {
  const result = audit({ models: [request] }, []);
  assert.equal(result.rows[0].priceOnly, true);
  assert.equal(result.totals.current, request.current_usd);
  assert.match(render(result), /Price only/);
  assert.doesNotMatch(render(result), /✓|migration preview/);
  assert.equal(audit({ models: [{ ...request, endpoint: 'responses' }] }, []).totals, null);
  assert.equal(audit({ models: [{ ...request, provider: 'cheaper-inference' }] }, []).totals, null);
});

test('overlapping aggregate traffic is rejected regardless of ordering or routing key', () => {
  const split = { ...request, endpoint: 'chat' };
  for (const other of [request, { ...request, path: 'lib.py' }, { ...split, provider: 'openai' }]) {
    for (const models of [[split, other], [other, split]]) assert.throws(() => validateUsage({ models }), /Overlapping/);
  }
  validateUsage({ models: [split, { ...request, endpoint: 'messages' }] });
  validateUsage({ models: [request, { ...request, unsupported: 'batch pricing' }] });
});

test('the CLI discovers one export, avoids duplicate imports, and writes a shareable summary without paths', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'cost-coverage-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../bin.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 5000 });
  await writeFile(join(cwd, call.path), 'from openai import OpenAI\nclient = OpenAI()\nclient.chat.completions.create(model="private-model-id")');
  await writeFile(join(cwd, 'rates.json'), JSON.stringify({ models: [{ ...model, id: 'private-model-id' }] }));
  const usage = 'model,input,output,current_usd\nprivate-model-id,1000000,500000,10\n';
  const args = ['--catalog', 'rates.json', '--json'];
  await writeFile(join(cwd, 'usage.csv'), usage);
  assert.deepEqual(JSON.parse(run('--usage-template').stdout).models[0], { model: 'private-model-id', input: null, output: null });
  const report = run(...args, '--share-html', 'summary.html');
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).totals.savings, 7);
  const html = await readFile(join(cwd, 'summary.html'), 'utf8');
  assert.doesNotMatch(html, /private-app|private-model-id|usage.csv/);
  assert.match(html, /Model 1/);
  assert.match(html, /\$84 saved/);
  assert.equal(run(...args, '--html', 'summary.html').status, 1);
  assert.equal(JSON.parse(run(...args, '--no-discover').stdout).totals, null);
  await writeFile(join(cwd, 'ai-usage.csv'), usage);
  assert.equal(JSON.parse(run(...args).stdout).totals, null);
  assert.equal(JSON.parse(run(...args, '--usage', 'ai-usage.csv').stdout).totals.savings, 7);
});

test('published calculator matches the current pricing and import logic', async () => {
  const published = await readFile(new URL('../docs/index.html', import.meta.url), 'utf8');
  assert.ok(published === await buildBrowserHTML(), 'Regenerate the browser calculator with npm run build:web');
});
