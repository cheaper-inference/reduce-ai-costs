// All source and bill fixtures are synthetic. Only temporary files are changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const resolve = file => fileURLToPath(new URL('../' + file, import.meta.url));
import { spawnSync } from 'node:child_process';

const cli = resolve('bin.mjs');
const catalog = resolve('examples/shop/catalog.json');
const example = readFileSync(resolve('examples/shop/checkout.py'), 'utf8');
const model = 'gpt-5.4-mini';
const billHeader = 'provider,model,path,prompt_tokens,completion_tokens,request_count,cost_usd';
const checkoutBill = 'openai,gpt-5.4-mini,checkout.py,4800000000,1600000000,10000000,6000';
const supportBill = 'openai,gpt-5.4-mini,support.py,1600000000,400000000,4000000,3000';
const csv = (...rows) => [billHeader, ...rows, ''].join('\n');
const fixed = `import OpenAI from 'openai';
const client = new OpenAI();
export function run(messages) {
  return client.chat.completions.create({model: 'gpt-5.4-mini', messages});
}
`;
const dynamic = fixed.replace('run(messages)', 'run(model, messages)').replace("model: 'gpt-5.4-mini'", 'model');
const log = JSON.stringify({provider: 'openai', endpoint: 'chat', model,
  usage: {input: 9000, output: 1000, cache_read: 0, cache_write: 0}}) + '\n';

function fixture(t, files, usage = 'usage.csv') {
  const dir = mkdtempSync(join(tmpdir(), 'route-review-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return (command, ...flags) => {
    const args = [cli, command, '--json', '--catalog', catalog, '--usage', usage, ...flags];
    const child = spawnSync(process.execPath, args, {cwd: dir, encoding: 'utf8', timeout: 10000});
    assert.equal(child.status, 0, child.error?.message || child.stderr);
    return JSON.parse(child.stdout);
  };
}

test('Control — when billing format is explicit, only support is worth moving', t => {
  const run = fixture(t, {'checkout.py': example, 'support.py': example.replace('shipping_assistant', 'support'),
    'usage.csv': csv(checkoutBill, supportBill)});
  const audit = run('audit', '--format', 'openai');
  assert.equal(audit.totals.current, 9000);
  assert.equal(audit.totals.estimated, 9660);
  assert.equal(audit.totals.savings, -660);
  assert.equal(audit.plan.savings, 900);
  assert.deepEqual(audit.plan.candidates, [{ path: 'support.py', model, savings: 900 }]);
  assert.deepEqual(audit.rows.filter(r => r.patchable).map(r => r.calls[0].path), ['support.py']);
  const save = run('save', '--format', 'openai');
  assert.deepEqual(save.candidates.map(c => c.path), ['support.py']);
  assert.equal(save.estimatedSavingsUsd, 900);
});

test('Auto import must not offer a patch after silently discarding a reported charge', t => {
  const run = fixture(t, {'checkout.py': example, 'usage.csv': csv(checkoutBill)});
  assert.equal(run('audit', '--format', 'openai').totals.savings, -1560);
  const result = run('save');
  assert.deepEqual(result.candidates.map(c => c.path), [],
    'A $7,560 estimate exceeds the $6,000 charge. Require confirmation if the format is ambiguous.');
});

test('An unresolved caller can own the usage even when another file has a literal model', t => {
  const run = fixture(t, {'fixed.mjs': fixed, 'dynamic.mjs': dynamic, 'usage.jsonl': log}, 'usage.jsonl');
  const audit = run('audit');
  assert.ok(audit.rows.some(r => r.model === null), 'Fixture must include a dynamic model.');
  assert.deepEqual(run('save').candidates.map(c => c.path), [],
    'This log lacks a call site. It cannot establish that fixed.mjs generated the traffic.');
});

test('Control — explicit route attribution lets the matched file qualify', t => {
  const attributed = JSON.stringify({...JSON.parse(log), path: 'fixed.mjs'}) + '\n';
  const run = fixture(t, {'fixed.mjs': fixed, 'dynamic.mjs': dynamic, 'usage.jsonl': attributed}, 'usage.jsonl');
  assert.deepEqual(run('save').candidates.map(c => c.path), ['fixed.mjs']);
});

test('A repeat audit recognizes the original route of a generated, default-off Node patch', t => {
  const run = fixture(t, {'fixed.mjs': fixed, 'usage.jsonl': log}, 'usage.jsonl');
  assert.equal(run('audit').coverage.comparedRequests, 1);
  assert.equal(run('save', '--model', model, '--apply').applied, 'fixed.mjs');
  const after = run('audit');
  assert.equal(after.coverage.comparedRequests, 1,
    'Preserve the direct-provider baseline after patching, and label the conditional route separately.');
});
