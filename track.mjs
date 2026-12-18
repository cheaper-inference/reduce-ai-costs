// Opt-in instrumentation of individual SDK resources. No SDK import, network
// client, global fetch modification, prompt inspection or environment reads.
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { normalizeUsage } from './skills/reduce-ai-costs/scripts/imports.mjs';
import { modelId } from './skills/reduce-ai-costs/scripts/scan.mjs';

const trackers = new WeakMap();
const { O_APPEND, O_CREAT, O_RDWR, O_NOFOLLOW, O_NONBLOCK } = constants;

async function append(file, line) {
  // The application chooses a trusted parent directory. Require a private,
  // ordinary single-link file and check the opened file before writing.
  const parent = dirname(file);
  if (await realpath(parent) !== parent) throw new Error();
  const before = await lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (before && (!before.isFile() || before.nlink !== 1)) throw new Error();
  const handle = await open(file, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(file) !== file ||
        (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))) ||
        stat.size + line.length > 64 * 1024 * 1024) throw new Error();
    if (stat.size) {
      const tail = await handle.read(Buffer.alloc(1), 0, 1, stat.size - 1);
      if (tail.buffer[0] !== 10) throw new Error();
    }
    await handle.writeFile(line);
  } finally { await handle.close(); }
}

// Use the same accounting rules as the CLI. Select the exact fields to write
// after validation. No object from the SDK is ever written to disk directly.
function record(provider, endpoint, requestModel, requestTier, result) {
  const model = modelId(requestModel ?? result?.model);
  if (!model || /sk-|ci_live_|ci_test_|AIza|gh[pousr]_|AKIA|eyJ/.test(model) ||
      result?.error || (result?.status && result.status !== 'completed') || !result?.usage) return;
  const row = normalizeUsage(JSON.stringify({
    provider, endpoint, model, service_tier: result.service_tier ?? requestTier ?? result.usage.service_tier,
    usage: result.usage,
  })).requests?.[0];
  if (!row || row.unsupported) return;
  const { input, output, cache_read = 0, cache_write = 0 } = row;
  return JSON.stringify({ provider, endpoint, model, usage: { input, output, cache_read, cache_write } }) + '\n';
}

function replace(obj, key, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  Object.defineProperty(obj, key, { value: fn, configurable: true, writable: true, enumerable: descriptor?.enumerable });
  return () => {
    if (obj[key] !== fn) return; // Leave changes made by other instrumentation alone.
    if (descriptor) Object.defineProperty(obj, key, descriptor);
    else delete obj[key];
  };
}

function monitorStream(stream, endpoint, done) {
  const start = stream[Symbol.asyncIterator];
  let usage, gotOutput = false;
  function observe(frame) {
    try {
      if (frame.done) return done();
      const event = frame.value;
      if (endpoint === 'chat' && event?.usage && !event.choices?.length) done(event);
      if (endpoint === 'responses' && event?.type === 'response.completed') done(event.response);
      if (endpoint === 'messages') {
        if (event?.type === 'message_start') usage = event.message?.usage;
        if (event?.type === 'message_delta' && usage && event.usage?.output_tokens != null) {
          usage = { ...usage, ...event.usage };
          gotOutput = true;
        }
        if (event?.type === 'message_stop' && gotOutput) done({ usage });
      }
    } catch { done(); }
  }
  // Never iterate, tee, buffer content, or pull the stream ahead of the caller.
  // Keep the SDK object, controller, cancellation and specific iterator intact.
  replace(stream, Symbol.asyncIterator, function (...args) {
    const iterator = start.apply(this, args);
    try {
      const next = iterator.next;
      replace(iterator, 'next', function (...args) {
        const result = next.apply(this, args);
        try { result.then(observe, () => done()); } catch { done(); }
        return result;
      });
    } catch { done(); }
    return iterator;
  });
}

