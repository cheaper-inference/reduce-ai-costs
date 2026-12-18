import test from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext, Script } from 'node:vm';
import { reportView, renderHTML } from '../skills/reduce-ai-costs/scripts/html.mjs';
import { buildBrowserHTML } from '../web/build.mjs';

const lower = { model: 'example', current: 100, estimated: 70, savings: 30, basis: 'reported', endpoint: 'chat' };
const higher = { ...lower, endpoint: 'responses', current: 40, estimated: 55, savings: -15 };
const markup = report => renderHTML(report).split('<main>')[1].split('</main>')[0];

function verifiedScript(html) {
  // The renderer emits one fixed inline script. Fail on additional script
  // elements, attributes, or alternate casing before testing its CSP hash.
  const markup = html.toLowerCase();
  assert.equal(markup.split('<script').length, 2);
  assert.equal(markup.split('</script').length, 2);
  const start = html.indexOf('<script>');
  const end = html.indexOf('</script>');
  assert.ok(start >= 0 && end > start);
  const script = html.slice(start + '<script>'.length, end);
  const hash = createHash('sha256').update(script).digest('base64');
  assert.ok(html.includes(`script-src 'sha256-${hash}'`));
  new Script(script);
  return script;
}

test('monthly report combines gains and losses while allowing separate endpoint selections', () => {
  const rows = [lower, higher];
  const { scenario } = reportView();
  assert.deepEqual(scenario(rows), { current: 140, proposed: 125, savings: 15, selected: 2 });
  assert.deepEqual(scenario([lower, { ...higher, selected: false }], 1.5),
    { current: 210, proposed: 165, savings: 45, selected: 1 });
  assert.deepEqual(scenario(rows.map(r => ({ ...r, selected: false }))),
    { current: 140, proposed: 140, savings: 0, selected: 0 });
  const html = markup({ rows });
  assert.match(html, /\$180 saved per year/);
  assert.match(html, /\$15 more/);
  assert.equal(html.match(/role="switch"/g).length, 2);
  assert.match(markup({ rows: [higher] }), /Monthly additional cost/);
  assert.match(markup({ rows: [higher] }), /\$180 more per year/);
  assert.doesNotMatch(markup({ rows: [{ ...higher, current: 0, savings: -55 }] }), /Infinity|NaN/);
});

test('sample costs, price-only warnings, exclusions, coverage and code findings are visible', () => {
  const html = markup({
    sampleOnly: true, rows: [{ ...lower, priceOnly: true }, { model: 'other', current: 50, issues: ['outside tier'] }],
    coverage: { totalRows: 2, excludedRows: 1, knownUsd: 150, comparedUsd: 100, requests: 5, comparedRequests: 3 },
    insights: [{ path: 'api.js', line: 42, title: 'Repeated context', detail: 'Long input', action: 'Check your cache' }],
  });
  assert.match(html, /Sample savings/);
  assert.match(html, /Price comparison only/);
  assert.match(html, /3 of 5 requests/);
  assert.match(html, /\$100 of \$150/);
  assert.match(html, /outside tier/);
  assert.match(html, /api\.js:42/);
  assert.match(html, /Check your cache/);
  assert.doesNotMatch(html, /per year|Monthly|Usage volume/);
  assert.match(markup({ calls: [{ model: 'model_a', line: 11, path: 'scan.js' }] }), /scan\.js:11/);
  assert.match(markup({ rows: [{ model: 'model_b', quote: { input: 0.125 }, list: { input: 0.25 } }] }), /\$0.25 → \$0.125/);
});

test('untrusted names, diagnostics and source paths stay outside the offline script', () => {
  const hostile = '\u202e</script><img src=x onerror="alert(1)">\'&';
  const html = renderHTML({ rows: [{ ...lower, model: hostile, provider: hostile, endpoint: hostile,
    calls: [{ path: hostile, line: hostile, sdk: hostile, features: [hostile] }] },
    { model: hostile, issues: [hostile] }], source: hostile, warnings: [hostile],
    insights: [{ category: hostile, detail: hostile, title: hostile, action: hostile, path: hostile }] });
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /&lt;\/script&gt;&lt;img src=x onerror=&quot;alert/);
  assert.doesNotMatch(html, /<img|\u202e/);
  assert.equal(verifiedScript(html), verifiedScript(renderHTML({ rows: [] })));
});

