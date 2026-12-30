import test from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../skills/reduce-ai-costs/scripts/compare.mjs';
import { connectUsage } from '../skills/reduce-ai-costs/scripts/connect.mjs';

const openai = {
  project_id: 'proj_demo', model: 'gpt-5.4-mini', input_tokens: 1000, output_tokens: 100,
  input_cached_tokens: 200, input_cache_write_tokens: 50, input_cache_write_30m_tokens: 50,
  input_cache_write_12h_tokens: 0, batch: false, service_tier: 'default',
};
const anthropic = {
  workspace_id: 'wrkspc_demo', model: 'claude-sonnet-4-6', uncached_input_tokens: 1000,
  cache_read_input_tokens: 200, output_tokens: 100, service_tier: 'standard', speed: 'standard',
  inference_geo: 'global', context_window: '0-200k',
  cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 0 },
};
const response = data => new Response(JSON.stringify(data));
function stub(t, handler) {
  const original = globalThis.fetch;
  const names = ['OPENAI_ADMIN_KEY', 'ANTHROPIC_ADMIN_KEY', 'OPENROUTER_MANAGEMENT_KEY', 'LANGFUSE_SECRET_KEY'];
  const before = names.map(k => process.env[k]);
  for (const k of names) process.env[k] = 'private-' + k;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const { searchParams: q } = new URL(url);
    calls.push({ url: new URL(url), options });
    if (q.has('workspace_id')) return handler({ date: q.get('date') }, calls.length);
    if (q.has('fromStartTime')) return handler({ startTime: q.get('fromStartTime') }, calls.length);
    const start = q.has('start_time') ? Number(q.get('start_time')) * 1000 : Date.parse(q.get('starting_at'));
    const time = start + (calls.length - 1) * 86400000;
    const bucket = q.has('start_time') ? { start_time: time / 1000, end_time: time / 1000 + 86400 }
      : { starting_at: new Date(time).toISOString(), ending_at: new Date(time + 86400000).toISOString() };
    return handler(bucket, calls.length);
  };
  t.after(() => {
    globalThis.fetch = original;
    names.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; });
  });
  return calls;
}

test('scoped OpenAI reads follow the same query on every page and reconcile disjoint cache buckets', async t => {
  const calls = stub(t, (bucket, i) => response({ data: [{ ...bucket, results: [openai] }],
    has_more: i === 1, next_page: i === 1 ? 'p+1==' : null }));
  const usage = await connectUsage('openai', 2, 'proj_demo');
  assert.deepEqual(usage, { days: 2, models: [{ provider: 'openai', model: 'gpt-5.4-mini',
    input: 1500, output: 200, cache_read: 400, cache_write: 100 }] });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.searchParams.get('page'), 'p+1==');
  for (const { url, options } of calls) {
    const q = url.searchParams;
    assert.equal(url.origin + url.pathname, 'https://api.openai.com/v1/organization/usage/completions');
    assert.equal(q.get('project_ids'), 'proj_demo');
    assert.deepEqual(q.getAll('group_by'), ['model', 'project_id', 'batch', 'service_tier', 'completion_window']);
    assert.equal(q.get('end_time') - q.get('start_time'), 172800);
    assert.equal(Number(q.get('end_time')) % 86400, 0);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer private-OPENAI_ADMIN_KEY');
    assert.equal(options.body, undefined);
    assert.ok(!url.href.includes('private'));
  }
});

test('Anthropic counts cache separately and keeps special pricing out of standard totals', async t => {
  const calls = stub(t, bucket => response({ data: [{ ...bucket, results: [
    anthropic, { ...anthropic, service_tier: 'batch' }, { ...anthropic, speed: 'fast' },
    { ...anthropic, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 60 } },
  ] }], has_more: false }));
  const { models } = await connectUsage('anthropic', 1, 'wrkspc_demo');
  assert.equal(models[0].input, 1000);
  assert.equal(models[0].cache_read, 200);
  assert.equal(models[0].cache_write, 50);
  assert.deepEqual(models.map(x => x.unsupported), [undefined, 'batch pricing', 'nonstandard service tier', 'extended cache pricing']);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://api.anthropic.com/v1/organizations/usage_report/messages');
  assert.equal(calls[0].url.searchParams.get('workspace_ids[]'), 'wrkspc_demo');
  assert.ok(calls[0].url.searchParams.getAll('group_by[]').includes('workspace_id'));
  assert.equal(calls[0].options.headers['x-api-key'], 'private-ANTHROPIC_ADMIN_KEY');
  assert.equal(calls[0].options.headers.Authorization, undefined);
});

