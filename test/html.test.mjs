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
  assert.match(html, /\$360 saved per year/);
  assert.match(html, /data-plan="cheaper" aria-pressed="true">Cheaper only<strong>\$110/);
  assert.match(html, /Switch all<strong>\$125/);
  assert.match(html, /Keep all<strong>\$140/);
  assert.match(html, /\$15 more/);
  assert.equal(html.match(/role="switch"/g).length, 2);
  assert.match(markup({ rows: [higher] }), /No change in estimated cost/);
  assert.match(markup({ rows: [higher] }), /data-plan="none" aria-pressed="true"/);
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
function calculator(script, catalog, headers, hash = '') {
  const nodes = Object.create(null);
  const get = key => nodes[key] ??= { hidden: false, focus() {}, removeAttribute(name) { delete this[name]; }, querySelector() { return null; } };
  const modes = ['spend', 'manual', 'file', 'paste'].map(mode => ({ dataset: { mode }, setAttribute() {} }));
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
  const calls = [], downloads = [];
  runInNewContext(script, {
    document: { getElementById: get, querySelector: get, createElement: () => ({
      click() { downloads.push({ name: this.download, contents: this.href }); },
    }) }, window: { scrollTo() {}, location: { hash } },
    Blob, URL: { createObjectURL: blob => blob, revokeObjectURL() {} },
    setTimeout, clearTimeout, AbortController,
    fetch: async (...args) => {
      calls.push(args);
      return { ok: true, headers, json: async () => catalog };
    },
  });
  async function submit(mode, text) {
    modes.find(m => m.dataset.mode === mode).onclick();
    if (mode === 'spend') {
      get('spend-model').value = text.model;
      get('spend-amount').value = text.spend;
    }
    if (mode === 'paste') get('pasted').value = text;
    if (mode === 'file') get('usage').files = file(text);
    if (mode === 'manual') entries[0].querySelectorAll = () => Object.entries(text).map(([name, value]) =>
      ({ name, value: String(value), valueAsNumber: Number(value) }));
    await get('calculator').onsubmit({ preventDefault() {} });
    if (!get('error').hidden) throw new Error(get('error').textContent);
    return get('results').innerHTML;
  }
  return { calls, downloads, get, submit };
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
  assert.match(get('results').innerHTML, /\$9,000 → \$8,100/);
  assert.match(get('results').innerHTML, /\$9,660/);
  assert.match(get('results').innerHTML, /support\.py:6/);
  assert.match(get('results').innerHTML, /checkout\.py:8/);
  assert.equal(get('handoff').hidden, true);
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
  const buttons = ['all', 'cheaper', 'none'].map(plan => {
    const price = {};
    return { dataset: { plan }, setAttribute() {}, querySelector: () => price };
  });
  const nodes = { '.stat': {}, '[data-summary]': {}, output: {}, '#volume': { value: '100' }, '[data-reset]': {} };
  const planner = { dataset: { sample: '0', preset: 'cheaper' }, querySelector: key => nodes[key],
    querySelectorAll: key => key === '[data-current]' ? routes : buttons };
  reportView().activate({ querySelector: () => planner });
  const headline = () => nodes['.stat'].innerHTML;
  assert.match(headline(), /\$360 saved per year/);
  assert.equal(routes[1].querySelector('input').checked, false);
  buttons[0].onclick();
  assert.match(headline(), /\$180 saved per year/);
  buttons[1].onclick();
  assert.match(headline(), /\$360 saved per year/);
  nodes['#volume'].value = '150';
  nodes['#volume'].oninput();
  assert.match(headline(), /\$540 saved per year/);
  assert.equal(buttons[1].querySelector('strong').innerHTML, '$165');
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

test('a local plan selects eligible changes and keeps conditional prices visible', () => {
  const report = {
    rows: [
      { ...lower, patchable: true, calls: [{ path: 'private.py', line: 6 }] },
      { ...lower, patchable: false, attribution: 'ambiguous', calls: [{ path: 'other.py', line: 8 }] },
      higher,
    ],
    source: 'private-source.json',
    plan: { skipped: [{ path: 'other.py', reason: 'Unverified <script>route</script>' }] },
    insights: [{ action: 'Try this', diff: '- private_old()\n+ <script>private_new()</script>' }],
    benchmark: { model: 'private-exact-id' },
  };
  const html = markup(report);
  assert.match(html, /data-plan="eligible" aria-pressed="true">Eligible changes<strong>\$210/);
  assert.match(html, /Cheaper only<strong>\$180/);
  assert.match(html, /private\.py:6/);
  assert.match(html, /Attribution uncertain/);
  assert.match(html, /Eligible for preview/);
  assert.match(html, /No eligible patch/);
  assert.match(html, /Preview a change/);
  assert.match(html, /Check trial availability/);
  assert.match(html, /Unverified &lt;script&gt;/);
  assert.match(html, /Example only/);
  assert.match(html, /private_old\(\)\n\+ &lt;script&gt;/);
  assert.equal(html.match(/role="switch" checked/g).length, 1);
  const anon = renderHTML(report, { anonymous: true });
  assert.match(anon, /Eligible changes<strong>\$210/);
  assert.doesNotMatch(anon, /private|other\.py|Unverified|Try this/);
  assert.doesNotMatch(anon.split('<script>')[0], /Preview a change|Check trial availability/);
  assert.equal(verifiedScript(anon), verifiedScript(renderHTML({ rows: [] })));
  const blocked = markup({ ...report, rows: report.rows.slice(1) });
  assert.match(blocked, /No cheaper route is eligible/);
  assert.match(blocked, /data-plan="none" aria-pressed="true"/);
  assert.doesNotMatch(blocked, /role="switch" checked|Preview a change/);
});

test('the summary includes only selected costs, period, coverage and basis', () => {
  const text = reportView().summary([{ ...lower, model: 'sensitive-id', extra: 'diagnostic' },
    { ...higher, selected: false }], 1.5, { days: '7', basis: 'reported', excluded: 2, extra: 'sensitive' });
  assert.match(text, /7 days projected to 30/);
  assert.match(text, /Reported costs · 150% volume/);
  assert.match(text, /Estimated savings \$45/);
  assert.match(text, /1 of 2 priced routes/);
  assert.match(text, /2 usage groups excluded/);
  assert.doesNotMatch(text, /sensitive|diagnostic|example/);
});

test('the direct example opens offline and the spend estimate never exports synthetic traffic', async () => {
  const { calls, get, submit } = calculator(verifiedScript(await buildBrowserHTML()),
    { models: [{ ...rates, output_per_million: 9 }] }, undefined, '#example');
  assert.match(get('results').innerHTML, /Illustrative example/);
  assert.equal(get('example-actions').hidden, false);
  assert.equal(get('app-actions').hidden, true);
  const estimate = await submit('spend', { model: rates.id, spend: '1000' });
  assert.match(estimate, /From \$500 more to \$500 less/);
  assert.match(estimate, /\$500 to \$1,500/);
  assert.match(estimate, /List price scenario only/);
  assert.doesNotMatch(estimate, /data-current|input: 1|priced routes/);
  assert.equal(get('download-usage').onclick, null);
  assert.equal(get('code-scan').hidden, false);
  assert.equal(get('days').disabled, true);
  assert.equal(get('example-actions').hidden, true);
  assert.equal(get('app-actions').hidden, false);
  get('source').value = 'live';
  await assert.rejects(submit('spend', { model: rates.id, spend: '-50' }));
  await assert.rejects(submit('spend', { model: 'bogus id', spend: '50' }));
  assert.equal(calls.length, 0);
});

test('the private handoff exports validated usage only, separately from the cost summary', async () => {
  const { calls, get, submit, downloads } = calculator(verifiedScript(await buildBrowserHTML()), catalog);
  get('days').valueAsNumber = 7;
  await submit('file', 'Model,Input Tokens,Output Tokens,Cost (USD),Prompt\ngpt-5.4-mini,2000000,1000000,10,private');
  assert.equal(get('days').disabled, false);
  assert.equal(get('handoff').hidden, false);
  assert.equal(get('preview').hidden, false);
  assert.equal(downloads.length, 0);
  get('download-usage').onclick();
  assert.equal(downloads[0].name, 'ai-usage.json');
  const saved = await downloads[0].contents.text();
  assert.doesNotMatch(saved, /private|Prompt/);
  const usage = JSON.parse(saved);
  assert.equal(usage.days, 7);
  assert.equal((usage.models ?? usage.requests)[0].current_usd, 10);
  assert.equal(calls.length, 0);
  get('demo').onclick();
  assert.equal(get('download-usage').onclick, null);
});

test('the calculator requests confirmation before exporting an ambiguous bill for a preview', async () => {
  const { get, submit } = calculator(verifiedScript(await buildBrowserHTML()), catalog);
  const bill = 'provider,model,path,prompt_tokens,completion_tokens,request_count,cost_usd\n' +
    'openai,gpt-5.4-mini,checkout.py,2000000,1000000,2,3';
  const uncertain = await submit('paste', bill);
  assert.match(uncertain, /Edit usage and select the provider under Export format/);
  assert.equal(get('download-usage').onclick, null);
  get('format').value = 'openai';
  const confirmed = await submit('paste', bill);
  assert.match(confirmed, /Reported costs/);
  assert.match(confirmed, /checkout\.py/);
  assert.match(confirmed, /Path from export · Price only/);
  assert.match(confirmed, /\$2 more/);
  assert.equal(get('preview').hidden, true);
  assert.equal(typeof get('download-usage').onclick, 'function');
});

test('exported locations are distinct from source matches and absent from anonymous reports', () => {
  const report = {
    rows: [
      { ...lower, model: 'private-model', priceOnly: true, usagePath: 'private/path.ts', usageLine: 25 },
      { ...higher, priceOnly: true, usagePath: 'unsafe><SCRIPT>evil()</SCRIPT>.py' },
      { model: 'skipped', usagePath: 'private/location.py', usageLine: 12, issues: ['outside pricing tier'] },
    ],
  };
  const html = markup(report);
  assert.match(html, /<b>private\/path\.ts:25<\/b>/);
  assert.match(html, /Path from export · Price only/);
  assert.match(html, /unsafe&gt;&lt;SCRIPT&gt;evil/);
  assert.match(html, /private\/location\.py:12/);
  assert.doesNotMatch(html, /<script\b|Eligible for preview/i);
  const anon = renderHTML(report, { anonymous: true });
  assert.doesNotMatch(anon, /private-model|private\/|evil|unsafe&gt;|outside pricing tier/);
});