// A minimal DOM for the generated program. We exercise its event handlers and
// actual embedded import/pricing modules without a browser or network dependency.
function calculator(script, catalog, headers) {
  const nodes = Object.create(null);
  const get = key => nodes[key] ??= { hidden: false, focus() {}, removeAttribute(name) { delete this[name]; }, querySelector() { return null; } };
  const modes = ['manual', 'file', 'paste'].map(mode => ({ dataset: { mode }, setAttribute() {} }));
  const entries = [];
  get('calculator').querySelectorAll = () => modes;
  get('usage-row').content = { firstElementChild: { cloneNode: () => ({ querySelector: () => ({}) }) } };
  get('entries').append = row => entries.push(row);
  get('entries').children = entries;
  get('format').value = 'auto';
  get('days').valueAsNumber = NaN;
  get('source').value = 'local';
  const file = text => [{ size: text.length, text: async () => text }];
  get('snapshot').files = file(JSON.stringify(catalog));
  const calls = [];
  runInNewContext(script, {
    document: { getElementById: get, querySelector: get }, window: { scrollTo() {} },
    setTimeout, clearTimeout, AbortController,
    fetch: async (...args) => {
      calls.push(args);
      return { ok: true, headers, json: async () => catalog };
    },
  });
  async function submit(mode, text) {
    modes.find(m => m.dataset.mode === mode).onclick();
    if (mode === 'paste') get('pasted').value = text;
    if (mode === 'file') get('usage').files = file(text);
    if (mode === 'manual') entries[0].querySelectorAll = () => Object.entries(text).map(([name, value]) =>
      ({ name, value: String(value), valueAsNumber: Number(value) }));
    await get('calculator').onsubmit({ preventDefault() {} });
    if (!get('error').hidden) throw new Error(get('error').textContent);
    return get('results').innerHTML;
  }
  return { calls, get, submit };
}

const rates = {
  id: 'gpt-5.4-mini', model_type: 'text', supported_endpoints: ['/v1/chat/completions'],
  input_per_million: 1, output_per_million: 3, cache_read_per_million: 0.25, cache_write_per_million: 2,
  reference_input_per_million: 2, reference_output_per_million: 6,
  reference_cache_read_per_million: 0.5, reference_cache_write_per_million: 4,
};
const catalog = { models: [rates, { ...rates, id: 'claude-test', supported_endpoints: ['/v1/messages'] }] };

test('calculator links to the current CLI release, agent skill and Python package', async () => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const html = await buildBrowserHTML();
  assert.ok(html.includes(`https://codeload.github.com/cheaper-inference/reduce-ai-costs/tar.gz/v${version} --no-discover`));
  assert.ok(html.includes('https://github.com/cheaper-inference/reduce-ai-costs#install-the-skill'));
  assert.ok(html.includes('https://pypi.org/project/reduce-ai-costs/'));
});

test('standalone calculator runs demo, manual, OpenAI CSV and Anthropic JSONL against local rates', async () => {
  const html = await buildBrowserHTML();
  const script = verifiedScript(html);
  assert.doesNotMatch(script, /node:fs|node:path|discoverUsage|localStorage/);
  const { get, calls, submit } = calculator(script, catalog);
  get('demo').onclick();
  assert.match(get('results').innerHTML, /Illustrative example/);
  assert.match(get('results').innerHTML, /\$3,240/);
  const manual = await submit('manual', { model: rates.id, input: 1000000, output: 1000000, current_usd: 10 });
  assert.match(manual, /\$72 saved per year/);
  const openai = await submit('file', 'Model,Input Tokens,Input Cached Tokens,Output Tokens,Cost (USD)\ngpt-5.4-mini,2000000,1000000,1000000,10');
  assert.match(openai, /\$5.75 less/);
  assert.match(openai, /Price comparison only/);
  const entry = { type: 'message', model: 'claude-test', content: ['private input'],
    usage: { input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 100, cache_creation_input_tokens: 200 } };
  const anthropic = await submit('paste', [entry, entry].map(e => JSON.stringify(e)).join('\n'));
  assert.match(anthropic, /2 of 2 requests/);
  assert.match(anthropic, /\$0.00165 less/);
  assert.doesNotMatch(anthropic, /private input|per year/);
  assert.equal(get('credit').hidden, true);
  await submit('manual', { model: rates.id, input: 1000000, output: 0, current_usd: 0.25 });
  assert.equal(get('credit').hidden, true);
  assert.equal(get('test-guide').hidden, true);
  assert.equal(calls.length, 0);
});

