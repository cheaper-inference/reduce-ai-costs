import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scan } from '../skills/reduce-ai-costs/scripts/scan.mjs';
import { compare } from '../skills/reduce-ai-costs/scripts/compare.mjs';
import { normalizeUsage } from '../skills/reduce-ai-costs/scripts/imports.mjs';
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

const inventory = { files: 1, warnings: [], sdks: ['openai'], calls: [{
  path: 'app.py', line: 12, model: 'test', provider: 'openai', endpoint: 'chat', sdk: 'openai',
  features: ['tools'], hints: { inLoop: true },
}] };
const model = { id: 'test', model_type: 'text', features: ['tool-use'], supported_endpoints: ['/v1/chat/completions'],
  input_per_million: 1, output_per_million: 4, cache_read_per_million: .25,
  reference_input_per_million: 2, reference_output_per_million: 8, reference_cache_read_per_million: .5 };
const request = { model: 'test', provider: 'openai', endpoint: 'chat',
  input: 20000, cache_read: 0, output: 3000, fingerprint: 'private-fingerprint' };
function findings(usage, source = inventory, prices = model) {
  const report = compare(source, { models: [prices] }, usage);
  const before = JSON.stringify(report);
  const result = insights(source, usage, report.rows);
  assert.equal(JSON.stringify(report), before);
  return Object.fromEntries(result.map(item => [item.category, item]));
}

test('overlapping experiments report sample evidence independently from projected pricing', () => {
  const out = findings({ days: 1, requests: [request, request, request] });
  assert.deepEqual(out.duplicate_calls.evidence, { requests: 2, tokens: 46000, sampleUsd: .128, basis: 'list' });
  assert.deepEqual(out.agent_loops.evidence, { requests: 3, tokens: 69000, sampleUsd: .192, basis: 'list' });
  assert.deepEqual(out.prompt_caching.scenario, { tokens: 2048, sampleUsd: .003072, basis: 'list' });
  assert.deepEqual(out.long_context.scenario, { tokens: 12000, sampleUsd: .024, basis: 'list' });
  assert.deepEqual(out.output.scenario, { tokens: 2856, sampleUsd: .022848, basis: 'list' });
  assert.match(out.agent_loops.diff, /tokens_used >= token_budget/);
  assert.match(out.duplicate_calls.detail, /46,000 tokens in the sample.*\$0.128/);
  assert.match(out.prompt_caching.detail, /before write costs/);
  assert.doesNotMatch(JSON.stringify(out), /private-fingerprint|month|year/);
});

test('reported per-request charges are retained without inferring a negotiated token rate', () => {
  const billed = { ...request, current_usd: .01 };
  const out = findings({ requests: [billed, billed, { ...billed, success: false, current_usd: .002 }] });
  assert.deepEqual(out.duplicate_calls.evidence, { requests: 1, tokens: 23000, sampleUsd: .01, basis: 'reported' });
  assert.deepEqual(out.retries.evidence, { requests: 1, tokens: 23000, sampleUsd: .002, basis: 'reported' });
  assert.equal(out.agent_loops.evidence.requests, 2);
  assert.deepEqual(out.long_context.scenario, { tokens: 8000 });
  assert.deepEqual(out.prompt_caching.scenario, { tokens: 1024 });
  assert.doesNotMatch(JSON.stringify(out), /list rates/);
});

test('cache suggestions need observed zeros and cannot manufacture a missing cache rate', () => {
  const line = cache_read => JSON.stringify({ provider: 'openai', endpoint: 'chat', model: 'test',
    usage: { input: 4096, output: 125, cache_read } });
  const logs = (...values) => normalizeUsage(values.map(line).join('\n'));
  assert.equal(findings(logs(0, undefined)).prompt_caching, undefined);
  const out = findings(logs(0, 0, 12), inventory, { ...model, reference_cache_read_per_million: null });
  assert.deepEqual(out.prompt_caching.scenario, { tokens: 1024 });
  assert.doesNotMatch(out.prompt_caching.detail, /\$/);
  const cached = { ...request, input: 500, cache_read: 18000 };
  assert.equal(findings({ requests: [cached] }).long_context.scenario, undefined);
});

test('ambiguous or excluded calls cannot gain attributed dollar estimates or example edits', () => {
  const unknown = { ...inventory.calls[0], path: 'other.js', model: null, hints: {} };
  const ambiguous = findings({ requests: [request, request] }, { ...inventory, calls: [...inventory.calls, unknown] });
  assert.equal(ambiguous.duplicate_calls.path, '');
  assert.equal(ambiguous.duplicate_calls.diff, undefined);
  assert.equal(ambiguous.duplicate_calls.evidence.sampleUsd, undefined);
  assert.equal(ambiguous.agent_loops.evidence, undefined);
  const oversized = findings({ requests: [request, request] }, inventory, { ...model, input_token_price_threshold: 16000 });
  assert.doesNotMatch(JSON.stringify(oversized), /sampleUsd|\$/);
  const other = { ...request, unsupported: 'batch pricing' };
  assert.equal(findings({ requests: [request, other] }).duplicate_calls, undefined);
});
