import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const help = `reduce-ai-costs install --agent codex|claude|cursor|openclaw|agents
                        [--root DIR | --global] [--dry-run] [--update]

Install the bundled Reduce AI Costs skill in the current project or workspace.
--root DIR    Choose an existing project directory.
--global      Use your home folder for this agent, across local projects.
--dry-run     Check the target and print the plan without creating files.
--update      Replace a previous managed installation only if unchanged.
No settings, API keys or application code are modified.`;

const name = 'reduce-ai-costs';
const origin = 'https://github.com/cheaper-inference/reduce-ai-costs';
const marker = '.reduce-ai-costs.json';
const paths = { codex: '.agents', agents: '.agents', claude: '.claude', cursor: '.cursor', openclaw: '.openclaw' };
const packageRoot = dirname(fileURLToPath(import.meta.url));
const folders = ['agents', 'references', 'scripts'];
// Only these files belong in another application's repository. Never copy an
// arbitrary checkout, its exports, local configuration or additional scripts.
const files = [
  'SKILL.md', 'agents/openai.yaml',
  ...['benchmark', 'connect', 'imports', 'migrate', 'next-steps', 'save', 'sqlite', 'usage', 'verify']
    .map(file => 'references/' + file + '.md'),
  ...['audit', 'benchmark', 'compare', 'connect', 'estimate', 'html', 'imports', 'insights',
    'migrate', 'monitor', 'report', 'routing', 'save', 'scan', 'sqlite', 'verify'].map(file => 'scripts/' + file + '.mjs'),
];

async function stat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function directory(path, create = false) {
  if (!(await stat(path))) {
    if (!create) return false;
    await mkdir(path);
  }
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== path)
    throw new Error('The skill path cannot contain symlinks, junctions or non-directory entries.');
  return true;
}

async function regular(file, installed = false) {
  const info = await lstat(file);
  if (!info.isFile() || (installed && info.nlink !== 1) || await realpath(file) !== file)
    throw new Error('Expected a regular file.');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size > 4194304)
      throw new Error('Unexpected file in the skill.');
    return await handle.readFile();
  } finally { await handle.close(); }
}

function digest(entries) {
  const hash = createHash('sha256');
  for (const key of [...entries.keys()].sort()) {
    const sum = createHash('sha256').update(entries.get(key)).digest('hex');
    hash.update(key + '\0' + sum + '\n');
  }
  return hash.digest('hex');
}

async function bundle() {
  try {
    const base = await realpath(packageRoot);
    const meta = JSON.parse(await regular(join(base, 'package.json')));
    if (meta.name !== name || meta.repository?.url !== 'git+' + origin + '.git' ||
        !/^\d+\.\d+\.\d+[-+.\w]*$/.test(meta.version)) throw new Error();
    const root = join(base, 'skills', name);
    const entries = new Map();
    for (const key of files) entries.set(key, await regular(join(root, key)));
    if (!/^name: reduce-ai-costs\r?$/m.test(entries.get('SKILL.md').toString())) throw new Error();
    return { entries, record: { origin, format: 1, version: meta.version, sha256: digest(entries) } };
  } catch {
    throw new Error('The packaged skill is missing or incomplete. Reinstall from ' + origin + '.');
  }
}

// Do not trust a manifest's paths. Inspect the actual tree, including extra
// files, to keep a local customization from being silently replaced.
async function installed(root) {
  if (!await directory(root)) return null;
  try {
    const meta = JSON.parse(await regular(join(root, marker), true));
    if (meta.origin !== origin || meta.format !== 1 || typeof meta.version !== 'string') throw new Error();
    const entries = new Map();
    for (const item of await readdir(root)) {
      if (item === marker) continue;
      if (item === 'SKILL.md') entries.set(item, await regular(join(root, item), true));
      else {
        if (!folders.includes(item) || !await directory(join(root, item))) throw new Error();
        for (const child of await readdir(join(root, item))) {
          const key = item + '/' + child;
          if (!files.includes(key)) throw new Error();
          entries.set(key, await regular(join(root, key), true));
        }
      }
    }
    if (!entries.has('SKILL.md') || meta.sha256 !== digest(entries)) throw new Error();
    return meta;
  } catch {
    throw new Error('Existing skill is unmanaged or modified. Review and move it aside before installing. No files replaced.');
  }
}

async function publish(parent, target, payload, prior) {
  const stage = await mkdtemp(join(parent, '.reduce-ai-costs-'));
  const next = join(stage, 'next'), backup = join(stage, 'previous');
  let moved = false;
  try {
    await mkdir(next);
    for (const folder of folders) await mkdir(join(next, folder));
    for (const [key, content] of payload.entries) await writeFile(join(next, key), content, { flag: 'wx' });
    await writeFile(join(next, marker), JSON.stringify(payload.record, null, 2) + '\n', { flag: 'wx' });
    if (!await directory(parent) || (await installed(target))?.sha256 !== prior?.sha256)
      throw new Error('The installation changed while staging. Check its location and try again.');
    if (prior) {
      await rename(target, backup);
      moved = true;
      if ((await installed(backup))?.sha256 !== prior.sha256) throw new Error('The previous skill changed during update.');
    }
    await rename(next, target);
    moved = false;
  } finally {
    if (moved) {
      try { await rename(backup, target); }
      catch { throw new Error('Restore your previous skill from ' + JSON.stringify(backup) + '.'); }
    }
    await rm(stage, { recursive: true, force: true });
  }
}

export async function installAgent(argv) {
  if (argv.includes('--help')) return console.log(help);
  const flags = argv.filter(arg => arg.startsWith('--')).map(arg => arg.split('=')[0]);
  if (new Set(flags).size !== flags.length) throw new Error('Specify each install option only once.');
  const bool = { type: 'boolean' }, string = { type: 'string' };
  const { values: args } = parseArgs({ args: argv, options: {
    agent: string, root: string, global: bool, 'dry-run': bool, update: bool,
  } });
  if (!Object.hasOwn(paths, args.agent)) throw new Error('Choose --agent codex, claude, cursor, openclaw or agents.');
  if (args.global && args.root !== undefined) throw new Error('Choose either --root DIR or --global.');
  const base = args.global ? homedir() : args.root ?? '.';
  if (!base || !(await stat(resolve(base)))?.isDirectory())
    throw new Error('Choose an existing project or home directory without a symlink at its root.');
  const payload = await bundle();
  let parent = await realpath(resolve(base));
  const segments = args.agent === 'openclaw' && !args.global ? ['skills'] : [paths[args.agent], 'skills'];
  for (const segment of segments) {
    parent = join(parent, segment);
    await directory(parent, !args['dry-run']);
  }
  const target = join(parent, name);
  const prior = await installed(target);
  const label = name + ' ' + payload.record.version + ' at ' + JSON.stringify(target);
  if (prior?.sha256 === payload.record.sha256 && prior.version === payload.record.version)
    return console.log('Already installed ' + label);
  if (prior && !args.update) throw new Error('An earlier managed copy exists. Add --update to replace it.');
  if (args['dry-run']) return console.log((prior ? 'Would update ' : 'Would install ') + label);
  await publish(parent, target, payload, prior);
  console.log((prior ? 'Updated ' : 'Installed ') + label);
  console.log('Start a new agent session and ask "Use Reduce AI Costs to audit this app. Show savings before making changes."');
}
