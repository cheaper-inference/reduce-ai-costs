import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { documentShell, reportView } from '../skills/reduce-ai-costs/scripts/html.mjs';
import { modelId } from '../skills/reduce-ai-costs/scripts/scan.mjs';
import { startCalculator } from './app.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

// Keep the modules in separate scopes. Drop Node-only discovery from
// imports.mjs and fail the build if either module gains other dependencies.
async function browserModule(name, bindings) {
  let source = await read('../skills/reduce-ai-costs/scripts/' + name + '.mjs');
  if (name === 'imports') source = source.split('export async function discoverUsage(')[0];
  if (name === 'estimate') source = source.split('export const estimateHelp')[0]
    .replace("import { compare } from './compare.mjs';", '');
  source = source.trimStart().replace(/^import \{ modelId \} from '\.\/scan\.mjs';\s*/, '').replace(/^export function /gm, 'function ');
  if (/^\s*(?:import |export )|\bimport\s*\(|\bnode:|\bprocess\./m.test(source))
    throw new Error('Review new dependencies before bundling ' + name + '.mjs.');
  return `const { ${bindings} } = (() => {\n${source.trim()}\nreturn { ${bindings} };\n})();`;
}

export async function buildBrowserHTML() {
  const { version } = JSON.parse(await read('../package.json'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a release version.');
  const body = (await read('form.html')).replaceAll('{{version}}', version);
  const example = async name => JSON.parse(await read('../examples/shop/' + name + '.json'));
  const demo = JSON.stringify({ catalog: await example('catalog') })
    .replaceAll('<', '\\u003c');
  const script = `"use strict";
${modelId.toString()}
${await browserModule('compare', 'compare, validateUsage, benchmarkOffer')}
${await browserModule('imports', 'normalizeUsage')}
${await browserModule('insights', 'insights')}
${await browserModule('estimate', 'estimateRange, describeRange')}
const view = (${reportView.toString()})();
(${startCalculator.toString()})({ normalizeUsage, validateUsage, compare, insights, benchmarkOffer, estimateRange, describeRange, view, demo: ${demo} });`;
  new Script(script, { filename: 'calculator.js' });
  return documentShell({ title: 'AI cost calculator', body,
    script, web: true, css: await read('style.css') });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await writeFile(new URL('../docs/index.html', import.meta.url), await buildBrowserHTML());
