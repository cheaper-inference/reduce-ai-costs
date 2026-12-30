import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, validateUsage } from '../skills/reduce-ai-costs/scripts/compare.mjs';
import { render } from '../skills/reduce-ai-costs/scripts/report.mjs';

const call = {
  path: 'src/client.ts', line: 8, model: 'example', endpoint: 'chat', sdk: 'openai',
  provider: 'openai', customBase: false, features: ['tools', 'streaming'],
};
const model = {
  id: 'example', aliases: ['openai/example'], model_type: 'text', features: ['tool-use'],
  supports_streaming: true, supported_endpoints: ['/v1/chat/completions'],
  input_per_million: '7.000000', output_per_million: '14', reference_input_per_million: '10',
  reference_output_per_million: '20', discount_percent: '50', discount_estimated: true,
};
const usage = { model: 'example', input: 900000000, output: 90000000 };
function audit({ calls = [call], models = [model], rows = [usage], days } = {}) {
  return compare({ calls, files: 1, sdks: ['openai'], warnings: [] }, { models },
    rows ? { models: rows, days } : undefined);
}

test('reuses the SDK and calculates from token rates once per model, ignoring marketing percentages', () => {
  const result = audit({ calls: [call, { ...call, line: 15 }] });
  assert.deepEqual(result.totals, { current: 10800, estimated: 7560, savings: 3240,
    percent: 30, basis: ['list'], compared: 1, partial: false });
  assert.equal(result.rows[0].calls[0].keepSdk, true);
  assert.match(render(result), /save \$3,240\/month/);
  assert.match(render(result), /list prices/);
});

test('extrapolates separate cache and ordinary buckets and respects an actual bill', () => {
  const result = audit({ models: [{ ...model, cache_read_per_million: '0.25', cache_write_per_million: '8' }],
    rows: [{ model: 'example', input: 1e6, output: 1e6, cache_read: 2e6, cache_write: 1e6, current_usd: 20 }],
    days: 15 });
  assert.equal(result.totals.current, 40);
  assert.equal(result.totals.estimated, 59);
  assert.equal(result.totals.percent, -47.5);
  assert.match(render(result), /more\/month/);
  assert.doesNotMatch(render(result), /could save/);
});

test('weights mixed models by cost and counts an increase against savings', () => {
  const result = audit({
    calls: [call, { ...call, model: 'second' }],
    models: [model, { ...model, id: 'second', input_per_million: '201' }],
    rows: [usage, { model: 'second', input: 1e6, output: 0, current_usd: 200 }],
  });
  assert.equal(result.totals.savings, 3239);
  assert.match(render(result), /only example to save \$3,240\/month/);
  assert.equal(result.totals.percent, 100 * 3239 / 11000);
  assert.deepEqual(result.totals.basis, ['list', 'reported']);
});

test('no usage yields per-token rates without a made-up bill', () => {
  const result = audit({ rows: null });
  assert.equal(result.totals, null);
  assert.equal(result.rows[0].quote.output, 14);
  assert.equal(result.rows[0].calls[0].featureSupport.tools, true);
});

test('rejects missing prices for used buckets, preserves a real zero, and handles free existing usage', () => {
  for (const value of [null, undefined, -1, 'NaN', '', false, ' ']) {
    assert.equal(audit({ models: [{ ...model, reference_input_per_million: value }] }).totals, null);
    assert.equal(audit({ models: [{ ...model, output_per_million: value }] }).totals, null);
  }
  assert.equal(audit({ rows: [{ ...usage, cache_read: 10 }] }).totals, null);
  const result = audit({ rows: [{ ...usage, current_usd: 0 }] });
  assert.equal(result.totals.percent, null);
  assert.equal(result.totals.savings, -7560);
  const free = audit({ models: [{ ...model, input_per_million: 0, output_per_million: '0' }] });
  assert.equal(free.totals.percent, 100);
});

test('only unique listed aliases count, with no substitution or loose prefix matching', () => {
  const alias = { ...model, id: 'canonical' };
  assert.equal(audit({ models: [alias] }).rows[0].catalogId, 'canonical');
  assert.equal(audit({ models: [alias, { ...alias, id: 'other' }] }).totals, null);
  assert.equal(audit({ models: [{ ...alias, aliases: ['example-latest'] }] }).totals, null);
});

test('refuses to promote uncertain, unsupported, custom or already migrated calls', () => {
  for (const change of [{ provider: 'cheaper-inference' }, { customBase: true },
    { endpoint: 'generateContent' }, { model: null }, { features: ['hosted_tools'] },
    { features: ['previous_response_id'] }, { features: ['dynamic_options'] }]) {
    assert.equal(audit({ calls: [{ ...call, ...change }] }).totals, null);
  }
  for (const change of [{ features: [] }, { supports_streaming: false }, { supports_streaming: null },
    { supported_endpoints: [], endpoint: '/v1/chat/completions' }, { model_type: 'image' },
    { available_until: '2020-01-01' }, { is_visible: false }]) {
    assert.equal(audit({ models: [{ ...model, ...change }] }).totals, null);
  }
  assert.equal(audit({ calls: [call, { ...call, endpoint: 'messages' }] }).totals, null);
});

