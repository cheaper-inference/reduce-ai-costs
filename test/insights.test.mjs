import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scan } from '../skills/reduce-ai-costs/scripts/scan.mjs';
import { insights } from '../skills/reduce-ai-costs/scripts/insights.mjs';

test('source signals identify specific opportunities and never copy prompts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'reduce-insights-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await writeFile(join(dir, 'app.py'), [
    'client = OpenAI(max_retries=5)',
    'PREFIX = "' + 'do-not-copy'.repeat(110) + '"',
    'while pending:',
    '    client.responses.create(model="large", input=history, tools=[{"type":"function"}],',
    '        instructions=PREFIX, max_output_tokens=8192)',
    'client.responses.create(model="large", input=text, max_output_tokens=64)',
  ].join('\n'));
  await writeFile(join(dir, 'app.js'), [
    'const client = new OpenAI();',
    'for (const row of rows) {',
    '  client.responses.create({model:"medium", input: row});',
    '}',
    'client.responses.create({model:"medium", input: text});',
  ].join('\n'));
  const inventory = await scan(dir);
  const out = insights(inventory);
  const categories = line => out.filter(f => f.line === line && f.path === 'app.py').map(f => f.category).sort();
  assert.deepEqual(categories(4), ['agent_loops', 'long_context', 'output', 'prompt_caching', 'retries']);
  assert.deepEqual(categories(6), ['model_selection', 'retries']);
  assert.deepEqual(out.filter(f => f.path === 'app.js').map(f => [f.line, f.category]), [[3, 'batching']]);
  assert.doesNotMatch(JSON.stringify({inventory, out}), /do-not-copy|\$/);
});

test('usage signals ignore failed duplicates, cache omissions and ambiguous matches', () => {
  const inventory = { calls: [1, 2].map(line => ({model: 'large', path: 'app.js', line, features: []})) };
  const row = {model: 'large', input: 16001, output: 2050, fingerprint: 'redacted-hash'};
  const out = insights(inventory, {requests: [row, row, {...row, success: false}, {...row, path: 'app.js', line: 2}]});
  assert.deepEqual(out.filter(f => f.line === 0).map(f => f.category).sort(), ['duplicate_calls', 'long_context', 'output', 'retries']);
  assert.match(out.find(f => f.category === 'duplicate_calls').detail, /^1 of 3/);
  assert.equal(out.filter(f => f.line === 1).length, 0);
  assert.deepEqual(out.filter(f => f.line === 2).map(f => f.category).sort(), ['long_context', 'output']);
  assert.doesNotMatch(JSON.stringify(out), /redacted-hash|\$/);
});

test('aggregates cannot establish per-request context, response size or cache hits', () => {
  const inventory = {calls: [{model: 'large', path: 'app.js', line: 1, features: []}]};
  const row = {model: 'large', input: 1000000, output: 500000, cache_read: 0};
  assert.deepEqual(insights(inventory, {models:[row]}), []);
  const out = insights(inventory, {requests:[row, row]});
  assert.deepEqual(out.map(f => f.category).sort(), ['long_context','output','prompt_caching']);
  assert.ok(out.every(f => f.path === 'app.js' && f.line === 1 && f.action));
});

test('keeps different providers and routes separate even when fingerprints match', () => {
  const inventory = {calls: [{model: 'large', provider: 'openai', path: 'app.js', line: 1, features: []}]};
  const row = {model: 'large', input: 100, output: 50, fingerprint: 'redacted-hash'};
  const out = insights(inventory, {requests:[
    {...row, provider: 'openai'}, {...row, provider: 'cheaper-inference', output: 5000},
  ]});
  assert.deepEqual(out.map(f => [f.category, f.line]), [['output', 0]]);
});
