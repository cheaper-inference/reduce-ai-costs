import assert from 'node:assert/strict';
import { mkdtemp, realpath, readFile, rm, writeFile, mkdir, symlink, link, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { trackUsage } from '../track.mjs';
import { discoverUsage, normalizeUsage } from '../skills/reduce-ai-costs/scripts/imports.mjs';
import { compare } from '../skills/reduce-ai-costs/scripts/compare.mjs';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'track-usage-')));
  const file = join(root, 'ai-usage.jsonl');
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file, read: () => readFile(file, 'utf8') };
}

const body = { model: 'gpt-5.4-mini', messages: [{ role: 'user', content: 'private request' }] };
const usage = { prompt_tokens: 120, prompt_tokens_details: { cached_tokens: 20 },
  completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 4 }, total_tokens: 127 };
const output = { id: 'private-id', model: 'resolved-model', usage, choices: [{ message: { content: 'private response' } }] };
const clientFor = create => ({ baseURL: 'https://api.openai.com/v1', chat: { completions: { create } } });

// Like SDK APIPromise, only parse the body when the caller asks for data.
class Lazy extends Promise {
  constructor(value) {
    super(() => {});
    this.parses = 0;
    this.value = value;
    this.response = { status: 200 };
  }
  parse() { this.parses++; return Promise.resolve(this.value); }
  then(ok, fail) { return this.parse().then(ok, fail); }
  asResponse() { return Promise.resolve(this.response); }
  async withResponse() { return { data: await this.parse(), response: this.response }; }
}

test('recorder leaves the request and SDK return object intact, importing one disjoint request', async t => {
  const { root, file, read } = await fixture(t);
  const opts = { headers: { authorization: 'private key' } };
  const lazy = new Lazy(output);
  let invoked = 0;
  function create(request, options) {
    assert.equal(this, client.chat.completions);
    assert.equal(request, body);
    assert.equal(options, opts);
    invoked++;
    return lazy;
  }
  const client = clientFor(create);
  const tracker = trackUsage(client, { file });
  assert.equal(trackUsage(client, { file }), tracker);
  assert.throws(() => trackUsage(client, { file: file + '.jsonl' }), /Stop/);
  const p = client.chat.completions.create(body, opts);
  assert.equal(p, lazy);
  assert.equal(invoked, 1);
  assert.equal(await p.asResponse(), lazy.response);
  assert.equal(lazy.parses, 0);
  assert.equal((await p.withResponse()).data, output);
  assert.equal(await p, output);
  await tracker.flush();
  assert.deepEqual(tracker.stats(), { recorded: 1, dropped: 0, skipped: 0 });
  assert.deepEqual(await discoverUsage(root), ['ai-usage.jsonl']);
  const log = await read();
  assert.doesNotMatch(log, /private|resolved-model|key|authorization|request|choices|message/);
  assert.deepEqual(JSON.parse(log), { provider: 'openai', endpoint: 'chat', model: body.model,
    usage: { input: 100, output: 7, cache_read: 20, cache_write: 0 } });
  assert.deepEqual(normalizeUsage(log), { requests: [{ model: body.model, provider: 'openai',
    endpoint: 'chat', input: 100, output: 7, cache_read: 20 }] });
  const result = compare({ files: 0, calls: [], sdks: [], warnings: [] }, { models: [{
    id: body.model, model_type: 'text', supported_endpoints: ['/v1/chat/completions'],
    input_per_million: 1, output_per_million: 2, cache_read_per_million: 0.2,
    reference_input_per_million: 2, reference_output_per_million: 4, reference_cache_read_per_million: 0.4,
  }] }, normalizeUsage(log));
  assert.equal(result.sampleOnly, true);
  assert.equal(result.totals.estimated, 118 / 1e6);
  assert.equal(result.totals.percent, 50);
  if (process.getuid) assert.equal((await stat(file)).mode & 0o777, 0o600);
  await tracker.stop();
  assert.equal(client.chat.completions.create, create);
});

