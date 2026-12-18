import assert from 'node:assert/strict';
import test from 'node:test';
import { runBenchmark } from '../skills/reduce-ai-costs/scripts/benchmark.mjs';

const model = {
  id: 'gpt-5.4-mini', model_type: 'text', supported_endpoints: ['/v1/chat/completions'],
  supports_streaming: true, features: ['tool-use'], input_per_million: '0.5', output_per_million: '2',
  reference_input_per_million: '1', reference_output_per_million: '4',
};
const cli = ['--provider', 'openai', '--model', model.id, '--runs', '1', '--max-usd', '0.1'];
const live = [...cli, '--live'];
const keys = { OPENAI_API_KEY: 'sk-openai', ANTHROPIC_API_KEY: 'sk-anthropic', CHEAPER_INFERENCE_API_KEY: 'ci_live_dummy' };

function stream(...events) {
  const raw = events.map(f => 'data: ' + (typeof f === 'string' ? f : JSON.stringify(f)) + '\r\n\r\n').join('');
  return new Response(new ReadableStream({ start(ctrl) {
    for (let i = 0; i < raw.length; i += 11) ctrl.enqueue(new TextEncoder().encode(raw.slice(i, i + 11)));
    ctrl.close();
  } }));
}

async function mock(argv, post, record = model, credentials = keys) {
  const prev = { fetch: globalThis.fetch, log: console.log, code: process.exitCode };
  const env = Object.fromEntries(Object.keys(keys).map(k => [k, process.env[k]]));
  let output, reads = 0;
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    if (!opts.method) {
      assert.equal(url, 'https://api.cheaperinference.com/public/models');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers, undefined);
      reads++;
      return new Response(JSON.stringify({ models: [record] }));
    }
    const call = { url, ...opts, body: JSON.parse(opts.body) };
    calls.push(call);
    return post(call, calls.length);
  };
  console.log = s => { output = s; };
  Object.assign(process.env, credentials);
  process.exitCode = 0;
  try {
    await runBenchmark(argv);
    assert.doesNotMatch(output, /ci_live_dummy|sk-openai|sk-anthropic|never-print/);
    return { report: JSON.parse(output), calls, reads, code: process.exitCode };
  } finally {
    globalThis.fetch = prev.fetch;
    console.log = prev.log;
    process.exitCode = prev.code;
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('preflight is anonymous, never runs inference and checks both sides of each pair', async () => {
  const { report, calls, reads } = await mock(cli, null, model, { CHEAPER_INFERENCE_API_KEY: '' });
  assert.equal(reads, 1);
  assert.equal(calls.length, 0);
  assert.equal(report.reservedUsd, 2 * (2048 + 128 * 4) / 1e6);
  assert.equal(report.live, false);
});

test('reject invalid caps, credential mixups, unknown capabilities and expensive scopes before paid requests', async () => {
  let posts = 0;
  const count = () => { posts++; };
  for (const limit of ['0', 'NaN', 'Infinity', '1.2', '0.005'])
    await assert.rejects(mock([...cli.slice(0, -1), limit, '--live'], count), /max-usd/);
  await assert.rejects(mock([...live, '--max-usd', '1'], count), /only once/);
  await assert.rejects(mock([...live, '--tools'], count, { ...model, features: [] }), /verify/);
  await assert.rejects(mock(live, count, { ...model, supports_streaming: false }), /verify/);
  await assert.rejects(mock(live, count, { ...model, reference_input_per_million: null }), /pricing/);
  await assert.rejects(mock(live, count, { ...model, pricing_scopes: [{ scope: { protocol: 'chat_completions',
    serviceTier: 'standard' }, tiers: [{ minContext: 0, rates: { input_tokens: '0.001' } }] }] }), /max-usd/);
  await assert.rejects(mock(live, count, model, { ...keys, OPENAI_API_KEY: keys.CHEAPER_INFERENCE_API_KEY }), /distinct/);
  await assert.rejects(mock(live, count, model, { ...keys, CHEAPER_INFERENCE_API_KEY: '' }), /distinct/);
  assert.equal(posts, 0);
});

const usage = { prompt_tokens: 25, completion_tokens: 2 };
const textChunk = content => ({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
function receipt(cost) {
  return { type: 'response.cheaper_inference.receipt', cheaper_inference: {
    complete: true, requested_model: model.id, served_model: model.id, model_lock: { enforced: true },
    billing: { basis: 'ledger', status: 'settled', currency: 'USD', billed_cost_usd: cost },
  } };
}

test('streaming pairs alternate hosts, keep keys isolated, validate outputs and separate charges from estimates', async () => {
  const { report, calls, code } = await mock([...cli.slice(0, 5), '2', '--max-usd', '1', '--live'], ({ url }, n) =>
    stream(textChunk(n < 3 ? '42' : n === 3 ? '43' : 'never-print'), { usage },
      ...(url.includes('cheaperinference') ? [receipt('0.000012')] : []), '[DONE]'));
  assert.equal(code, 0);
  assert.equal(calls.length, 4);
  for (const [i, call] of calls.entries()) {
    const ci = i === 1 || i === 2;
    assert.equal(call.url, 'https://api.' + (ci ? 'cheaperinference' : 'openai') + '.com/v1/chat/completions');
    assert.equal(call.headers.authorization, ci ? 'Bearer ci_live_dummy' : 'Bearer sk-openai');
    assert.equal(call.headers['x-ci-model-lock'], ci ? '1' : undefined);
    assert.equal(call.headers['x-ci-stream-receipt'], ci ? '1' : undefined);
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.body.max_completion_tokens, 128);
  }
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.notDeepEqual(calls[0].body.messages, calls[2].body.messages);
  assert.equal(report.original.valid, 1);
  assert.equal(report.pairsCompleted, 2);
  assert.equal(report.estimatedSavingsUsd, null);
  assert.equal(report.original.billedUsd, null);
  assert.equal(report.cheaperInference.billedUsd, 0.000024);
  assert.equal(report.cheaperInference.estimatedUsd, 0.000033);
  assert.equal(report.cheaperInference.valid, 2);
  assert.equal(report.cheaperInference.successRate, 1);
  const rates = report.cheaperInference.samples.filter(s => s.latencyMs > 0).map(s => 2000 / s.latencyMs);
  assert.equal(report.cheaperInference.medianOutputTokensPerSecond,
    rates.length ? rates.reduce((a, b) => a + b) / rates.length : null);
  assert.equal(report.cheaperInference.timingSamples, 2);
  assert.ok(report.original.medianLatencyMs >= report.original.medianTtftMs);
});

test('checks fragmented OpenAI tool arguments without execution', async () => {
  const chunk = fn => ({ choices: [{ delta: { tool_calls: [{ index: 0, function: fn }] } }] });
  const { report } = await mock([...live, '--tools'], (_, n) =>
    stream(chunk({ name: 'submit', arguments: '{"answer":' }), chunk({ arguments: n === 1 ? '42}' : '42,"extra":0}' }),
      { choices: [{ finish_reason: 'tool_calls' }], usage }, '[DONE]'));
  assert.equal(report.original.valid, 1);
  assert.equal(report.cheaperInference.valid, 0);
});

test('Anthropic Messages uses distinct auth and validates streamed tool arguments', async () => {
  const claude = { ...model, id: 'claude-test', supported_endpoints: ['/v1/messages'] };
  const { report, calls } = await mock(['--provider', 'anthropic', '--model', claude.id, ...live.slice(4), '--tools'], () =>
    stream({ type: 'message_start', message: { usage: { input_tokens: 55 } } },
      { type: 'content_block_start', content_block: { type: 'tool_use', name: 'submit' } },
      { type: 'content_block_delta', delta: { partial_json: '{"answer":42}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 17 } },
      { type: 'message_stop' }), claude);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], keys.ANTHROPIC_API_KEY);
  assert.equal(calls[1].headers['x-api-key'], keys.CHEAPER_INFERENCE_API_KEY);
  assert.equal(calls[1].headers.authorization, undefined);
  assert.equal(calls[1].body.max_tokens, 128);
  assert.equal(report.original.valid, 1);
  assert.equal(report.cheaperInference.valid, 1);
  assert.equal(report.cheaperInference.billedUsd, null);
});

test('stops after an HTTP error, interrupted stream, unpriced usage or reserve breach', async () => {
  for (const post of [
    () => new Response('never-print', { status: 429 }),
    () => { throw new Error('never-print'); },
    () => stream(textChunk('42'), { usage }),
    () => stream(textChunk('42'), '[DONE]'),
    () => stream(textChunk('42'), { usage: { ...usage, prompt_tokens: 99999 } }, '[DONE]'),
  ]) {
    const { report, calls, code } = await mock(live, post);
    assert.equal(calls.length, 1);
    assert.equal(report.cheaperInference.attempted, 0);
    assert.equal(code, 2);
    assert.ok(report.stopped);
  }
});

test('a bad model lock or excessive charge on the second host prevents a new pair', async () => {
  for (const bad of [receipt('1.3'), receipt('0.00001')]) {
    if (bad.cheaper_inference.billing.billed_cost_usd === '0.00001') bad.cheaper_inference.served_model = 'substitute';
    const { report, calls, code } = await mock([...live.slice(0, 5), '3', ...live.slice(6)], (_, n) =>
      stream(textChunk('42'), { usage }, ...(n === 2 ? [bad] : []), '[DONE]'));
    assert.equal(code, 2);
    assert.equal(calls.length, 2);
    assert.equal(report.estimatedSavingsUsd, null);
    assert.ok(report.stopped);
  }
});
