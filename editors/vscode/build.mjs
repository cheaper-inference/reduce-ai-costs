import { copyFile, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../..');
const skill = 'skills/reduce-ai-costs';

// Ship the same files as the standalone skill. Never copy a checkout's
// arbitrary extra files, private configuration, symlinks or build products.
async function copy(file, target = file) {
  if (!(await lstat(join(repo, file))).isFile()) throw new Error('Expected a regular file: ' + file);
  await copyFile(join(repo, file), join(here, target));
}
await rm(join(here, 'skills'), { recursive: true, force: true });
await rm(join(here, 'LICENSE'), { force: true });
await copy('LICENSE');
await rm(join(here, 'icon.png'), { force: true });
await copy('assets/logo.png', 'icon.png');
await mkdir(join(here, skill, 'agents'), { recursive: true });
await copy(skill + '/SKILL.md');
await copy(skill + '/agents/openai.yaml');
for (const [folder, pattern] of [['scripts', /^[a-z0-9_-]+\.mjs$/], ['references', /^[a-z0-9_-]+\.md$/]]) {
  const dir = join(skill, folder);
  await mkdir(join(here, dir));
  for (const file of await readdir(join(repo, dir))) {
    if (pattern.test(file)) await copy(join(dir, file));
  }
}