test('OpenAI Responses, embeddings and Anthropic Messages preserve cache accounting and omit content', async t => {
  const { file, read } = await fixture(t);
  const ai = {
    responses: { create: () => new Lazy({ status: 'completed', output: ['private response'],
      usage: { input_tokens: 125, input_tokens_details: { cached_tokens: 24 }, output_tokens: 9 } }) },
    embeddings: { create: async () => ({ data: ['private vectors'], usage: { prompt_tokens: 12, total_tokens: 12 } }) },
  };
  const anthropic = { baseURL: 'https://api.anthropic.com/', messages: { create: async () => ({
    content: ['private response'], usage: { input_tokens: 80, output_tokens: 11,
      cache_read_input_tokens: 500, cache_creation_input_tokens: 200 } }) } };
  const first = trackUsage(ai, { file });
  const second = trackUsage(anthropic, { file });
  await ai.responses.create(body);
  await ai.embeddings.create({ model: 'text-embedding-3-small', input: ['private'] });
  await first.stop();
  await anthropic.messages.create({ model: 'claude-example' });
  await second.stop();
  const log = await read();
  assert.doesNotMatch(log, /private|vectors|content/);
  assert.deepEqual(normalizeUsage(log).requests, [
    { model: body.model, endpoint: 'responses', provider: 'openai', input: 101, output: 9, cache_read: 24 },
    { model: 'text-embedding-3-small', endpoint: 'embeddings', provider: 'openai', input: 12, output: 0 },
    { model: 'claude-example', endpoint: 'messages', provider: 'anthropic', input: 80, output: 11, cache_read: 500, cache_write: 200 },
  ]);
});

test('observes finalized streaming events only as consumed without changing SDK helpers or cancellation', async t => {
  const { file, read } = await fixture(t);
  let pulls = 0, closes = 0;
  function stream(events) {
    return { controller: new AbortController(), async *[Symbol.asyncIterator]() {
      try { for (const event of events) { pulls++; yield event; } }
      finally { closes++; }
    } };
  }
  const chatEvents = [{ choices: [{ delta: { content: 'private' } }] }, { choices: [], usage }];
  const source = stream(chatEvents);
  const chat = clientFor(() => new Lazy(source));
  const tracker = trackUsage(chat, { file });
  const request = Object.freeze({ model: body.model, stream: true, stream_options: { include_usage: true } });
  const actual = await chat.chat.completions.create(request);
  assert.equal(actual, source);
  assert.equal(pulls, 0);
  const received = [];
  for await (const frame of actual) received.push(frame);
  assert.deepEqual(received, chatEvents);
  assert.equal(received[0], chatEvents[0]);
  assert.equal(pulls, 2);
  await tracker.stop();
  const others = {
    messages: { create: async () => stream([
      { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 20 } } },
      { type: 'message_delta', usage: { output_tokens: 7 } },
      { type: 'message_delta', usage: { output_tokens: 11 } },
      { type: 'message_stop' },
    ]) },
    responses: { create: async () => stream([
      { type: 'response.output_text.delta', delta: 'private' },
      { type: 'response.completed', response: { usage: { input_tokens: 20, output_tokens: 10 } } },
    ]) },
  };
  const otherTracker = trackUsage(others, { file });
  for await (const _ of await others.responses.create(request)) break;
  assert.equal(pulls, 3);
  assert.equal(closes, 2);
  for await (const _ of await others.responses.create(request)) { /* consume */ }
  for await (const _ of await others.messages.create({ model: 'claude-example', stream: true })) { /* consume */ }
  await otherTracker.stop();
  const log = await read();
  assert.doesNotMatch(log, /private/);
  assert.deepEqual(normalizeUsage(log).requests.map(r => [r.endpoint, r.input, r.output]), [
    ['chat', 100, 7], ['responses', 20, 10], ['messages', 40, 11],
  ]);
});

test('skips unpriced, malformed and rerouted traffic without changing errors, responses or file contents', async t => {
  const { file } = await fixture(t);
  const failure = new Error('SDK failure');
  const client = clientFor(request => {
    if (request.throw) throw failure;
    if (request.reject) return Promise.reject(failure);
    return Promise.resolve(request.response ?? output);
  });
  const tracker = trackUsage(client, { file });
  const invoke = opts => client.chat.completions.create({ ...body, ...opts });
  assert.throws(() => invoke({ throw: true }), e => e === failure);
  await assert.rejects(invoke({ reject: true }), e => e === failure);
  for (const opts of [{ service_tier: 'flex' }, { model: 'sk-private' }, { response: { usage: { prompt_tokens: -3 } } },
    { response: { status: 'failed', usage } }, { response: {} }]) assert.equal(await invoke(opts), opts.response ?? output);
  for (const url of ['https://api.cheaperinference.com/v1', 'https://api.openai.com.customer.invalid/v1', 'http://localhost:8080']) {
    client.baseURL = url;
    assert.equal(await invoke({}), output);
  }
  await tracker.stop();
  assert.equal(tracker.stats().recorded, 0);
  await assert.rejects(stat(file), { code: 'ENOENT' });
});

