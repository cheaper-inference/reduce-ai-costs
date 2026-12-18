import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const name = 'reduce-ai-costs';
const marker = '.reduce-ai-costs.json';

async function setup(t) {
  const base = await mkdtemp(join(tmpdir(), 'install costs-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'test project'), home = join(base, 'user');
  await mkdir(project);
  await mkdir(home);
  const run = (args, source = repo) => {
    const entry = JSON.stringify(pathToFileURL(join(source, 'install.mjs')).href);
    const command = [
      "import { homedir } from 'node:os';",
      'if (homedir() !== process.env.TEST_HOME) throw new Error("Fixture requires an isolated home");',
      'globalThis.fetch = () => { throw new Error("Unexpected network access") };',
      'const { installAgent } = await import(' + entry + ');',
      'try { await installAgent(process.argv.slice(1)) } catch (e) { console.error(e.message); process.exitCode = 1 }',
    ].join('\n');
    return spawnSync(process.execPath, ['--input-type=module', '-e', command, '--', ...args], {
      cwd: project, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, HOME: home, USERPROFILE: home, TEST_HOME: home },
    });
  };
  return { base, home, project, run, skill: join(project, '.agents', 'skills', name) };
}

test('a dry run and bad install arguments never create or select a different destination', async t => {
  const { base, home, project, run } = await setup(t);
  const plan = run(['--agent', 'codex', '--dry-run']);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /Would install.*\.agents.*skills.*reduce-ai-costs/);
  for (const args of [[], ['--agent', '__proto__'], ['--agent', '../foo'],
    ['--agent', 'codex', '--global', '--root', base], ['--agent', 'claude', '--agent', 'cursor'],
    ['--agent', 'codex', '--root', join(project, 'missing')], ['--agent', 'cursor', '--force']])
    assert.equal(run(args).status, 1);
  assert.deepEqual(await readdir(project), []);
  assert.deepEqual(await readdir(home), []);
  assert.match(run(['--help']).stdout, /--dry-run/);
});

test('project and global destinations are explicit, isolated and idempotent', async t => {
  const { project, home, run } = await setup(t);
  for (const [agent, folder] of Object.entries({
    codex: '.agents', agents: '.agents', cursor: '.cursor', claude: '.claude', openclaw: '.openclaw',
  })) {
    for (const global of [false, true]) {
      const args = ['--agent', agent, ...(global ? ['--global'] : [])];
      const path = join(global ? home : project, !global && agent === 'openclaw' ? '' : folder, 'skills', name);
      const result = run(args);
      assert.equal(result.status, 0, result.stderr);
      const installed = JSON.parse(await readFile(join(path, marker), 'utf8'));
      assert.equal(installed.origin, 'https://github.com/cheaper-inference/reduce-ai-costs');
      assert.match(installed.sha256, /^[\da-f]{64}$/);
      const info = await lstat(path);
      assert.match(run(args).stdout, /Already installed/);
      assert.equal((await lstat(path)).ino, info.ino);
      assert.deepEqual((await readdir(path)).sort(), [marker, 'SKILL.md', 'agents', 'references', 'scripts']);
    }
  }
});

test('the installed scripts run standalone with no package or public catalog access', async t => {
  const { base, project, run } = await setup(t);
  const other = join(base, 'other project');
  await mkdir(other);
  await writeFile(join(other, 'app.py'), 'from openai import OpenAI\nclient = OpenAI()\nclient.responses.create(model="gpt-5.4-mini")');
  const installed = run(['--agent', 'claude', '--root', other]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.deepEqual(await readdir(project), []);
  const target = join(other, '.claude', 'skills', name);
  for (const folder of ['agents', 'references', 'scripts']) {
    const original = join(repo, 'skills', name, folder);
    for (const file of (await readdir(original)).filter(f => /\.(md|mjs|yaml)$/.test(f)))
      assert.deepEqual(await readFile(join(target, folder, file)), await readFile(join(original, file)));
  }
  const result = spawnSync(process.execPath, [join(target, 'scripts/audit.mjs'), '--scan-only', '--json'], {
    cwd: other, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.calls.length, 1);
  assert.equal(report.calls[0].model, 'gpt-5.4-mini');
});

test('manual copies, changes, extra files and hard links survive --update', async t => {
  const { project, skill, run } = await setup(t);
  const args = ['--agent', 'codex', '--update'];
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), 'keep custom notes');
  assert.match(run(args).stderr, /unmanaged or modified/);
  assert.equal(await readFile(join(skill, 'SKILL.md'), 'utf8'), 'keep custom notes');
  await rm(skill, { recursive: true });
  assert.equal(run(args).status, 0);
  const extra = join(skill, '.local');
  await writeFile(extra, 'extra');
  assert.match(run(args).stderr, /unmanaged or modified/);
  assert.equal(await readFile(extra, 'utf8'), 'extra');
  await rm(extra);
  await link(join(skill, 'SKILL.md'), join(project, 'local-copy'));
  assert.match(run(args).stderr, /unmanaged or modified/);
  await rm(join(project, 'local-copy'));
  await writeFile(join(skill, 'scripts/audit.mjs'), 'keep changes');
  assert.match(run(args).stderr, /unmanaged or modified/);
  assert.equal(await readFile(join(skill, 'scripts/audit.mjs'), 'utf8'), 'keep changes');
});

test('a clean managed update replaces only the bundled skill and skips unrelated source files', async t => {
  const { skill, run, base } = await setup(t);
  const args = ['--agent', 'codex'];
  const local = join(base, 'package');
  await mkdir(local);
  for (const file of ['install.mjs', 'skills', 'package.json'])
    await cp(join(repo, file), join(local, file), { recursive: true });
  const source = join(local, 'skills', name);
  await writeFile(join(source, '.env'), 'private');
  await writeFile(join(source, 'scripts', 'unrelated.mjs'), 'private');
  await writeFile(join(source, 'agents', 'openai.yaml'), 'earlier version');
  assert.equal(run(args, local).status, 0);
  assert.ok(!(await readdir(skill)).includes('.env'));
  assert.ok(!(await readdir(join(skill, 'scripts'))).includes('unrelated.mjs'));
  assert.match(run(args).stderr, /--update/);
  assert.match(run([...args, '--update', '--dry-run']).stdout, /Would update/);
  assert.equal(await readFile(join(skill, 'agents', 'openai.yaml'), 'utf8'), 'earlier version');
  assert.match(run([...args, '--update']).stdout, /Updated/);
  assert.match(run(args).stdout, /Already installed/);
  assert.deepEqual(await readdir(join(skill, '..')), [name]);
  await writeFile(join(local, 'package.json'), '{}');
  assert.match(run([...args, '--update'], local).stderr, /missing or incomplete/);
});

test('symlinked path components and linked skill files cannot redirect an installation', async t => {
  const { project, home, run, skill } = await setup(t);
  const args = ['--agent', 'codex', '--update'];
  const parent = join(project, '.agents');
  await symlink(home, parent, 'junction');
  assert.match(run(args).stderr, /symlinks/);
  assert.deepEqual(await readdir(home), []);
  await rm(parent);
  await mkdir(join(parent, 'skills'), { recursive: true });
  await symlink(home, skill, 'junction');
  assert.match(run(args).stderr, /symlinks/);
  assert.deepEqual(await readdir(home), []);
  await rm(skill);
  assert.equal(run(args).status, 0);
  await rm(join(skill, 'scripts'), { recursive: true });
  await symlink(home, join(skill, 'scripts'), 'junction');
  assert.match(run(args).stderr, /unmanaged or modified/);
  assert.deepEqual(await readdir(home), []);
});
