// Dependencies are supplied by build.mjs. No filesystem imports or remote
// scripts are needed to run the generated file directly from disk.
export function startCalculator({ normalizeUsage, validateUsage, compare, insights, benchmarkOffer, estimateRange, describeRange, view, demo }) {
  const get = id => document.getElementById(id);
  const form = get('calculator');
  const nav = document.querySelector('nav');
  const panels = ['spend', 'manual', 'file', 'paste', 'import-settings'];
  const modes = form.querySelectorAll('[data-mode]');
  const catalogURL = 'https://api.cheaperinference.com/public/models';
  let mode = 'spend';

  function addRow(focus) {
    const row = get('usage-row').content.firstElementChild.cloneNode(true);
    get('entries').append(row);
    row.querySelector('button').onclick = () => {
      row.remove();
      get('add').focus();
    };
    if (focus) row.querySelector('input').focus();
  }

  function selectMode(name) {
    mode = name;
    get('error').hidden = true;
    for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    for (const panel of panels) {
      const active = panel === mode || (panel === 'import-settings' && (mode === 'paste' || mode === 'file'));
      get(panel).hidden = get(panel).disabled = !active;
    }
    get('days-field').hidden = get('days').disabled = mode === 'spend';
    get('period').textContent = mode === 'manual'
      ? 'Totals default to one month. Enter the number of days to project a shorter period to 30 days.'
      : 'Uses the period in your file. Without one, totals are monthly and request logs are sample only. Enter days for a 30-day projection.';
  }

  async function readLocal(file) {
    if (!file) throw new Error('Choose a file to continue.');
    if (file.size > 32 * 1024 * 1024) throw new Error('Choose a file under 32 MiB or use the CLI for a larger export.');
    return file.text();
  }

  async function readUsage() {
    const days = get('days').valueAsNumber;
    const period = Number.isNaN(days) ? {} : { days };
    if (mode !== 'manual') {
      const text = mode === 'file' ? await readLocal(get('usage').files[0]) : get('pasted').value;
      return normalizeUsage(text, { ...period, format: get('format').value });
    }
    const models = Array.from(get('entries').children, entry => {
      const row = {};
      for (const input of entry.querySelectorAll('input')) {
        if (input.value !== '') row[input.name] = input.name === 'model' ? input.value.trim() : input.valueAsNumber;
      }
      return row;
    });
    return { ...period, models };
  }

  async function readCatalog() {
    if (get('source').value === 'local') {
      const text = await readLocal(get('snapshot').files[0]);
      try { return { catalog: JSON.parse(text), source: 'Local snapshot' }; }
      catch { throw new Error('The local price catalog must be valid JSON.'); }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(catalogURL, {
        signal: controller.signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
        cache: 'no-store', headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error('Unable to retrieve prices.');
      return { catalog: await response.json(), headers: response.headers, source: catalogURL + ' at ' + new Date().toISOString() };
    } catch {
      throw new Error('Could not load live prices. Retry or choose Local catalog JSON and open a saved copy of ' + catalogURL + '.');
    } finally {
      clearTimeout(timer);
    }
  }

  const emptyInventory = { calls: [], sdks: [], files: 0, warnings: [] };

  function display(html, { usage, trial, cheaper, illustrative = false }) {
    const root = get('results');
    root.innerHTML = html;
    view.activate(root);
    nav.hidden = root.hidden = get('follow-up').hidden = false;
    get('example-actions').hidden = !illustrative;
    get('app-actions').hidden = illustrative;
    get('edit').textContent = illustrative ? 'Compare my costs' : 'Edit usage';
    get('handoff').hidden = !usage;
    get('code-scan').hidden = !!usage;
    get('local-catalog').hidden = get('source').value !== 'local';
    get('download-usage').onclick = usage ? () =>
      view.download('ai-usage.json', JSON.stringify(usage) + '\n', 'application/json') : null;
    get('preview').open = false;
    get('preview').hidden = get('test-guide').hidden = !cheaper;
    const credit = get('credit');
    credit.hidden = get('approval').hidden = !trial;
    if (trial) {
      credit.href = trial.browser_url;
      credit.textContent = 'Test ' + trial.model + ' with $1 in free credit if eligible ↗';
    } else {
      credit.removeAttribute('href');
      credit.textContent = '';
    }
    get('editor').hidden = true;
    root.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function showReport(usage, { catalog, headers, source }, inventory = emptyInventory) {
    const illustrative = inventory !== emptyInventory;
    const report = compare(inventory, catalog, usage);
    report.insights = insights(inventory, usage, report.rows);
    const ambiguousBill = report.rows.some(row => row.issues.some(issue => issue.startsWith('Ambiguous cost_usd')));
    if (ambiguousBill) report.warnings.push(
      'Some charges need confirmation. Choose Edit usage and select the provider under Export format, or use current_usd for billed token charges.');
    display(view.markup({ ...report, source, demo: illustrative }), {
      usage: illustrative || ambiguousBill ? undefined : usage, illustrative,
      cheaper: report.rows.some(r => r.savings > 0),
      trial: benchmarkOffer(headers, catalog, report.rows),
    });
  }

  async function showEstimate() {
    const spend = get('spend-amount').value;
    if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(spend) || !(Number(spend) > 0))
      throw new Error('Enter a positive monthly list price in USD.');
    // Probe rate availability with one input token, just as the CLI does.
    // Never show that probe as actual usage or include it in a download.
    const probe = validateUsage({ models: [{ model: get('spend-model').value.trim(), input: 1, output: 0 }] });
    const { catalog, headers, source } = await readCatalog();
    const [row] = compare(emptyInventory, catalog, probe).rows;
    const quote = estimateRange(row, Number(spend));
    if (!quote) throw new Error('Could not verify input and output prices. Check the model ID or enter your token totals.');
    display(view.estimateMarkup(row, quote, describeRange(quote), source), {
      cheaper: quote.minSavings > 0,
      trial: quote.minSavings > 0 ? benchmarkOffer(headers, catalog, [{ ...row, hasUsage: false }]) : undefined,
    });
  }

  function showExample() {
    const model = 'gpt-5.4-mini';
    const calls = [['support.py', 6], ['checkout.py', 8]].map(([path, line]) =>
      ({ path, line, provider: 'openai', sdk: 'openai', endpoint: 'chat', features: ['streaming', 'tools'], model }));
    const models = [
      { model, path: 'support.py', input: 1600000000, output: 400000000, current_usd: 3000 },
      { model, path: 'checkout.py', input: 4800000000, output: 1600000000, current_usd: 6000 },
    ];
    showReport({ models }, { catalog: demo.catalog, source: 'Illustrative example' },
      { calls, files: 2, sdks: ['openai'], warnings: [] });
  }

  addRow(false);
  for (const button of modes) button.onclick = () => selectMode(button.dataset.mode);
  get('add').onclick = () => addRow(true);
  get('source').onchange = () => {
    const live = get('source').value === 'live';
    get('snapshot-label').hidden = get('snapshot').disabled = live;
    get('live-info').hidden = !live;
  };
  get('source').onchange();
  selectMode(mode);
  get('demo').onclick = showExample;
  get('edit').onclick = () => {
    if (window.location?.hash === '#example') window.location.hash = '';
    get('download-usage').onclick = null;
    get('editor').hidden = false;
    nav.hidden = get('results').hidden = get('follow-up').hidden = true;
    get('results').replaceChildren();
    window.scrollTo(0, 0);
    form.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
  };
  get('my-costs').onclick = get('edit').onclick;
  if (window.location?.hash === '#example') showExample();
  get('print').onclick = () => window.print();

  form.onsubmit = async event => {
    event.preventDefault();
    if (get('submit').disabled) return;
    get('error').hidden = true;
    get('demo').disabled = get('submit').disabled = true;
    const button = get('submit');
    const caption = button.innerHTML;
    button.textContent = 'Comparing…';
    form.inert = true;
    try {
      if (mode === 'spend') return await showEstimate();
      const usage = validateUsage(await readUsage());
      const pricing = await readCatalog();
      showReport(usage, pricing);
    } catch (error) {
      get('error').textContent = error.message;
      get('error').hidden = false;
    } finally {
      form.inert = false;
      button.innerHTML = caption;
      get('demo').disabled = button.disabled = false;
    }
  };
}
