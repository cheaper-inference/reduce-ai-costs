import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin.mjs', import.meta.url));
const prices = { model_type: 'text', input_per_million: 1, output_per_million: 2,
  reference_input_per_million: 2, reference_output_per_million: 4, supports_streaming: true,
  supported_endpoints: ['/v1/messages', '/v1/chat/completions', '/v1/responses'] };
const models = ['gpt', 'claude'].map(id => ({ ...prices, id }));
const py = `from openai import OpenAI
client = OpenAI()
def send():
    return client.chat.completions.create(model="gpt", messages=[], stream=True)
`;
const js = `import Anthropic from "@anthropic-ai/sdk";
const client = new Anthropic();
export const result = client.messages.create({model:"claude", messages:[], max_tokens:8});
`;

async function setup(t, files, catalog = models) {
  const root = await mkdtemp(join(tmpdir(), 'migration-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = (file, body) => writeFile(join(root, file), body);
  for (const [file, body] of Object.entries(files)) await write(file, body);
  await write('catalog.json', JSON.stringify({ models: catalog }));
  const read = file => readFile(join(root, file), 'utf8');
  const run = (options = [], env = {}) => spawnSync(process.execPath, [cli, 'migrate',
    '--root', root, '--catalog', join(root, 'catalog.json'), ...options],
  { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, ...env } });
  return { root, run, read };
}

test('preview shows only the patch, writes require --apply and repeat runs are safe', async t => {
  const original = py.replaceAll('\n', '\r\n') + '# private prompt\r\n';
  const { run, read } = await setup(t, { 'app.py': original });
  const preview = run();
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /-client = OpenAI\(\)/);
  assert.doesNotMatch(preview.stdout, /private prompt|messages=/);
  assert.equal(await read('app.py'), original);
  assert.equal(run(['--pr']).status, 1);
  assert.equal(await read('app.py'), original);
  assert.equal(run(['--apply']).status, 0);
  const after = await read('app.py');
  assert.match(after, /CHEAPER_INFERENCE_ENABLED/);
  assert.ok(after.endsWith(original.slice(original.indexOf('def send'))));
  assert.doesNotMatch(after, /(?<!\r)\n/);
  assert.match(run(['--apply']).stdout, /No eligible/);
  assert.equal(await read('app.py'), after);
});

