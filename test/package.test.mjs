import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('an offline npm install exposes the CLI, recorder and self-contained Codex skill', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const app = await mkdtemp(join(tmpdir(), 'cost app '));
  t.after(() => rm(app, { recursive: true, force: true, maxRetries: 3 }));
  const env = { ...process.env, npm_config_cache: join(app, '.cache'), npm_config_offline: 'true',
    npm_config_update_notifier: 'false', npm_config_pack_destination: app };
  const opts = { cwd: app, env, encoding: 'utf8', stdio: 'pipe', timeout: 30000 };
  const [{ filename }] = JSON.parse(execSync('npm pack --json --ignore-scripts', { ...opts, cwd: root }));
  await rename(join(app, filename), join(app, 'release.tgz'));
  await writeFile(join(app, 'package.json'), '{"name":"consumer","private":true}');
  execSync('npm install --ignore-scripts --no-audit --no-fund ./release.tgz', opts);

  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(execSync('npm exec -- reduce-ai-costs --version', opts).trim(), version);
  const demo = JSON.parse(execSync('npm exec -- reduce-ai-costs --demo --json', opts));
  assert.equal(demo.totals.savings, 3240);
  const code = "import { trackUsage } from 'reduce-ai-costs'; console.log(typeof trackUsage)";
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], opts).trim(), 'function');

  execSync('npm exec -- reduce-ai-costs install --agent codex', opts);
  await writeFile(join(app, 'app.py'), 'from openai import OpenAI\nclient = OpenAI()\nclient.responses.create(model="gpt-5.4-mini")\n');
  const audit = join(app, '.agents', 'skills', 'reduce-ai-costs', 'scripts', 'audit.mjs');
  const scan = JSON.parse(execFileSync(process.execPath, [audit, '--scan-only', '--json'], opts));
  assert.deepEqual(scan.calls.map(c => c.model), ['gpt-5.4-mini']);
});