test('rejects arbitrary destinations, broad scope, unsafe periods and missing credentials before any GET', async t => {
  const calls = stub(t, () => { throw new Error(); });
  for (const args of [['https://example.org', 1, 'proj_demo'], ['openai', 1, undefined],
    ['openai', 0, 'proj_demo'], ['openai', 91, 'proj_demo'], ['anthropic', 5, 'wrkspc_1&x=1'],
    ['openrouter', 31, router.workspace_id], ['openrouter', 1, 'bad-uuid'],
    ['langfuse', 7, 'example.org:project:gpt-4.1'], ['langfuse', 7, 'us:project:sk-private'],
    ['langfuse', 7, 'eu:project'], ['langfuse', 91, 'jp:project:gpt-4.1']])
    await assert.rejects(connectUsage(...args));
  delete process.env.OPENAI_ADMIN_KEY;
  delete process.env.OPENROUTER_MANAGEMENT_KEY;
  delete process.env.LANGFUSE_SECRET_KEY;
  await assert.rejects(connectUsage('langfuse', 7, 'jp:project:gpt-4.1'), /LANGFUSE_SECRET_KEY/);
  await assert.rejects(connectUsage('openrouter', 30, router.workspace_id), /OPENROUTER_MANAGEMENT_KEY/);
  await assert.rejects(connectUsage('openai', 1, 'proj_demo'), /OPENAI_ADMIN_KEY/);
  assert.equal(calls.length, 0);
});

const router = {
  model: 'openai/gpt-4.1', workspace_id: '550e8400-e29b-41d4-a716-446655440000',
  endpoint_id: 'endpoint-one', prompt_tokens: 50, cached_tokens: 10, completion_tokens: 125,
  reasoning_tokens: 25, requests: 5, usage: 0.015, byok_usage_inference: 0,
};

test('OpenRouter scopes activity to a workspace and complete dates, counting reported USD and cache once', async t => {
  const calls = stub(t, ({ date }) => response({ data: [{ ...router, date, path: 'omit.py' }] }));
  const usage = await connectUsage('openrouter', 2, router.workspace_id);
  assert.deepEqual(usage, { days: 2, models: [{ model: router.model, provider: 'openrouter',
    input: 80, cache_read: 20, output: 250, current_usd: 0.03 }] });
  assert.equal(calls.length, 2);
  for (const [i, { url, options }] of calls.entries()) {
    assert.equal(url.origin + url.pathname, 'https://openrouter.ai/api/v1/activity');
    assert.deepEqual(Object.fromEntries(url.searchParams), { workspace_id: router.workspace_id, group_by: 'workspace',
      date: new Date(Date.now() - (i + 1) * 86400000).toISOString().slice(0, 10) });
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer private-OPENROUTER_MANAGEMENT_KEY');
    assert.equal(options.body, undefined);
  }
});

test('OpenRouter reads a month in one request and excludes BYOK spend', async t => {
  const date = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const calls = stub(t, () => response({ data: [{ ...router, date, byok_usage_inference: 0.1 }] }));
  const { models } = await connectUsage('openrouter', 30, router.workspace_id);
  assert.equal(models[0].unsupported, 'BYOK pricing');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.searchParams.has('date'), false);
});

test('OpenRouter refuses mixed scopes, duplicates, cache replays, invalid dates and missing totals', async t => {
  let override;
  stub(t, ({ date }) => {
    const row = { ...router, date, ...override };
    return response({ data: override ? [row] : [row, row] });
  });
  for (override of [{ workspace_id: null }, null, { cached_tokens: 51 }, { date: '2000-01-01' },
    { usage: undefined }, { byok_usage_inference: undefined }, { reasoning_tokens: 130 }])
    await assert.rejects(connectUsage('openrouter', 1, router.workspace_id));
});

