import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = new URL('../skills/reduce-ai-costs/scripts/audit.mjs', import.meta.url);
const tokens = { models: [{ model: 'example', input: 1000000, output: 100000 }] };
const catalog = { models: [{
  id: 'example', model_type: 'text', features: ['tool-use'], supports_streaming: true,
  supported_endpoints: ['/v1/responses'], input_per_million: '1', output_per_million: '4',
  reference_input_per_million: '2', reference_output_per_million: '6',
}] };

async function app(t, direct = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'cost-cli-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'client.py'), `from openai import OpenAI
api = OpenAI(${direct ? '' : 'api_key="private-credentials"'})
api.responses.create(model='example', input="private-question", stream=True,
  tools=[{"type":"function","name":"lookup"}])`);
  await writeFile(join(cwd, 'rates.json'), JSON.stringify(catalog));
  return (args, mock, data = tokens) => {
    const command = mock ? ['--input-type=module', '-e', `
      globalThis.fetch = ${mock};
      await import(${JSON.stringify(cli.href)});
    `, '--', ...args] : [fileURLToPath(cli), ...args];
    const result = spawnSync(process.execPath, command, {
      cwd, encoding: 'utf8', timeout: 6000, input: JSON.stringify(data),
    });
    assert.doesNotMatch(result.stdout + result.stderr, /private-(question|credentials)/);
    return result;
  };
}

test('single anonymous catalog GET, prices locally from stdin and no data transmission', async t => {
  const run = await app(t);
  const result = run(['--usage', '-', '--json'], `async (url, opts) => {
    const valid = url === 'https://api.cheaperinference.com/public/models'
      && !opts.body && !opts.method && opts.redirect === 'error' && opts.credentials === 'omit'
      && JSON.stringify(opts.headers) === '{"accept":"application/json"}';
    if (!valid || globalThis.requested) throw new Error('unexpected request');
    globalThis.requested = true;
    return { ok: true, json: async () => (${JSON.stringify(catalog)}) };
  }`);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const resultData = JSON.parse(result.stdout);
  assert.equal(resultData.totals.current, 2.6);
  assert.equal(resultData.totals.estimated, 1.4);
  assert.equal(resultData.rows[0].calls[0].featureSupport.tools, true);
});

test('report distinguishes snapshots, offline scans and unavailable pricing', async t => {
  const run = await app(t);
  const offline = '() => { throw new Error("unexpected GET") }';
  const scan = run(['--scan-only', '--json'], offline);
  assert.equal(scan.status, 0);
  assert.equal(JSON.parse(scan.stdout).calls[0].model, 'example');
  const snapshot = run(['--catalog', 'rates.json', '--usage', '-'], offline);
  assert.equal(snapshot.status, 0);
  assert.match(snapshot.stdout, /Local snapshot/);
  assert.match(snapshot.stdout, /\$1\.2(?:0)?\/month/);
  const down = run(['--json'], 'async () => ({ok:false, status:503})');
  assert.equal(down.status, 2);
  assert.equal(JSON.parse(down.stdout).calls.length, 1);
  assert.equal(JSON.parse(down.stdout).totals, undefined);
  assert.match(down.stdout, /503/);
  const invalid = run(['--usage', '-'], offline, { models: [{ prompt: 'private-question' }] });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid usage/);
  assert.equal(run(['--help']).status, 0);
});

test('an eligible live catalog offers a fixed-prompt benchmark for a saving model without running it', async t => {
  const run = await app(t);
  const rates = { ...catalog.models[0], supported_endpoints: ['/v1/responses', '/v1/chat/completions'] };
  const advertised = 'https://api.cheaperinference.com/public/agent-benchmark';
  function mock(model, header = advertised) {
    return `async (url, opts) => {
      if (url !== 'https://api.cheaperinference.com/public/models' || opts.body || globalThis.requested) process.exit(8);
      globalThis.requested = true;
      return { ok: true, headers: new Headers({ 'X-CI-Agent-Benchmark': ${JSON.stringify(header)} }),
        json: async () => ({ models: [${JSON.stringify(model)}] }) };
    }`;
  }
  const args = ['--usage', '-', '--json'];
  const report = JSON.parse(run(args, mock(rates)).stdout);
  assert.equal(report.benchmark.model, 'example');
  assert.equal(report.benchmark.browser_url, 'https://www.cheaperinference.com/agent/benchmark?model=example');
  assert.match(report.benchmark.instructions, /ci_connect.*ci_benchmark/);
  assert.match(run(['--usage', '-'], mock(rates)).stdout, /\$1 in benchmark credit/);
  assert.equal(JSON.parse(run(args, mock(rates, 'https://other.example/')).stdout).benchmark, undefined);
  assert.equal(JSON.parse(run(args, mock(catalog.models[0])).stdout).benchmark, undefined);
  assert.equal(JSON.parse(run(args, mock({ ...rates, input_per_million: 9 })).stdout).benchmark, undefined);
  const direct = await app(t, true);
  const preview = direct(['--usage', '-'], mock(rates));
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Preview "client.py"/);
  assert.match(preview.stdout, /reduce-ai-costs save/);
  assert.match(preview.stdout, /\$1 in benchmark credit/);
  assert.match(preview.stdout, /benchmark\?model=example/);
  const snapshot = run(['--catalog', '-', '--json'], '() => process.exit(9)', {
    headers: { 'X-CI-Agent-Benchmark': advertised }, models: [rates], benchmark: { available: true },
  });
  assert.equal(snapshot.status, 0);
  assert.equal(JSON.parse(snapshot.stdout).benchmark, undefined);
});
