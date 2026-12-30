import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverUsage, normalizeUsage } from '../skills/reduce-ai-costs/scripts/imports.mjs';
import { compare, validateUsage } from '../skills/reduce-ai-costs/scripts/compare.mjs';

const read = (raw, options) => validateUsage(normalizeUsage(typeof raw === 'string' ? raw : JSON.stringify(raw), options));
const aggregate = { model: 'test', input: 10, output: 4 };
const base = { model: 'test', input_tokens: 10, output_tokens: 4 };

test('retains canonical validation, including unknown fields and duplicate routes', () => {
  const usage = { days: 3, models: [aggregate] };
  assert.deepEqual(read(usage), usage);
  assert.deepEqual(read({ requests: [aggregate, aggregate] }, { days: 1 }), { requests: [aggregate, aggregate], days: 1 });
  for (const bad of [{ models: [{ ...aggregate, prompt: 'private' }] }, { models: [aggregate, aggregate] },
    { requests: [aggregate], models: [aggregate] }, { requests: [{ ...aggregate, input: '8' }] }]) assert.throws(() => read(bad));
  for (const opts of [{ days: 2 }, { format: 'other' }, { days: 0 }]) assert.throws(() => read(usage, opts));
});

test('OpenAI buckets count reads and writes once, aggregate by model, exclude batch and media', () => {
  const row = { ...base, object: 'organization.usage.completions.result', input_cached_tokens: 2,
    input_cache_write_tokens: 3, input_uncached_tokens: 5, batch: false, num_model_requests: 1 };
  const result = read({ has_more: false, data: [{ results: [row, { ...row, batch: true }] },
    { results: [] }, { results: [row, { ...row, input_audio_tokens: 2 }] }] }, { days: 2 });
  assert.deepEqual(result.models[0], { model: 'test', provider: 'openai', input: 10, output: 8, cache_read: 4, cache_write: 6 });
  assert.equal(result.models[1].unsupported, 'batch pricing');
  assert.equal(result.models[2].unsupported, 'media pricing');
  assert.equal(result.days, 2);
  assert.throws(() => read({ has_more: true, data: [{ results: [row] }] }), /Incomplete/);
  assert.throws(() => read([{ ...row, input_uncached_tokens: 4 }]), /Conflicting/);
  const only = read({ object: 'organization.usage.embeddings.result', model: 'emb', input_tokens: 12 });
  assert.equal(only.models[0].output, 0);
  assert.equal(only.models[0].endpoint, 'embeddings');
});

test('OpenAI exported CSV handles BOM, CRLF, quotes, newlines, aggregate zero cost and repeated rows', () => {
  const result = read('\uFEFFModel,Input Tokens,Output Tokens,Input Cached Tokens,Cost (USD),Project Name\r\n' +
    'gpt-4o,100,12,50,0,"hello ""a,b""\r\nworld"\r\ngpt-4o,10,2,1,.01,abc\r\n');
  assert.deepEqual(result, { models: [{ model: 'gpt-4o', input: 59, output: 14, cache_read: 51, current_usd: .01, provider: 'openai' }] });
});

test('native JSONL strips messages and outputs and avoids counting reasoning twice', () => {
  const item = { object: 'response', model: 'gpt-4o', id: 'private', status: 'completed', input: 'private',
    output: [{ text: 'private' }], usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 10 },
      output_tokens: 12, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 32 } };
  const chat = { object: 'chat.completion', model: 'demo', usage: { prompt_tokens: 22,
    prompt_tokens_details: { cached_tokens: 6 }, completion_tokens: 5 }, service_tier: 'flex', choices: ['private'] };
  const { requests } = read([item, chat].map(x => JSON.stringify(x)).join('\n\n'));
  assert.deepEqual(requests[0], { model: 'gpt-4o', provider: 'openai', input: 10, cache_read: 10,
    output: 12, endpoint: 'responses', success: true });
  assert.equal(requests[1].endpoint, 'chat');
  assert.equal(requests[1].input, 16);
  assert.equal(requests[1].unsupported, 'nonstandard service tier');
  assert.doesNotMatch(JSON.stringify(requests), /private/);
  assert.throws(() => read([item, item]), /Duplicate/);
});