test('rejects unsafe file targets without changing completed SDK requests', async t => {
  const { root, file } = await fixture(t);
  const target = join(root, 'existing.jsonl');
  await writeFile(target, 'private\n', { mode: 0o600 });
  await symlink(target, file);
  const actualDir = join(root, 'actual');
  const alias = join(root, 'alias');
  await mkdir(actualDir);
  await symlink(actualDir, alias);
  const hardlink = join(root, 'hard.jsonl');
  await link(target, hardlink);
  const open = join(root, 'broad.jsonl');
  await writeFile(open, 'private\n', { mode: 0o644 });
  const client = clientFor(async () => output);
  for (const path of [file, hardlink, join(alias, 'hidden.jsonl'), ...(process.getuid ? [open] : [])]) {
    const handle = trackUsage(client, { file: path });
    assert.equal(await client.chat.completions.create(body), output);
    await handle.stop();
    assert.equal(handle.stats().dropped, 1);
  }
  assert.equal(await readFile(target, 'utf8'), 'private\n');
  await assert.rejects(stat(join(actualDir, 'hidden.jsonl')), { code: 'ENOENT' });
});

test('serializes concurrent writes and detaches without affecting other instances', async t => {
  const { file, read } = await fixture(t);
  class Completions { async create() { return output; } }
  const inner = new Completions();
  const client = { chat: { completions: inner } };
  const untouched = new Completions();
  const tracker = trackUsage(client, { file });
  assert.equal(untouched.create, Completions.prototype.create);
  await Promise.all(Array.from({ length: 100 }, () => inner.create(body)));
  await tracker.stop();
  await inner.create(body);
  assert.equal(inner.create, untouched.create);
  assert.equal(normalizeUsage(await read()).requests.length, 100);
  assert.deepEqual(tracker.stats(), { recorded: 100, skipped: 0, dropped: 0 });
});

test('verify opts in to dedicated pilot only, records explicit outcomes and never logs error text', async t => {
  const { file, read } = await fixture(t);
  const client = clientFor(async req => {
    if (req.fail) throw new Error('private failure');
    return { usage: { prompt_tokens: 5, completion_tokens: 1 } };
  });
  for (const path of ['../outside.js', '/tmp/example.js', 'sk-private.ts', 'https://example.com/a.ts'])
    assert.throws(() => trackUsage(client, { path, file }), /path/);
  client.baseURL = 'https://api.cheaperinference.com/v1';
  const tracker = trackUsage(client, { verify: true, path: 'src/app.ts', file });
  assert.throws(() => trackUsage(client, { file }), /Stop/);
  await client.chat.completions.create(body);
  await assert.rejects(client.chat.completions.create({ ...body, fail: true }), /private failure/);
  client.baseURL = 'https://other.invalid/v1';
  await client.chat.completions.create(body);
  await tracker.stop();
  assert.equal(tracker.stats().skipped, 1);
  const raw = await read();
  assert.doesNotMatch(raw, /private|cache_read/);
  const { requests } = normalizeUsage(raw);
  assert.deepEqual(requests.map(r => r.success), [true, false]);
  assert.ok(requests.every(r => r.latency_ms >= 0 && r.provider === 'cheaper-inference' && r.path === 'src/app.ts'));
});

test('verify records terminal stream failures and distinguishes zero cache reads from missing data', async t => {
  const { file, read } = await fixture(t);
  const response = { type: 'response.incomplete', response: { usage: { input_tokens: 100, output_tokens: 5,
    input_tokens_details: { cached_tokens: 0 } } } };
  const client = { baseURL: 'https://api.openai.com/v1', responses: { create: async () => ({
    async *[Symbol.asyncIterator]() { yield response; }
  }) } };
  const tracker = trackUsage(client, { file, verify: true });
  for await (const frame of await client.responses.create(body)) assert.equal(frame, response);
  await tracker.stop();
  const [r] = normalizeUsage(await read()).requests;
  assert.equal(r.success, false);
  assert.equal(r.cache_read, 0);
});