test('JavaScript Anthropic mock isolates credentials, checks the host and rolls back', async t => {
  const { run, root } = await setup(t, { 'app.mjs': js });
  const dir = join(root, 'node_modules/@anthropic-ai/sdk');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.js'), `module.exports = class {
    constructor(opts) { this.messages = {create: args => ({opts, args})} }
  };`);
  assert.equal(run(['--apply']).status, 0);
  const execute = env => spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { result } from "./app.mjs"; console.log(JSON.stringify(result));'],
  { cwd: root, encoding: 'utf8', env: { ANTHROPIC_API_KEY: 'original', ...env } });
  const on = { CHEAPER_INFERENCE_ENABLED: '1' };
  assert.equal(execute(on).status, 1);
  assert.equal(execute({ ...on, CHEAPER_INFERENCE_API_KEY: 'original' }).status, 1);
  const enabled = { ...on, CHEAPER_INFERENCE_API_KEY: 'dedicated' };
  assert.equal(execute({ ...enabled, ANTHROPIC_AUTH_TOKEN: 'other' }).status, 1);
  assert.deepEqual(JSON.parse(execute(enabled).stdout), {
    opts: { baseURL: 'https://api.cheaperinference.com', apiKey: 'dedicated' },
    args: { model: 'claude', messages: [], max_tokens: 8 },
  });
  assert.equal(JSON.parse(execute({ CHEAPER_INFERENCE_API_KEY: 'dedicated' }).stdout).opts, undefined);
});

test('Python OpenAI mock checks routing, key and unmodified streaming arguments', async t => {
  if (spawnSync('python3', ['-V']).status !== 0) return t.skip('python3 unavailable');
  const { run, root } = await setup(t, { 'app.py': py });
  assert.equal(run(['--apply']).status, 0);
  const fixture = `import sys, types
class OpenAI:
    def __init__(self, **kwargs):
        self.opts = kwargs
        self.chat = self.completions = self
    def create(self, **kwargs):
        return kwargs
sys.modules["openai"] = types.SimpleNamespace(OpenAI=OpenAI)
import app
assert app.send() == dict(model="gpt", messages=[], stream=True)
assert app.client.opts == ({} if sys.argv[1] == "off" else
    dict(api_key="dedicated", base_url="https://api.cheaperinference.com/v1"))`;
  for (const enabled of [true, false]) {
    execFileSync('python3', ['-B', '-S', '-c', fixture, enabled ? 'on' : 'off'], { cwd: root, stdio: 'pipe', env: {
      PATH: process.env.PATH, OPENAI_API_KEY: 'original', CHEAPER_INFERENCE_API_KEY: 'dedicated',
      CHEAPER_INFERENCE_ENABLED: enabled ? '1' : '0' } });
  }
});

test('selects one model across files and supports JS OpenAI and Python Anthropic', async t => {
  const code = js.replace('Anthropic', 'OpenAI').replace('@anthropic-ai/sdk', 'openai')
    .replace('new Anthropic', 'new OpenAI').replace('messages.create', 'responses.create').replace('claude', 'gpt');
  const other = py.replaceAll('OpenAI', 'Anthropic').replace('openai', 'anthropic')
    .replace('chat.completions', 'messages').replace('gpt', 'claude');
  const { run, read } = await setup(t, { 'app.ts': code, 'app.py': other });
  assert.equal(run(['--apply']).status, 1);
  assert.equal(run(['--model', 'gpt', '--apply']).status, 0);
  assert.match(await read('app.ts'), /baseURL: "https:\/\/api\.cheaperinference\.com\/v1"/);
  assert.equal(await read('app.py'), other);
  assert.equal(run(['--model', 'claude', '--apply']).status, 0);
  assert.match(await read('app.py'), /base_url="https:\/\/api\.cheaperinference\.com"/);
});

test('leaves ambiguous, shared, unsupported, sensitive and unpriced clients untouched', async t => {
  const files = {
    'lib.py': py,
    'consumer.py': 'from lib import client as shared\n',
    'alias.py': py + 'secondary = client\n',
    'mixed.py': py + 'client.responses.create(model="claude", input=[])\n',
    'custom.py': py.replace('OpenAI()', 'OpenAI(base_url="https://custom.example")'),
    'already.py': py.replace('OpenAI()', 'OpenAI(base_url="https://api.cheaperinference.com/v1")'),
    'opaque.py': py.replace('OpenAI()', 'OpenAI(**config)'),
    'override.mjs': js.replace('messages:[]', 'messages:[], model: runtime'),
    'dynamic.py': py.replace('"gpt"', 'user_model'),
    'hosted.py': py.replace('stream=True', 'tools=[{"type":"web_search"}]'),
    'literal.py': py.replace('OpenAI()', 'OpenAI(api_key="sk-private-string")'),
    'hidden.py': py + 'token = "other-private-string"\n',
    'missing.py': py.replace('"gpt"', '"no-price"'),
    'linked.py': py,
    'shared.mjs': js + 'export { client };\n',
    'unsafe.mjs': js.replace('messages:[]', 'messages:[], ...custom'),
  };
  const { run, read, root } = await setup(t, files, [...models, { ...prices, id: 'no-price', output_per_million: null }]);
  await link(join(root, 'linked.py'), join(root, 'another.py'));
  const result = run(['--apply']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No eligible/);
  assert.doesNotMatch(result.stdout + result.stderr, /private-string/);
  for (const [file, content] of Object.entries(files)) assert.equal(await read(file), content);
});

test('draft PR uses a clean remote tip and isolated commit, with fake gh and intercepted push', async t => {
  if (process.platform === 'win32' || spawnSync('git', ['--version']).status !== 0) return t.skip('POSIX Git fixture');
  const { run, read, root } = await setup(t, { 'app.py': py });
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file', HOME: root };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe', env }).trim();
  git('init', '-q');
  git('config', 'user.email', 'test@example.org');
  git('config', 'user.name', 'Fixture');
  git('checkout', '-qb', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example/fixture.git');
  git('add', '--', 'app.py', 'catalog.json');
  git('commit', '-qm', 'original');
  const initial = git('rev-parse', 'HEAD');
  const dir = join(root, '.git', 'mock');
  await mkdir(dir);
  await writeFile(join(dir, 'git'), `#!/bin/sh
if [ "$3" = push ]; then
  echo "$7" > .git/mock/pushed
  exit 0
fi
PATH="$REAL_PATH" exec git "$@"
`, { mode: 0o755 });
  await writeFile(join(dir, 'gh'), `#!/bin/sh
case "$1 $2" in
  "repo view") echo main ;;
  "api repos/example/fixture/commits/main") echo "$MOCK_COMMIT" ;;
  "pr create") echo "$@" > .git/mock/args; echo https://github.com/example/fixture/pull/1 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const launch = () => run(['--apply', '--pr'], { ...env, PATH: dir + delimiter + env.PATH,
    REAL_PATH: env.PATH, MOCK_COMMIT: initial });
  await writeFile(join(root, 'unrelated.txt'), 'leave alone');
  const dirty = launch();
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /preflight/);
  assert.equal(await read('app.py'), py);
  await rm(join(root, 'unrelated.txt'));
  const published = launch();
  assert.equal(published.status, 0, published.stderr);
  assert.match(published.stdout, /example\/fixture\/pull\/1/);
  const [commit, ref] = (await read('.git/mock/pushed')).trim().split(':');
  assert.match(ref, /^refs\/heads\/cheaper-inference-/);
  assert.match(await read('.git/mock/args'), /--draft --repo example\/fixture --base main --head cheaper-inference-/);
  assert.equal(git('rev-parse', 'HEAD'), initial);
  assert.equal(git('rev-parse', commit + '^'), initial);
  assert.equal(git('diff', '--cached', '--name-only'), '');
  assert.equal(git('diff', '--name-only', initial, commit), 'app.py');
  assert.equal(git('show', commit + ':app.py'), (await read('app.py')).trim());
});

test('standalone migration help is offline and preview fetches only the anonymous catalog', async t => {
  const { root, read } = await setup(t, { 'app.py': py });
  const url = new URL('../skills/reduce-ai-costs/scripts/migrate.mjs', import.meta.url);
  const help = execFileSync(process.execPath, [fileURLToPath(url), '--help'], { encoding: 'utf8' });
  assert.match(help, /--apply/);
  const script = `import {runMigration} from ${JSON.stringify(url.href)};
    import assert from 'node:assert/strict';
    let requests = 0;
    globalThis.fetch = async (url, options) => {
      requests++;
      assert.equal(url, 'https://api.cheaperinference.com/public/models');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.deepEqual(options.headers, { accept: 'application/json' });
      assert.equal(options.body, undefined);
      return { ok: true, json: () => ({ models: ${JSON.stringify(models)} }) };
    };
    await runMigration([]);
    assert.equal(requests, 1);`;
  const preview = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' });
  assert.match(preview, /Preview only/);
  assert.equal(await read('app.py'), py);
});