test('Anthropic admin and Messages logs keep ordinary input exclusive, without duplicate TTL totals', () => {
  const usage = { output_tokens: 8, cache_read_input_tokens: 100, cache_creation_input_tokens: 23,
    cache_creation: { ephemeral_5m_input_tokens: 23, ephemeral_1h_input_tokens: 0 } };
  const model = 'claude-example';
  const { requests } = read({ type: 'message', model, usage: { ...usage, input_tokens: 3 } });
  assert.deepEqual(requests[0], { model, input: 3, output: 8, cache_read: 100, cache_write: 23,
    provider: 'anthropic', endpoint: 'messages' });
  const admin = { model, ...usage, uncached_input_tokens: 5, cache_creation_input_tokens: undefined,
    cache_creation: { ephemeral_5m_input_tokens: 23, ephemeral_1h_input_tokens: 19 } };
  const { models } = read({ data: [{ results: [admin] }] });
  assert.equal(models[0].cache_write, 42);
  assert.equal(models[0].input, 5);
  assert.match(models[0].unsupported, /extended cache/);
  assert.throws(() => read([{ ...admin, cache_creation_input_tokens: 32 }]), /Conflicting/);
});

test('OpenRouter activity and generation logs select one token basis and one billed amount', () => {
  const csv = 'generation_id,model_permaslug,cost_total,tokens_prompt,tokens_completion,tokens_reasoning,cost_web_search\n' +
    'private,openai/model,0.010,60,12,7,0\nother,openai/model,0.02,10,7,2,0.01';
  const { requests } = read(csv);
  assert.deepEqual(requests[0], { model: 'openai/model', input: 60, output: 12, current_usd: 0.01, provider: 'openrouter' });
  assert.match(requests[1].unsupported, /hosted tool/);
  const { models } = read({ data: [{ model: 'openai/test', model_permaslug: 'openai/test-2025', requests: 5,
    usage: 0.5, prompt_tokens: 20, completion_tokens: 2, byok_usage_inference: 0.1 }] });
  assert.equal(models[0].current_usd, 0.5);
  assert.match(models[0].unsupported, /BYOK/);
  const gen = read({ data: { model: 'openai/test', total_cost: 0.3, native_tokens_prompt: 20, native_tokens_cached: 15,
    native_tokens_completion: 11, tokens_prompt: 99, tokens_completion: 34 } });
  assert.deepEqual(gen.requests[0], { model: 'openai/test', input: 5, cache_read: 15, output: 11, current_usd: 0.3, provider: 'openrouter' });
});

test('Langfuse generation observations use disjoint buckets and avoid inferred spend', () => {
  const row = { type: 'GENERATION', model: 'demo', input: 'private', output: 'private', usageDetails: {
    input: 10, input_cached_tokens: 90, output: 4, output_reasoning_tokens: 5, total: 109 },
  calculatedTotalCost: 25.44, costDetails: { total: 19 }, latency: 0.012 };
  const { requests } = read({ data: [row, { ...row, providedCostDetails: { total: .08 }, model: 'demo2', level: 'ERROR' }] });
  assert.deepEqual(requests[0], { model: 'demo', input: 10, output: 9, cache_read: 90, latency_ms: 12 });
  assert.equal(requests[1].current_usd, .08);
  assert.equal(requests[1].success, false);
  const csv = 'type,model,usageDetails\nGENERATION,demo,"{""input"":5,""output"":12,""cache_read_input_tokens"":7}"';
  assert.deepEqual(read(csv).requests[0], { model: 'demo', input: 5, output: 12, cache_read: 7 });
});

test('OmniRoute call logs exclude dashboard cost and non-billable details', () => {
  const logs = [{ provider: 'openai', model: 'test', promptTokens: 30, completionTokens: 7, cachedTokens: 10,
    totalTokens: 37, costUsd: 0.3, latencyMs: 90, status: 'success', apiKeyId: 'private', metadata: { prompt: 'private' } }];
  assert.deepEqual(read({ logs }, { format: 'omniroute' }).requests[0], { model: 'test', provider: 'openai', input: 20, output: 7,
    cache_read: 10, latency_ms: 90, success: true });
  const row = { provider: 'unknown', model: 'test', tokens: { prompt_tokens: 40, completion_tokens: 3, cached_tokens: 30 },
    endpoint: '/v1/chat/completions', duration_ms: 320, status_code: 503 };
  assert.deepEqual(read({ history: [row] }).requests[0], { model: 'test', provider: 'unknown', input: 10, output: 3,
    cache_read: 30, endpoint: 'chat', latency_ms: 320, success: false });
});