test('partial comparisons exclude usage with no call site and calls with no usage', () => {
  const result = audit({ calls: [call, { ...call, model: 'unmeasured' }, { ...call, model: null }],
    rows: [usage, { ...usage, model: 'not-observed', current_usd: 44000 }] });
  assert.equal(result.totals.current, 10800);
  assert.equal(result.totals.partial, true);
  assert.equal(result.rows[1].current, 44000);
  assert.match(render(result), /compared usage only/);
});

test('rejects malformed usage, duplicated totals, invalid period, and unusable catalog', () => {
  for (const row of [{ input: null }, { output: -1 }, { input: '10' }, { cache_read: 1.5 },
    { current_usd: '7' }, { input: 1e22 }, { model: 'sk-key' }, { prompt: 'private' }]) {
    assert.throws(() => validateUsage({ models: [{ ...usage, ...row }] }));
  }
  assert.throws(() => audit({ days: 0 }));
  assert.throws(() => audit({ rows: [usage, usage] }));
  assert.throws(() => audit({ models: [] }));
});

test('replays disjoint requests locally, checks context per request and reports sample and projection', () => {
  const input = { files: 1, sdks: [], warnings: [], calls: [call] };
  const catalog = { models: [{ ...model, input_token_price_threshold: 1500, context_length: 2000 }] };
  const r = { model: 'example', input: 1200, output: 300 };
  const run = (...requests) => compare(input, catalog, { days: 3, requests });
  const result = run(r, r);
  assert.equal(result.totals.current, 0.36);
  assert.equal(result.rows[0].requests, 2);
  assert.ok(Math.abs(result.rows[0].replayUsd.estimated - 0.0252) < 1e-9);
  assert.equal(run({ ...r, input: 1600 }).totals, null);
  assert.equal(run({ ...r, output: 1000 }).totals, null);
  assert.throws(() => run(r, { ...r, current_usd: 1 }));
  assert.throws(() => run({ ...r, prompt: 'a prompt' }));
});

test('unresolved and unconfirmed routes keep estimates price-only unless usage disambiguates them', () => {
  const routed = { ...usage, endpoint: 'chat', provider: 'openai' };
  for (const other of [{ model: null }, { model: 'different', modelSource: 'default' },
    { model: null, provider: 'unknown' }, { model: 'example', endpoint: 'unknown' }]) {
    const calls = [call, { ...call, ...other, path: 'other.js' }];
    const first = audit({ calls, rows: [routed] });
    assert.equal(first.rows[0].attribution, 'ambiguous');
    assert.equal(first.rows[0].priceOnly, true);
    assert.deepEqual(first.rows[0].calls, []);
    assert.equal(first.totals.savings, 3240);
    const scoped = audit({ calls, rows: [{ ...routed, path: call.path }] });
    assert.equal(scoped.rows[0].priceOnly, false);
    assert.equal(scoped.rows[0].calls[0].path, call.path);
  }
  const unrelated = { ...call, model: null, endpoint: 'messages', provider: 'anthropic', path: 'other.py' };
  assert.equal(audit({ calls: [call, unrelated], rows: [routed] }).rows[0].priceOnly, false);
});

test('runtime framework endpoints permit only model pricing and preserve feature and endpoint exclusions', () => {
  for (const sdk of ['@ai-sdk/openai', 'langchain_openai', '@langchain/openai']) {
    const c = { ...call, sdk, endpoint: 'unknown' };
    const result = audit({ calls: [c] });
    assert.equal(result.rows[0].priceOnly, true);
    assert.equal(result.rows[0].calls[0].keepSdk, false);
    assert.equal(result.totals.savings, 3240);
    assert.equal(audit({ calls: [c], rows: [{ ...usage, endpoint: 'chat' }] }).totals.savings, 3240);
    assert.equal(audit({ calls: [c], rows: [{ ...usage, endpoint: 'responses' }] }).totals, null);
    assert.equal(audit({ calls: [{ ...c, features: ['hosted_tools'] }] }).totals, null);
    assert.equal(audit({ calls: [{ ...c, customBase: true }] }).totals, null);
  }
});

test('explicit bill locations stay on price-only rows without inventing a source match', () => {
  const { rows } = audit({ calls: [], rows: [{ ...usage, path: 'src/checkout.ts', line: 19 }] });
  assert.equal(rows[0].priceOnly, true);
  assert.equal(rows[0].usagePath, 'src/checkout.ts');
  assert.equal(rows[0].usageLine, 19);
  assert.deepEqual(rows[0].calls, []);
  assert.ok(!('usagePath' in audit().rows[0]));
});