test('live pricing requests only the public catalog, after successful local validation', async () => {
  const { get, calls, submit } = calculator(verifiedScript(await buildBrowserHTML()), catalog);
  get('source').value = 'live';
  get('source').onchange();
  await assert.rejects(submit('paste', '{"secret":"private"}'));
  assert.equal(calls.length, 0);
  await submit('paste', 'model,input,output,current_usd\ngpt-5.4-mini,12000000,2500000,20.85');
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url, 'https://api.cheaperinference.com/public/models');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.body, undefined);
  assert.deepEqual(Object.entries(options.headers), [['accept', 'application/json']]);
});

test('the offline report updates the estimate on presets, individual toggles and volume changes', () => {
  const routes = [lower, higher].map(r => {
    const cells = {}, input = { checked: true };
    return { dataset: { current: String(r.current), estimated: String(r.estimated) },
      querySelector: selector => selector === 'input' ? input : cells };
  });
  const buttons = ['all', 'cheaper', 'none'].map(plan => ({ dataset: { plan }, setAttribute() {} }));
  const nodes = { '.hero': {}, output: {}, '#volume': { value: '100' }, '[data-reset]': {} };
  const planner = { dataset: { sample: '0' }, querySelector: key => nodes[key],
    querySelectorAll: key => key === '[data-current]' ? routes : buttons };
  reportView().activate({ querySelector: () => planner });
  const headline = () => nodes['.hero'].innerHTML;
  assert.match(headline(), /\$180 saved per year/);
  buttons[1].onclick();
  assert.match(headline(), /\$360 saved per year/);
  nodes['#volume'].value = '150';
  nodes['#volume'].oninput();
  assert.match(headline(), /\$540 saved per year/);
  nodes['[data-reset]'].onclick();
  assert.match(headline(), /\$360 saved per year/);
  buttons[2].onclick();
  assert.match(headline(), /No change/);
  const second = routes[1].querySelector('input');
  second.checked = true;
  second.onchange();
  assert.match(headline(), /\$180 more per year/);
  buttons[0].onclick();
  assert.match(headline(), /\$180 saved per year/);
});


test('browser offers a self-service test only for eligible live savings and clears it on a local report', async () => {
  const headers = new Headers({ 'X-CI-Agent-Benchmark': 'https://api.cheaperinference.com/public/agent-benchmark' });
  const { get, calls, submit } = calculator(verifiedScript(await buildBrowserHTML()), catalog, headers);
  get('source').value = 'live';
  get('source').onchange();
  const usage = { model: rates.id, input: 1000000, output: 1000000, current_usd: 10 };
  await submit('manual', usage);
  assert.equal(get('credit').hidden, false);
  assert.equal(get('credit').href, 'https://www.cheaperinference.com/agent/benchmark?model=gpt-5.4-mini');
  assert.match(get('credit').textContent, /\$1/);
  get('source').value = 'local';
  get('source').onchange();
  await submit('manual', usage);
  assert.equal(get('credit').hidden, true);
  assert.equal(get('credit').href, undefined);
  assert.equal(calls.length, 1);
});

test('saved reports use a fixed browser destination and omit trial links from shareable reports', () => {
  const report = { rows: [{ ...lower, issues: [] }],
    benchmark: { model: 'lab/test', browser_url: 'https://attacker.invalid' } };
  assert.match(markup(report), /https:\/\/www\.cheaperinference\.com\/agent\/benchmark\?model=lab%2Ftest/);
  assert.doesNotMatch(markup(report), /attacker/);
  assert.doesNotMatch(renderHTML(report, { anonymous: true }), /lab%2Ftest|lab\/test|attacker/);
});