test('token-only CSV preserves call sites and hashes and never prints malformed or private input', () => {
  const csv = 'model,input,output,path,line,fingerprint,success,latency_ms\nm1,5,12,src/a.ts,13,abcdef0123456789,true,42';
  assert.deepEqual(read(csv).requests[0], { model: 'm1', input: 5, output: 12, path: 'src/a.ts', line: 13,
    fingerprint: 'abcdef0123456789', success: true, latency_ms: 42 });
  for (const raw of ['{ "input": "private",bad }', 'model,input,output\nprivate,12', 'model,input,output\n"private,5,6',
    'model,input,output\n"private"oops,5,6', 'model,input,input\nprivate,1,1', csv.replace('abcdef0123456789', 'private'),
    { ...base, model: 'sk-private' }, { ...base, usageDetails: '{"private":' }, { ...base, provider: { private: true }, model: null }]) {
    assert.throws(() => read(raw), err => !err.message.includes('private'));
  }
});

test('refuses bad numbers, spend-only reports, incomplete coverage, mixed granularity and invalid totals', () => {
  for (const raw of ['', [], null, { model: 'test', cost_usd: 44 }, { model: 'test', total_tokens: 234 },
    { ...base, input_tokens: -1 }, { ...base, output_tokens: '' }, { ...base, input_tokens: true },
    { ...base, input_tokens: '123e1' }, { ...base, output_tokens: 3.5 }, { ...base, output_tokens: 1e18 },
    { ...base, input_cached_tokens: 11 }, { ...base, total_tokens: 40 }, { ...base, currency: 'EUR' },
    { ...base, input_tokens: 0, output_tokens: 0 }, { ...base, cost_usd: '-9' }, { ...base, cost_usd: '1e309' },
    [base, { ...base, cost_usd: .1 }], [base, { model: 'test', usage: base }],
    [{ ...base, input_tokens: Number.MAX_SAFE_INTEGER - 4 }, base]]) assert.throws(() => read(raw));
});

test('imported request usage flows into cost comparison without transmitting source content', () => {
  const data = read({ model: 'example', usage: { prompt_tokens: 100, completion_tokens: 20,
    prompt_tokens_details: { cached_tokens: 80 } }, billed_usd: .10 }, { days: 3 });
  const result = compare({ files: 0, sdks: [], warnings: [], calls: [] }, { models: [{ id: 'example',
    input_per_million: 100, output_per_million: 200, cache_read_per_million: 50, model_type: 'text' }] }, data);
  assert.equal(result.totals.current, 1);
  assert.equal(result.totals.estimated, .1);
});

