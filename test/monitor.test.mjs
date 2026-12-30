import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { monitorReport } from '../skills/reduce-ai-costs/scripts/monitor.mjs';

const model = (id, n) => ({
  id, model_type: 'text', supported_endpoints: ['/v1/chat/completions'], supports_streaming: true,
  reference_input_per_million: String(n), reference_output_per_million: String(4 * n),
  input_per_million: String(n * 0.7), output_per_million: String(n * 2.8),
});
const catalog = { models: [model('gpt-old', 1), model('gpt-new', 2), model('gpt-third', 3)] };
const call = (model, path = 'src/index.ts', line = 10) =>
  ({ model, path, line, provider: 'openai', endpoint: 'chat', sdk: 'openai', features: ['streaming'], customBase: false });
const tree = (...calls) => ({ files: 1, calls, sdks: ['openai'], warnings: [] });
const base = tree(call('gpt-old')), head = tree(call('gpt-new'));
const usage = { days: 15, models: [{ model: 'gpt-old', input: 1000000, output: 250000, current_usd: 0.01 }] };
const options = { base, head, usage, catalog };

test('prices matched routes at fixed public list rates and scales attributable volume', () => {
  const report = monitorReport({ ...options, budgetUsd: 7 });
  assert.equal(report.rows[0].change, 'changed');
  assert.equal(report.rows[0].before.unitList, 2);
  assert.equal(report.rows[0].after.unitList, 4);
  assert.equal(report.rows[0].after.unitCheaper, 2.8);
  assert.equal(report.rows[0].unitListDelta, 2);
  assert.equal(report.rows[0].monthlyListDelta, 4);
  assert.equal(report.previousMonthlyList, 4);
  assert.equal(report.monthlyList, 8);
  assert.equal(report.monthlyCheaper, 5.6);
  assert.equal(report.status, 'over budget');
  assert.equal(monitorReport({ ...options, budgetUsd: 8 }).status, 'within budget');
  assert.equal(monitorReport({ ...options, usage: undefined }).monthlyList, null);
});

test('separates removals and additions when files, endpoints or ambiguous calls change', () => {
  for (const proposed of [call('gpt-new', 'other.ts'), { ...call('gpt-new'), endpoint: 'responses' }, call(null)]) {
    const report = monitorReport({ ...options, head: tree(proposed), budgetUsd: 0 });
    assert.deepEqual(report.rows.map(r => r.change).sort(), ['added', 'removed']);
    assert.equal(report.status, 'incomplete');
    assert.equal(report.monthlyList, null);
  }
  const ambiguous = monitorReport({ ...options, base: tree(call('gpt-old'), call('gpt-third')) });
  assert.deepEqual(ambiguous.rows.map(r => r.change).sort(), ['added', 'removed', 'removed']);
  const same = monitorReport({ base, head: tree(call('gpt-old', 'src/index.ts', 27)), catalog });
  assert.equal(same.rows[0].change, 'unchanged');
});

test('does not double count an aggregate, guess missing rates or project an undated request sample', () => {
  const duplicate = tree(call('gpt-old'), call('gpt-old', 'site.ts'));
  const result = monitorReport({ head: duplicate, catalog, usage, budgetUsd: 100 });
  assert.equal(result.unmatched, 1);
  assert.equal(result.status, 'incomplete');
  const scoped = { models: ['site.ts', 'src/index.ts'].map(path => ({ ...usage.models[0], path })) };
  assert.equal(monitorReport({ head: duplicate, catalog, usage: scoped }).monthlyList, 4);
  assert.throws(() => monitorReport({ head: base, catalog, usage: { requests: usage.models } }), /days/);
  assert.throws(() => monitorReport({ head: base, catalog, usage: { models: [...usage.models, scoped.models[1]] } }), /overlap/i);
  const tier = { models: [{ ...catalog.models[0], input_token_price_threshold: 10000 }] };
  const high = monitorReport({ head: base, catalog: tier, usage: { days: 1, requests: usage.models }, budgetUsd: 2000 });
  assert.equal(high.status, 'incomplete');
  const pricy = { models: [{ ...catalog.models[0], reference_input_per_million: null }] };
  assert.equal(monitorReport({ head: base, catalog: pricy, usage }).monthlyList, null);
});

const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const script = new URL('../skills/reduce-ai-costs/scripts/monitor.mjs', import.meta.url).href;
async function fixture(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'cost-monitor-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const revision of ['old', 'new']) {
    await mkdir(join(folder, revision));
    await writeFile(join(folder, revision, 'app.ts'), `throw new Error('never execute this');
      import OpenAI from 'openai';
      const client = new OpenAI();
      client.chat.completions.create({ model:'gpt-${revision}', stream:true });`);
  }
  await writeFile(join(folder, 'prices.json'), JSON.stringify(catalog));
  await writeFile(join(folder, 'usage.json'), JSON.stringify(usage));
  return folder;
}

