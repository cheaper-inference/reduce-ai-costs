import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const path = rel => fileURLToPath(new URL('../' + rel, import.meta.url));
const entry = path('mcp.mjs');
const app = ['--root', path('examples/shop')];
const offline = [...app, '--scan-only'];
const initialize = { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } };
const call = { id: 4, method: 'tools/call', params: { name: 'analyze_ai_costs', arguments: {} } };

function run(args, messages, env = process.env) {
  const input = messages.map(m => typeof m === 'string' ? m : JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n';
  const r = spawnSync(process.execPath, [entry, ...args], { input, env, encoding: 'utf8', timeout: 6000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim().split('\n').map(line => JSON.parse(line));
}

test('MCP lists just the configured read-only tool and omits source and paths', () => {
  const [init, list, result] = run(offline, [
    initialize, { method: 'notifications/initialized' }, { id: 3, method: 'tools/list' }, call,
  ]);
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.deepEqual(list.result.tools.map(t => t.name), ['analyze_ai_costs']);
  assert.equal(list.result.tools[0].annotations.readOnlyHint, true);
  assert.equal(list.result.tools[0].annotations.openWorldHint, false);
  const body = result.result.content[0].text;
  assert.equal(JSON.parse(body).calls[0].model, 'gpt-5.4-mini');
  assert.doesNotMatch(body, /checkout\.py|lookup_delivery_date|order_id|shipping_assistant/);
});

test('MCP rejects missing roots, arbitrary paths, commands and nonempty arguments', () => {
  for (const args of [[], [...offline, '--usage', '-'], [...app, '--usage', '-'], ['--root', entry]]) {
    const r = spawnSync(process.execPath, [entry, ...args], { input: '', encoding: 'utf8', timeout: 3000 });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
  }
  const [, ...errors] = run(offline, [initialize,
    ...[{ root: '../' }, { usage: '.env' }, { command: 'pwd' }, null, []]
      .map((args, i) => ({ ...call, id: i + 2, params: { ...call.params, arguments: args } })),
    { ...call, id: 7, params: { name: 'shell' } },
  ]);
  assert.equal(errors.length, 6);
  assert.ok(errors.every(r => r.error.code === -32602));
});

test('MCP returns priced totals from operator-configured files using stateless discovery', () => {
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const [discovery, priced] = run([...app, '--catalog', path('examples/shop/catalog.json'),
    '--usage', path('examples/shop/usage.json')], [
    { id: 1, method: 'server/discover', params: { _meta } },
    { ...call, params: { ...call.params, _meta } },
  ]);
  assert.deepEqual(discovery.result.supportedVersions, ['2026-07-28']);
  const body = JSON.parse(priced.result.content[0].text);
  assert.equal(body.totals.savings, 3240);
  assert.equal(body.source, 'Local snapshot');
  assert.equal(body.rows[0].calls[0].featureSupport.tools, true);
});

test('MCP recovers after a bad request and an oversized frame without echoing input', () => {
  const replies = run(offline, ['{', 'a'.repeat(70000), initialize, { method: 'ping', id: 9 }]);
  assert.deepEqual(replies.map(r => r.error?.code ?? r.id), [-32700, -32600, 1, 9]);
  assert.ok(JSON.stringify(replies).length < 1000);
});


test('the read-only MCP reports a live benchmark handoff without making inference calls', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mock = join(dir, 'catalog.cjs');
  await writeFile(mock, `
    global.fetch = async (url, options) => {
      if (url !== 'https://api.cheaperinference.com/public/models' || options.body || global.sent) process.exit(9);
      global.sent = true;
      return { ok: true, headers: new Headers({ 'X-CI-Agent-Benchmark': 'https://api.cheaperinference.com/public/agent-benchmark' }),
        json: async () => require(${JSON.stringify(path('examples/shop/catalog.json'))}) };
    };
  `);
  const [, priced] = run([...app, '--usage', path('examples/shop/usage.json')], [initialize, call],
    { ...process.env, NODE_OPTIONS: '--require ' + JSON.stringify(mock) });
  const body = JSON.parse(priced.result.content[0].text);
  assert.equal(body.benchmark.tool, 'ci_connect');
  assert.equal(body.benchmark.hosted_tool, 'start_free_benchmark');
  assert.equal(body.benchmark.model, 'gpt-5.4-mini');
  assert.doesNotMatch(priced.result.content[0].text, /checkout\.py|lookup_delivery_date|order_id|shipping_assistant/);
});
