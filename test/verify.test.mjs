import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { verifyReport } from '../skills/reduce-ai-costs/scripts/verify.mjs';
import { trackUsage } from '../track.mjs';

const cli = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const snapshot = fileURLToPath(new URL('../examples/shop/catalog.json', import.meta.url));
const catalog = JSON.parse(await readFile(snapshot, 'utf8'));
const control = { model: 'gpt-5.4-mini', provider: 'openai', endpoint: 'chat', input: 4800, output: 1600,
  path: 'src/app.ts', success: true, latency_ms: 30 };
const pilot = { ...control, provider: 'cheaper-inference', latency_ms: 50 };
const sample = (...requests) => ({ requests });

test('compares charges including failures, observed latency and cost per successful request', () => {
  const before = sample({ ...control, current_usd: 4 }, { ...control, success: false, current_usd: 1, latency_ms: 400 });
  const after = sample({ ...pilot, current_usd: 3 }, { ...pilot, current_usd: 3, latency_ms: 80 });
  const [row] = verifyReport(before, after).rows;
  assert.equal(row.basis, 'reported');
  assert.equal(row.before.costPerSuccessUsd, 5);
  assert.equal(row.before.failureRate, .5);
  assert.equal(row.before.p95Ms, 30);
  assert.equal(row.after.p50Ms, 50);
  assert.equal(row.after.p95Ms, 80);
  assert.equal(row.after.tokens.input, 9600);
  assert.equal(row.spendDeltaUsd, 1);
  assert.equal(row.savingsPerSuccessUsd, 2);
});

test('never discards a partial bill or assumes an unknown outcome, and refuses unsupported rows', () => {
  const result = (a, b) => verifyReport(sample(a), sample(b), catalog).rows[0];
  assert.equal(result({ ...control, current_usd: 0 }, pilot).issue, 'incomplete reported charges');
  assert.equal(result(control, { ...pilot, success: false }).basis, null);
  assert.equal(result(control, { ...pilot, unsupported: 'batch pricing' }).basis, null);
  assert.equal(result(control, { ...pilot, input: 0, output: 0 }).basis, null);
  const row = result({ ...control, success: undefined }, pilot);
  assert.equal(row.before.failureRate, null);
  assert.equal(row.savingsPerSuccessUsd, null);
  assert.equal(row.basis, 'catalog');
  assert.equal(row.after.costUsd, 0.00756);
  assert.equal(row.before.costUsd, 0.0108);
});

test('only compares matched providers, endpoints, paths, models and periods', () => {
  for (const patch of [{ model: 'other' }, { endpoint: 'responses' }, { path: undefined }]) {
    const result = verifyReport(sample(control), sample({ ...pilot, ...patch }), catalog);
    assert.equal(result.rows.length, 2);
    assert.equal(result.matched, 0);
  }
  assert.throws(() => verifyReport(sample(control), sample(control)), /pilot/);
  assert.throws(() => verifyReport({ days: 1, ...sample(control) }, sample(pilot)), /equal periods/);
  assert.throws(() => verifyReport({ models: [control] }, sample(pilot)), /request logs/);
  const anthropic = { ...control, provider: 'anthropic', endpoint: 'messages', model: 'claude-a' };
  const rates = { models: [{ ...catalog.models[0], id: 'anthropic/claude-a', supported_endpoints: ['/v1/messages'] }] };
  const result = verifyReport(sample(anthropic), sample({ ...anthropic, provider: pilot.provider }), rates);
  assert.equal(result.matched, 1);
});

async function setup(t) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'verify-')));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return { cwd, run: (...args) => spawnSync(process.execPath, [cli, 'verify', ...args], { cwd, encoding: 'utf8', timeout: 5000 }) };
}

test('CLI checks named logs, rejects duplicate inputs and preserves samples and privacy', async t => {
  const { cwd, run } = await setup(t);
  assert.equal(run('--help').status, 0);
  assert.equal(run('--days', '7').status, 1);
  for (const [name, row] of [['before', control], ['after', pilot]]) {
    await writeFile(join(cwd, 'ai-usage-' + name + '.jsonl'), JSON.stringify({ ...row, current_usd: name === 'before' ? 3 : 2,
      messages: ['private'], id: 'private-id' }) + '\n');
  }
  const result = run('--days', '7', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /private|https:/);
  assert.equal(JSON.parse(result.stdout).days, 7);
  assert.equal(JSON.parse(result.stdout).rows[0].savingsPerSuccessUsd, 1);
  assert.match(run().stdout, /\$1 less per success/);
  assert.equal(run('--after', 'ai-usage-before.jsonl').status, 1);
  assert.equal(run('--days', '-1').status, 1);
  await writeFile(join(cwd, 'ai-usage-after.jsonl'), JSON.stringify(pilot));
  assert.equal(run().status, 2);
});

test('recorder logs roundtrip through verify with explicitly labeled catalog estimates', async t => {
  const { cwd, run } = await setup(t);
  for (const [name, host] of [['before', 'api.openai.com'], ['after', 'api.cheaperinference.com']]) {
    const client = { baseURL: 'https://' + host + '/v1', chat: { completions: { create: async () => ({
      usage: { prompt_tokens: 4800, completion_tokens: 1600 } }) } } };
    const tracker = trackUsage(client, { verify: true, file: join(cwd, 'ai-usage-' + name + '.jsonl') });
    await client.chat.completions.create({ model: control.model, messages: ['private'] });
    await tracker.stop();
  }
  const output = run('--catalog', snapshot);
  assert.equal(output.status, 0, output.stderr + output.stdout);
  assert.match(output.stdout, /Catalog estimate only/);
  assert.match(output.stdout, /0.00324 less per success/);
  assert.doesNotMatch(output.stdout, /private|Reported token charges/);
});

test('verification rejects discarded or conflicting paths and inferred providers', async t => {
  const { cwd, run } = await setup(t);
  const log = (side, row) => writeFile(join(cwd, 'ai-usage-' + side + '.jsonl'), JSON.stringify(row) + '\n');
  await log('after', { ...pilot, path: undefined });
  for (const override of [{ path: 'src/private call.ts' }, { path: undefined, sourcePath: 'private.go' },
    { callsitePath: 'private.py' }, { path: undefined, provider: undefined, object: 'chat.completion' }]) {
    await log('before', { ...control, ...override });
    const result = run('--catalog', snapshot);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Verification requires/);
    assert.doesNotMatch(result.stdout + result.stderr, /private/);
  }
  await log('before', { ...control, path: undefined });
  assert.equal(run('--catalog', snapshot).status, 0);
});