const observation = {
  id: 'obs-private', traceId: 'trace-private', projectId: 'demo', type: 'GENERATION',
  usageDetails: { input: 300, output: 80, cache_read_input_tokens: 50, total: 430 },
  costDetails: { total: 999 },
};
test('Langfuse reads exact model usage without prompt-bearing fields or estimated costs', async t => {
  const calls = stub(t, ({ startTime }, i) => response({ data: i === 1 ? [] : [{ ...observation, startTime }],
    meta: { cursor: i === 1 ? 'next+page==' : null } }));
  const usage = await connectUsage('langfuse', 7, 'us:demo:openai/gpt-4.1');
  assert.deepEqual(usage, { days: 7, requests: [{ model: 'openai/gpt-4.1', input: 300, output: 80, cache_read: 50 }] });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.searchParams.get('cursor'), 'next+page==');
  for (const { url, options } of calls) {
    assert.equal(url.origin + url.pathname, 'https://us.cloud.langfuse.com/api/public/v2/observations');
    const q = url.searchParams;
    assert.equal(q.get('fields'), 'core,usage');
    assert.equal(q.get('type'), 'GENERATION');
    assert.equal(Date.parse(q.get('toStartTime')) - Date.parse(q.get('fromStartTime')), 7 * 86400000);
    assert.deepEqual(JSON.parse(q.get('filter')), [{ type: 'string', column: 'model', operator: '=', value: 'openai/gpt-4.1' }]);
    assert.equal(options.headers.Authorization, 'Bearer private-LANGFUSE_SECRET_KEY');
    assert.equal(options.headers['langfuse-project-id'], 'demo');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body, undefined);
    assert.ok(!url.href.includes('private'));
  }
});

test('Langfuse rejects cross-project, repeated, unfiltered and out-of-period observations', async t => {
  let override;
  stub(t, ({ startTime }) => {
    const row = { ...observation, startTime, ...override };
    return response({ data: override ? [row] : [row, row], meta: {} });
  });
  for (override of [{ projectId: 'other' }, null, { startTime: '2000-01-01T00:00:00Z' }, { input: 'private' },
    { type: 'SPAN' }, { modelParameters: {} }, { usageDetails: null }])
    await assert.rejects(connectUsage('langfuse', 1, 'eu:demo:openai/gpt-4.1'), e => !e.message.includes('private'));
});

test('drops provider errors and refuses mixed projects, partial reports and looping page cursors', async t => {
  let mode;
  stub(t, bucket => {
    if (mode === 'network') throw new Error('private');
    if (mode === 'HTTP') return new Response('private', { status: 403 });
    if (mode === 'bad') return new Response('private');
    const row = mode === 'scope' ? { ...openai, project_id: 'proj_other' } : openai;
    return response({ data: [{ ...bucket, results: [row] }], has_more: mode === 'loop', next_page: mode === 'loop' ? 'same' : null });
  });
  for (mode of ['network', 'HTTP', 'bad', 'scope', 'partial', 'loop'])
    await assert.rejects(connectUsage('openai', mode === 'scope' ? 1 : 2, 'proj_demo'), e => !e.message.includes('private'));
});

test('Langfuse retains failed generations and checks each request against pricing limits', async t => {
  stub(t, ({ startTime }) => response({ data: [
    { ...observation, startTime, id: 'good', usageDetails: { input: 100, output: 30 } },
    { ...observation, startTime, id: 'error', level: 'ERROR', usageDetails: { input: 20, output: 10 } },
    { ...observation, startTime, id: 'too-long', usageDetails: { input: 201, output: 10 } },
    { ...observation, startTime, id: 'empty', level: 'ERROR', usageDetails: { input: 0, output: 0 } },
  ], meta: {} }));
  const usage = await connectUsage('langfuse', 1, 'us:demo:sample');
  assert.equal(usage.requests.length, 4);
  assert.equal(usage.requests[1].success, false);
  assert.doesNotMatch(JSON.stringify(usage), /private|error|too-long|good|999/);
  const report = compare({ files: 0, calls: [], sdks: [], warnings: [] }, { models: [{
    id: 'sample', model_type: 'text', input_token_price_threshold: 200,
    reference_input_per_million: 2, reference_output_per_million: 4, input_per_million: 1, output_per_million: 2,
  }] }, usage);
  assert.equal(report.coverage.requests, 4);
  assert.equal(report.coverage.comparedRequests, 1);
  assert.equal(report.totals.current, 320 * 30 / 1e6);
  assert.equal(report.rows.find(row => row.issues.includes('failed request')).requests, 2);
  assert.ok(report.rows.some(row => row.issues.includes('request crosses the base pricing tier')));
});
