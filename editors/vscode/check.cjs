const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readFile, readdir, symlink, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const manifest = require('./package.json');
const { activate } = require('./extension.cjs');

const sample = join(__dirname, '../../examples/shop');
const uri = fsPath => ({ scheme: 'file', fsPath });
function editor(root) {
  const callbacks = {};
  const state = { errors: [], files: [], trusted: true, confirm: true, reports: [] };
  activate({ subscriptions: [] }, {
    ProgressLocation: { Notification: 15 },
    commands: { registerCommand: (name, callback) => { callbacks[name] = callback; } },
    workspace: {
      get isTrusted() { return state.trusted; },
      workspaceFolders: [{ uri: uri(root) }],
      openTextDocument: doc => doc,
    },
    window: {
      showInformationMessage: () => state.confirm ? 'Install Skill' : undefined,
      showErrorMessage: msg => state.errors.push(msg),
      showOpenDialog: () => state.files.length ? [uri(state.files.shift())] : undefined,
      withProgress: (_, fn) => fn({}, { onCancellationRequested: cb => { if (state.cancel) cb(); } }),
      showTextDocument: doc => state.reports.push(doc),
    },
  });
  assert.deepEqual(Object.keys(callbacks), manifest.contributes.commands.map(c => c.command));
  return Object.assign(state, { run: name => callbacks['reduceAiCosts.' + name]() });
}
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'ai costs editor '));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('the bundled skill matches the standalone distribution', async () => {
  assert.deepEqual(await readFile(manifest.icon), await readFile('../../assets/logo.png'));
  const path = manifest.contributes.chatSkills[0].path;
  assert.equal(path, './skills/reduce-ai-costs/SKILL.md');
  assert.match(await readFile(path, 'utf8'), /^name: reduce-ai-costs$/m);
  for (const dir of ['agents', 'scripts', 'references', '']) {
    const local = join('skills/reduce-ai-costs', dir);
    for (const file of await readdir(join('../..', local), { withFileTypes: true })) {
      if (file.isFile()) assert.deepEqual(await readFile(join(local, file.name)), await readFile(join('../..', local, file.name)));
    }
  }
});

test('audit runs in the bundled worker without imports from the project', async t => {
  const root = await workspace(t);
  await writeFile(join(root, 'app.mjs'), 'throw Error("forbidden");\nconst client = new OpenAI();\nclient.responses.create({ model:"gpt-5.4-mini", input:"keep private", max_output_tokens:8192 });');
  const ui = editor(root);
  await ui.run('audit');
  assert.deepEqual(ui.errors, []);
  assert.equal(ui.reports[0].language, 'plaintext');
  assert.match(ui.reports[0].content, /gpt-5.4-mini/);
  assert.match(ui.reports[0].content, /Check answer length/);
  assert.doesNotMatch(ui.reports[0].content, /keep private|forbidden/);
  assert.deepEqual(await readdir(root), ['app.mjs']);
});

test('offline comparison uses only the selected JSON files', async () => {
  const ui = editor(sample);
  ui.files.push(join(sample, 'catalog.json'), join(sample, 'usage.json'));
  await ui.run('compare');
  assert.deepEqual(ui.errors, []);
  assert.match(ui.reports[0].content, /\$3,240\/month/);
  ui.files.push(join(sample, 'catalog.json'), join(sample, 'catalog.json'));
  await ui.run('compare');
  assert.match(ui.errors[0], /valid pricing snapshot/);
  await ui.run('compare');
  ui.cancel = true;
  await ui.run('audit');
  assert.equal(ui.reports.length, 1);
});

test('installation requires trust and confirmation and preserves any prior version', async t => {
  const root = await workspace(t);
  const ui = editor(root);
  ui.trusted = false;
  await ui.run('install');
  assert.match(ui.errors.pop(), /trusted workspace/);
  ui.trusted = true;
  ui.confirm = false;
  await ui.run('install');
  assert.deepEqual(await readdir(root), []);
  ui.confirm = true;
  await ui.run('install');
  assert.deepEqual(ui.errors, []);
  const entry = join(root, '.github/skills/reduce-ai-costs/SKILL.md');
  assert.match(await readFile(entry, 'utf8'), /name: reduce-ai-costs/);
  await writeFile(entry, 'custom');
  await ui.run('install');
  assert.match(ui.errors[0], /already exists/);
  assert.equal(await readFile(entry, 'utf8'), 'custom');
});

test('installation refuses linked directories', async t => {
  const root = await workspace(t);
  const outside = await workspace(t);
  await symlink(outside, join(root, '.github'), 'junction');
  const ui = editor(root);
  await ui.run('install');
  assert.match(ui.errors[0], /regular directories/);
  assert.deepEqual(await readdir(outside), []);
});