test('offline CLI returns status 2 when over budget and 0 for a recurring review within budget', async t => {
  const cwd = await fixture(t);
  const args = [bin, 'monitor', '--catalog', 'prices.json', '--usage', 'usage.json', '--budget-usd', '5'];
  const run = spawnSync(process.execPath, [...args, '--base', 'old', '--root', 'new', '--json'], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(JSON.parse(run.stdout).monthlyList, 8);
  assert.match(execFileSync(process.execPath, [...args, '--root', 'old'], { cwd, encoding: 'utf8' }), /within budget/);
});

const repo = 'acme/example';
const trusted = { number: 12, author_association: 'MEMBER', head: { repo: { full_name: repo } }, base: { repo: { full_name: repo } } };
async function action(folder, pr, changes = {}) {
  const env = {
    GITHUB_WORKSPACE: folder, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: join(folder, 'output'),
    GITHUB_EVENT_PATH: join(folder, 'event.json'), GITHUB_EVENT_NAME: 'pull_request', GITHUB_REPOSITORY: repo,
    GITHUB_API_URL: 'https://api.github.com', COST_ROOT: 'new', COST_BASE: 'old', COST_CATALOG: 'prices.json',
    COST_GITHUB_TOKEN: 'dummy', ...changes,
  };
  await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: pr }));
  const code = `import { monitor } from '${script}';
    globalThis.fetch = async (url, req) => {
      if (req.redirect !== 'error' || req.headers.authorization !== 'Bearer dummy' ||
          req.method !== 'POST' || !JSON.parse(req.body).body.includes('changed')) throw Error('invalid comment');
      console.log(url);
      return new Response('');
    };
    await monitor(['--github']);`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: folder, env, encoding: 'utf8' });
}

test('action writes a summary, posts only when opted in to a trusted same-repository PR, never follows symlinks', async t => {
  const folder = await fixture(t);
  for (const [pr, env] of [[trusted, {}], [{ ...trusted, author_association: 'NONE' }, { COST_COMMENT: 'true' }],
    [{ ...trusted, head: { repo: { full_name: 'fork/repo' } } }, { COST_COMMENT: 'true' }],
    [trusted, { COST_COMMENT: 'true', GITHUB_EVENT_NAME: 'pull_request_target' }]]) {
    const run = await action(folder, pr, env);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^::warning title=AI costs increased::[^\n]+\n$/);
    assert.doesNotMatch(run.stdout, /https:|dummy/);
  }
  const good = await action(folder, trusted, { COST_COMMENT: 'true' });
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stdout.trim().split('\n').at(-1), 'https://api.github.com/repos/acme/example/issues/12/comments');
  const summary = await readFile(join(folder, 'output'), 'utf8');
  assert.match(summary, /gpt-old.*gpt-new/);
  assert.doesNotMatch(summary, /dummy|never execute/);
  await symlink(join(folder, 'prices.json'), join(folder, 'link.json'));
  for (const env of [{ COST_CATALOG: 'link.json' }, { COST_CATALOG: '../outside.json' }, { COST_ROOT: '.' }]) {
    const run = await action(folder, trusted, env);
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
  }
});

test('opt-in PR gate uses a fixed basket or the supplied volume and fails closed for unknown changes', async t => {
  const folder = await fixture(t);
  const cli = (...args) => spawnSync(process.execPath, [bin, 'monitor', '--catalog', 'prices.json', '--root', 'new',
    '--fail-on-increase', ...args], { cwd: folder, encoding: 'utf8' });
  assert.equal(cli().status, 1);
  const flagged = cli('--base', 'old', '--json');
  assert.equal(flagged.status, 2);
  assert.equal(JSON.parse(flagged.stdout).regressions, 1);
  assert.equal(JSON.parse(flagged.stdout).metric, 'unitListDelta');
  const billed = cli('--base', 'old', '--usage', 'usage.json');
  assert.equal(billed.status, 2);
  assert.match(billed.stdout, /Cost increase detected/);
  assert.equal((await action(folder, trusted, { COST_FAIL_INCREASE: 'true' })).status, 2);
  const original = await readFile(join(folder, 'old/app.ts'), 'utf8');
  await writeFile(join(folder, 'new/app.ts'), original);
  assert.equal(cli('--base', 'old').status, 0);
  await writeFile(join(folder, 'new/app.ts'), original.replace('gpt-old', 'gpt-unpriced'));
  const unknown = cli('--base', 'old');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stdout, /Incomplete comparison/);
});