test('discovery lists allowlisted local exports only and skips linked files and folders', async t => {
  const root = await mkdtemp(join(tmpdir(), 'usage-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['exports', 'private', 'logs']) await mkdir(join(root, dir));
  const allowed = ['usage.csv', 'exports/openai-usage-2026-05.csv', 'logs/omniroute-call-logs.jsonl', 'openrouter_activity.json'];
  for (const name of [...allowed, 'private/usage.csv', '.env', 'activity.log', 'usage-private.csv', 'logs/app.jsonl', 'traces.json'])
    await writeFile(join(root, name), 'invalid');
  await symlink(join(root, 'private'), join(root, 'billing'));
  await symlink(join(root, 'activity.log'), join(root, 'usage.json'));
  assert.deepEqual(await discoverUsage(root), allowed.map(n => join(...n.split('/'))).sort());
  await assert.rejects(discoverUsage(join(root, 'billing')), /symlink/);
});

test('OmniRoute native call logs keep zero-token failures isolated and ignore calculated cost', () => {
  const logs = 'model,provider,tokens_in,tokens_out,tokens_cache_read,tokens_cache_write,tokens_reasoning,status_code,duration_ms,cost_usd\n' +
    'example,openai,30,12,4,5,8,200,100,20\nexample,openai,0,0,0,0,0,503,20,0';
  assert.deepEqual(read(logs).requests, [
    { model: 'example', input: 21, output: 12, cache_read: 4, cache_write: 5, latency_ms: 100, success: true, provider: 'openai' },
    { model: 'example', input: 0, output: 0, cache_read: 0, latency_ms: 20, success: false, provider: 'openai' },
  ]);
  const model = { model: 'example', inputTokens: 20, cachedInputTokens: 17, outputTokens: 11, cachedInputTokensComplete: true };
  const dashboard = { summary: model, models: [model], providers: [model] };
  assert.deepEqual(read(dashboard).models, [{ model: 'example', input: 3, output: 11, cache_read: 17, provider: 'omniroute' }]);
  assert.equal(read({ models: [{ ...model, cachedInputTokensComplete: false }] }).models[0].unsupported, 'incomplete cache breakdown');
});

test('explicit pricing flags exclude off-tier exports, and ambiguous cache counts require a format', () => {
  const raw = { ...base, cached_tokens: 4 };
  assert.throws(() => read(raw), /Ambiguous cache/);
  assert.equal(read(raw, { format: 'openai' }).models[0].input, 6);
  assert.equal(read(raw, { format: 'anthropic' }).models[0].input, 10);
  for (const other of [{ inference_geo: 'us' }, { context_window: '200k-1m' }, { completion_window: '24h' }])
    assert.ok(read({ ...base, ...other }).models[0].unsupported);
});

test('native OpenAI embedding arrays count one usage object and omit vectors', () => {
  const data = [0, 1].map(index => ({ object: 'embedding', index, embedding: [0.123, 0.456] }));
  const usage = { prompt_tokens: 30, total_tokens: 30 };
  const { requests } = read({ model: 'embedding-01', object: 'list', data, usage });
  assert.deepEqual(requests, [{ model: 'embedding-01', provider: 'openai', input: 30, output: 0, endpoint: 'embeddings' }]);
});

test('OpenRouter native request includes costs once and rejects impossible reasoning subtotals', () => {
  const usage = { cost: .04, prompt_tokens: 100, completion_tokens: 10,
    prompt_tokens_details: { cached_tokens: 25, cache_write_tokens: 50 },
    completion_tokens_details: { reasoning_tokens: 6 } };
  const row = { model: 'anthropic/test', id: 'gen-123', provider: 'Anthropic', object: 'chat.completion', usage };
  assert.deepEqual(read(row).requests[0], { model: 'anthropic/test', provider: 'openrouter', endpoint: 'chat',
    input: 25, cache_read: 25, cache_write: 50, output: 10, current_usd: .04 });
  assert.throws(() => read({ ...row, usage: { ...usage, completion_tokens: 3 } }), /Reasoning/);
});

test('generic prompt_tokens with cost_usd cannot silently switch from billed spend to list', () => {
  const csv = 'provider,model,prompt_tokens,completion_tokens,request_count,cost_usd\n' +
    'openai,gpt-5.4-mini,4800000000,1600000000,10000000,6000';
  const audit = usage => compare({ files: 0, calls: [], sdks: [], warnings: [] }, { models: [{
    id: 'gpt-5.4-mini', model_type: 'text', reference_input_per_million: .75, reference_output_per_million: 4.5,
    input_per_million: .525, output_per_million: 3.15,
  }] }, usage);
  const ambiguous = audit(read(csv));
  assert.equal(ambiguous.totals, null);
  assert.match(ambiguous.rows[0].issues.join(' '), /cost_usd.*--format.*current_usd/);
  assert.equal(audit(read(csv, { format: 'openai' })).totals.savings, -1560);
  assert.equal(audit(read(csv, { format: 'omniroute' })).totals.savings, 3240);
  for (const key of ['current_usd', 'billed_usd', 'token_cost_usd']) {
    const clean = read(csv.replace('cost_usd', 'cost_usd,' + key) + ',4000');
    assert.equal(audit(clean).totals.current, 4000);
  }
  const log = { provider: 'openai', model: 'a', promptTokens: 100, completionTokens: 10, latencyMs: 18, costUsd: 0 };
  assert.match(read({ logs: [log] }).requests[0].unsupported, /Ambiguous/);
  assert.equal(read({ ...log, comboId: 'omni' }).requests[0].current_usd, undefined);
  assert.equal(read({ ...log, comboId: 'omni' }).requests[0].unsupported, undefined);
});

test('zero cache reads are evidence, missing reads stay unknown', () => {
  const usage = { input_tokens: 4096, output_tokens: 10 };
  const records = [{ ...usage, input_tokens_details: { cached_tokens: 0 } }, usage, { input: 4096, output: 10, cache_read: 0 }];
  const rows = read(records.map(usage => JSON.stringify({ provider: 'openai', model: 'sample', usage })).join('\n'));
  assert.deepEqual(rows.requests.map(row => row.cache_read), [0, undefined, 0]);
});
