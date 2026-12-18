import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = path => JSON.parse(readFileSync(join(root, path), 'utf8'));
const pkg = json('package.json');

test('Claude marketplace resolves to the published plugin at the repository root', () => {
  const marketplace = json('.claude-plugin/marketplace.json');
  assert.equal(marketplace.name, 'cheaper-inference-costs');
  assert.equal(marketplace.owner.name, 'Cheaper Inference');
  assert.equal(marketplace.plugins.length, 1);
  const [entry] = marketplace.plugins;
  assert.equal(entry.source, './');
  assert.equal(entry.name, json(join(entry.source, '.claude-plugin/plugin.json')).name);
});

test('Cursor and Claude discover the same skill without starting a server or installing hooks', () => {
  for (const client of ['cursor', 'claude']) {
    const plugin = json('.' + client + '-plugin/plugin.json');
    assert.equal(plugin.name, pkg.name);
    assert.equal(plugin.version, pkg.version);
    assert.equal(plugin.license, pkg.license);
    assert.equal(plugin.repository, 'https://github.com/cheaper-inference/reduce-ai-costs');
    assert.ok(plugin.description && plugin.author.name);
    const icon = client === 'claude' ? plugin.icon : plugin.logo;
    assert.equal(join(root, icon), join(root, 'assets/logo.png'));
    assert.equal(readFileSync(join(root, icon)).subarray(1, 4).toString(), 'PNG');
    assert.equal(plugin.hooks, undefined);
    assert.equal(plugin.mcpServers, undefined);
    // Both clients discover skills/<name>/SKILL.md by default.
    assert.equal(plugin.skills, undefined);
  }
  const names = readdirSync(join(root, 'skills'), { withFileTypes: true })
    .filter(item => item.isDirectory()).map(item => item.name);
  assert.deepEqual(names, [pkg.name]);
  const skill = join(root, 'skills', pkg.name);
  const instructions = readFileSync(join(skill, 'SKILL.md'), 'utf8');
  assert.match(instructions, /^---\r?\nname: reduce-ai-costs\r?\ndescription: .+/);
  for (const [, relative] of instructions.matchAll(/\]\((references\/[\w-]+\.md)(?:#[\w-]+)?\)/g)) {
    assert.ok(readFileSync(join(skill, relative), 'utf8').trim(), relative);
  }
  const scan = JSON.parse(execFileSync(process.execPath, [
    join(skill, 'scripts/audit.mjs'), '--root', '.', '--scan-only', '--json'
  ], { cwd: join(root, 'examples/shop'), encoding: 'utf8', timeout: 10000 }));
  assert.deepEqual(scan.calls.map(call => call.model), ['gpt-5.4-mini']);
});