function observeResult(result, endpoint, done) {
  let inspected = false;
  function inspect(value) {
    if (inspected) return;
    inspected = true;
    try {
      if (typeof value?.[Symbol.asyncIterator] === 'function') monitorStream(value, endpoint, done);
      else done(value);
    } catch { done(); }
  }
  if (typeof result?.then !== 'function') return inspect(result);
  if (typeof result.asResponse !== 'function' || result.constructor === Promise) {
    result.then(inspect, () => done());
    return;
  }
  // Official SDK APIPromises parse lazily. Subscribing unconditionally could
  // consume the body before .asResponse() is used. Observe parsed paths only.
  const then = result.then;
  replace(result, 'then', function (ok, fail) {
    return then.call(this, value => {
      inspect(value);
      return typeof ok === 'function' ? ok(value) : value;
    }, error => {
      done();
      if (typeof fail === 'function') return fail(error);
      throw error;
    });
  });
  const withResponse = result.withResponse;
  if (typeof withResponse === 'function') replace(result, 'withResponse', function (...args) {
    const pair = withResponse.apply(this, args);
    try { pair.then(value => inspect(value?.data), () => done()); } catch { done(); }
    return pair;
  });
}

function direct(baseURL, provider) {
  if (baseURL == null) return true;
  const host = provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
  return baseURL === host || baseURL === host + '/';
}

/** Attach a local token recorder to one OpenAI or Anthropic server SDK client. */
export function trackUsage(client, { file = 'ai-usage.jsonl' } = {}) {
  if (!client || typeof client !== 'object') throw new TypeError('Supply a configured SDK client.');
  if (typeof file !== 'string' || !/\.(?:jsonl|ndjson)$/i.test(file) || file.includes('\0'))
    throw new TypeError('Choose a local JSONL or NDJSON file.');
  file = resolve(file);
  const existing = trackers.get(client);
  if (existing) {
    if (existing.file !== file) throw new Error('Stop the existing recorder before changing files.');
    return existing.controller;
  }
  const undo = [];
  const stats = { recorded: 0, skipped: 0, dropped: 0 };
  let pending = 0, queued = Promise.resolve(), stopped = false;
  function enqueue(line) {
    if (!line) { stats.skipped++; return; }
    if (pending >= 1024) { stats.dropped++; return; }
    pending++;
    queued = queued.then(async () => {
      try { await append(file, line); stats.recorded++; }
      catch { stats.dropped++; }
      finally { pending--; }
    });
  }
  const controller = {
    stats: () => ({ ...stats }),
    flush: () => queued,
    stop() {
      if (!stopped) {
        stopped = true;
        trackers.delete(client);
        for (const restore of undo.reverse()) {
          try { restore(); } catch { /* frozen after installation */ }
        }
      }
      return queued;
    },
  };
  try {
    const resources = [
      [client.chat?.completions, 'chat'], [client.responses, 'responses'],
      [client.embeddings, 'embeddings'], [client.messages, 'messages'],
    ];
    for (const [resource, endpoint] of resources) {
      const create = resource?.create;
      if (typeof create !== 'function') continue;
      const provider = endpoint === 'messages' ? 'anthropic' : 'openai';
      undo.push(replace(resource, 'create', function (...args) {
        const result = create.apply(this, args);
        if (stopped) return result;
        try {
          const model = args[0]?.model, tier = args[0]?.service_tier;
          if (!direct(client.baseURL, provider)) { stats.skipped++; return result; }
          let complete = false;
          observeResult(result, endpoint, value => {
            if (complete || stopped) return;
            complete = true;
            try { enqueue(record(provider, endpoint, model, tier, value)); }
            catch { stats.skipped++; }
          });
        } catch { stats.skipped++; }
        return result;
      }));
    }
    if (!undo.length) throw new Error();
  } catch {
    controller.stop();
    throw new TypeError('Use a writable OpenAI or Anthropic SDK client with a supported create method.');
  }
  trackers.set(client, { file, controller });
  return controller;
}
