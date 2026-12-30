import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const catalog = JSON.parse(await readFile(new URL('../examples/shop/catalog.json', import.meta.url)));
const model = catalog.models[0].id;
const client = [
  'import OpenAI from "openai";',
  'import { trackUsage } from "reduce-ai-costs";',
  'const client = new OpenAI();',
  'trackUsage(client);',
  'export const run = () => client.chat.completions.create({model:"gpt-5.4-mini",messages:[]});',
  '// private instruction',
].join('\n');
const row = { model, input: 1000000, output: 1000000 };
const use = ['--usage', 'data.json'];
const apply = ['--model', model, '--apply'];

async function setup(t, prices = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'savings app '));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const read = (name = 'app.mjs') => readFile(join(cwd, name), 'utf8');
  const write = (name, data) => writeFile(join(cwd, name), typeof data === 'string' ? data : JSON.stringify(data));
  await write('rates.json', { models: [{ ...catalog.models[0], ...prices }] });
  await write('app.mjs', client);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--catalog', 'rates.json'],
    { cwd, encoding: 'utf8', timeout: 10000 });
  const json = (...args) => {
    const out = run(...args, '--json');
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  return { read, write, run, json };
}

test('without usage show scenarios instead of a bill or patch', async t => {
  const { json, run } = await setup(t);
  assert.equal(json('audit').totals, null);
  assert.match(run().stdout, /each \$1,000[\s\S]+\$300 less/);
  assert.equal(json('save').candidates.length, 0);
  assert.equal(run('save', ...apply).status, 1);
  assert.equal(run('save', '--apply', ...use).status, 1);
});

test('a spend estimate needs a recognized model and positive list spend', async t => {
  const { run, json } = await setup(t);
  const estimate = ['estimate', '--model', model, '--spend'];
  const result = json(...estimate, '1000');
  assert.equal(result.priceOnly, true);
  assert.equal(result.monthlyUsd.maxSavings, 300);
  assert.equal(result.monthlyUsd.minSavings, 300);
  assert.doesNotMatch(JSON.stringify(result), /app\.mjs|private instruction/);
  for (const invalid of ['0', '-1', 'NaN', '1e10', 'Infinity']) assert.equal(run(...estimate, invalid).status, 1);
  assert.equal(run('estimate', '--model', 'unknown', '--spend', '1').status, 1);
});

test('ranges include possible losses when only input is cheaper', async t => {
  const { json, run } = await setup(t, { output_per_million: 9 });
  const args = ['estimate', '--model', model, '--spend', '1000'];
  assert.equal(json(...args).monthlyUsd.minSavings, -1000);
  assert.equal(json(...args).monthlyUsd.maxSavings, 300);
  assert.match(run(...args).stdout, /\$1,000 more to \$300 less/);
});

test('recorder format produces an accurate sample preview and an opt-in single-file patch', async t => {
  const { write, read, json, run } = await setup(t);
  await write('ai-usage.jsonl', JSON.stringify({ model, provider: 'openai', endpoint: 'chat',
    usage: { input: 9000, output: 1000, cache_read: 0, cache_write: 0 } }) + '\n');
  const sample = json('save');
  assert.equal(sample.sampleOnly, true);
  assert.equal(sample.candidates.length, 1);
  assert.ok(Math.abs(sample.estimatedSavingsUsd - 0.003375) < 1e-10);
  assert.match(run('save').stdout, /\$0\.01125 → \$0\.007875/);
  assert.doesNotMatch(JSON.stringify(sample), /private instruction/);
  assert.equal(run('save', ...apply).status, 1);
  assert.equal(await read(), client);
  const args = ['save', '--usage', 'ai-usage.jsonl', '--days', '3'];
  assert.ok(Math.abs(json(...args).estimatedSavingsUsd - 0.03375) < 1e-10);
  assert.equal(json(...args, ...apply).applied, 'app.mjs');
  assert.match(await read(), /CHEAPER_INFERENCE_ENABLED !== "1"/);
  assert.match(await read(), /trackUsage\(client\);/);
  assert.equal(run(...args, ...apply).status, 1);
});

test('a free or cheaper negotiated rate and break-even traffic never qualify', async t => {
  const { write, json, read, run } = await setup(t);
  for (const current_usd of [0, 2, 3.675]) {
    await write('data.json', { models: [{ ...row, current_usd }] });
    assert.equal(json('save', ...use).candidates.length, 0);
    assert.equal(run('save', ...use, ...apply).status, 1);
  }
  assert.equal(await read(), client);
});

test('same model across files requires attribution and an explicit file selection if both qualify', async t => {
  const { write, read, run, json } = await setup(t);
  await write('second.mjs', client);
  await write('data.json', { models: [row] });
  assert.equal(json('save', ...use, '--file', 'app.mjs').candidates.length, 0);
  await write('data.json', { models: [{ ...row, path: 'app.mjs' }, { ...row, path: 'second.mjs', current_usd: 7 }] });
  const preview = json('save', ...use);
  assert.deepEqual(preview.candidates.map(c => c.path), ['second.mjs', 'app.mjs']);
  assert.equal(run('save', ...use, ...apply).status, 1);
  assert.equal(json('save', ...use, ...apply, '--file', 'second.mjs').applied, 'second.mjs');
  assert.equal(await read(), client);
});

test('a failed, oversized, stale or unattributed row blocks the whole client', async t => {
  const { write, json, read } = await setup(t, { input_token_price_threshold: 10000 });
  const good = { model, input: 500, output: 3, path: 'app.mjs' };
  for (const other of [{ success: false }, { input: 10001 }, { path: 'missing.js' },
    { endpoint: 'responses' }, { model: 'unknown' }, { model: 'unknown', path: './app.mjs' }]) {
    await write('data.json', { requests: [good, { ...good, ...other }] });
    const preview = json('save', ...use);
    assert.equal(preview.coverage.comparedRequests, 1);
    assert.equal(preview.candidates.length, 0, JSON.stringify(other));
  }
  assert.equal(await read(), client);
});

test('save can use a model map to rule out an unrelated caller but never patches a mapped expression', async t => {
  const { write, json, run, read } = await setup(t);
  const dynamic = client.replace('model:"gpt-5.4-mini"', 'model:process.env.MODEL');
  await write('other.ts', dynamic);
  await write('data.json', { models: [row] });
  const args = ['save', ...use, '--model-map', 'map.json'];
  assert.deepEqual(json('save', ...use).candidates, []);
  await write('map.json', { MODEL: model });
  assert.deepEqual(json(...args).candidates, []);
  assert.equal(run(...args, ...apply).status, 1);
  await write('map.json', { MODEL: 'gpt-other' });
  assert.deepEqual(json(...args).candidates.map(c => c.path), ['app.mjs']);
  assert.equal(json(...args, ...apply).applied, 'app.mjs');
  assert.equal(await read('other.ts'), dynamic);
});
