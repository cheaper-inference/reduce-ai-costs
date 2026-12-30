import { createHash } from 'node:crypto';

// Self-contained so the local report and the optional web calculator run the
// exact same renderer. Only numeric scenario inputs are read back from the DOM.
export function reportView() {
  const escape = value => String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const amount = value => {
    if (!Number.isFinite(value)) return 'Unknown';
    if (value !== 0 && Math.abs(value) < 0.000001) return '&lt;$0.000001';
    return value.toLocaleString('en-US', { style: 'currency', currency: 'USD',
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: Math.abs(value) < 0.01 ? 6 : 2 });
  };
  const number = n => Number.isFinite(n) ? n.toLocaleString('en-US') : 'Unknown';
  const percent = n => n.toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
  const model = r => escape(r.model || 'Dynamic model');
  const priced = r => [r.savings, r.current, r.estimated].every(Number.isFinite);
  const meta = r => [r.provider, r.endpoint].filter(Boolean).map(escape).join(' · ');

  function scenario(rows, scale = 1) {
    let current = 0, proposed = 0, selected = 0;
    for (const row of rows) {
      current += row.current;
      proposed += row.selected === false ? row.current : row.estimated;
      if (row.selected !== false) selected++;
    }
    const difference = current - proposed;
    return { current: current * scale, proposed: proposed * scale, selected,
      savings: (Math.abs(difference) <= Number.EPSILON * current ? 0 : difference) * scale };
  }

  const cheaper = r => r.current - r.estimated > Math.max(1e-12, r.current * 1e-12);
  function chosen(row, plan) {
    return plan === 'all' || (plan === 'cheaper' && cheaper(row)) ||
      (plan === 'eligible' && row.patchable === true && cheaper(row));
  }

  function headline(rows, scale, sampleOnly) {
    const { current, proposed, selected, savings } = scenario(rows, scale);
    const more = savings < 0;
    const figure = amount(Math.abs(savings));
    const ratio = current > 0 && savings ? percent(Math.abs(savings) / current * 100) : null;
    const title = sampleOnly ? 'Sample' : 'Estimated monthly';
    return `<h1>${title} ${more ? 'increase' : savings ? 'savings' : 'change'}</h1>
      <div class="figure${figure.length > 8 ? ' compact' : ''}${more ? ' costly' : !savings ? ' equal' : ''}">${figure}</div>
      <div>${amount(current)} → ${amount(proposed)}${ratio ? ' · ' + ratio + (more ? ' more' : ' less') : ''}</div>
      <p class="fine">${selected} of ${rows.length} priced routes selected · ${!savings ? 'No change in estimated cost' :
        sampleOnly ? 'For this sample only' : amount(Math.abs(savings) * 12) + (more ? ' more' : ' saved') + ' per year'}</p>`;
  }

  function planCost(rows, plan, scale = 1) {
    return amount(scale * rows.reduce((sum, row) => sum + (chosen(row, plan) ? row.estimated : row.current), 0));
  }

  function plans(rows, preset) {
    const choices = [['cheaper', 'Cheaper only'], ['all', 'Switch all'], ['none', 'Keep all']];
    if (preset === 'eligible') choices.unshift(['eligible', 'Eligible changes']);
    return choices.map(([plan, label]) =>
      `<button data-plan="${plan}" aria-pressed="${plan === preset}">${label}<strong>${planCost(rows, plan)}</strong></button>`
    ).join('');
  }

  function estimateMarkup(row, quote, description, source) {
    const low = amount(quote.minCost), high = amount(quote.maxCost);
    return `<div class="report">
      <section class="hero">
        <div><h1>Estimated monthly change</h1>
          <div class="figure compact${quote.minSavings < 0 ? ' costly' : ''}">${escape(description)}</div>
          <code>${model(row)}</code>
        </div>
        <div class="range">
          <p>Monthly list spend <b>${amount(quote.spend)}</b></p>
          <p>Cheaper Inference <b>${low === high ? low : low + ' to ' + high}</b></p>
        </div>
      </section>
      <p class="notice"><b>List price scenario only.</b> The range covers different mixes of uncached input and output at standard rates. Use token counts to account for discounts and caching. Check app compatibility separately.</p>
      ${rates(row)}<footer>Prices from ${escape(source)} · USD base rates</footer></div>`;
  }

  function coverage(report, rows) {
    const c = report.coverage ?? {};
    const parts = [];
    if (Number.isFinite(c.totalRows)) parts.push(`${number(c.totalRows - (c.excludedRows || 0))} of ${number(c.totalRows)} usage rows priced`);
    else parts.push(`${rows.length} of ${report.rows.length} rows priced`);
    if (Number.isFinite(c.requests) && c.requests > 0 && Number.isFinite(c.comparedRequests))
      parts.push(`${number(c.comparedRequests)} of ${number(c.requests)} requests`);
    if (c.knownUsd > 0 && Number.isFinite(c.comparedUsd))
      parts.push(`${amount(c.comparedUsd)} of ${amount(c.knownUsd)} in known costs`);
    if (Number.isFinite(c.unknownRows) && c.unknownRows > 0) parts.push(`${number(c.unknownRows)} with unknown costs`);
    const sources = new Set(rows.map(r => r.basis));
    const base = sources.size > 1 ? 'Reported costs and reference list prices' :
      sources.has('reported') ? 'Reported costs' : 'Reference list prices';
    const period = report.sampleOnly ? 'Exact sample, no projection' :
      report.days ? `${escape(report.days)} days projected to 30` : 'Monthly totals';
    return `<div class="coverage"><strong>Coverage</strong> ${parts.join(' · ')}
      <div class="fine">${base} · ${period} · Compared traffic only, before volume changes</div></div>`;
  }

  function locations(calls = []) {
    return calls.map(c => `<p class="fine"><code>${escape(c.path)}:${escape(c.line)}</code>
      ${[c.sdk, c.endpoint, ...(c.features ?? [])].filter(Boolean).map(escape).join(' · ')}</p>`).join('');
  }

  function rates(row) {
    const quote = row.quote;
    if (!quote) return '';
    const unit = value => Number.isFinite(value) ? '$' + value.toLocaleString('en-US', { maximumSignificantDigits: 9 }) : 'Unknown';
    return `<div class="rates"><div class="fine">USD per million tokens · List → Cheaper Inference</div>` +
      Object.entries({ input: 'Input', output: 'Output', cache_read: 'Cache read', cache_write: 'Cache write' })
        .filter(([key]) => Number.isFinite(quote[key]) || Number.isFinite(row.list?.[key]))
        .map(([key, name]) => `<div>${name} ${unit(row.list?.[key])} → ${unit(quote[key])}</div>`).join('') +
      (row.threshold != null ? `<p>Check pricing above ${escape(row.threshold)} input tokens per request.</p>` : '') +
      '</div>';
  }

  function rowCosts(row, scale) {
    const difference = (row.current - row.estimated) * scale;
    return `<span data-label="Current">${amount(row.current * scale)}</span>
      <span data-label="Offer">${amount(row.estimated * scale)}</span>
      <span data-label="If moved" class="${difference > 0 ? 'positive' : difference < 0 ? 'negative' : ''}">${!difference ? 'Same' :
        amount(Math.abs(difference)) + (difference > 0 ? ' less' : ' more')}</span>`;
  }

  function reportedLocation(row) {
    return row.usagePath ? escape(row.usagePath) + (row.usageLine == null ? '' : ':' + escape(row.usageLine)) : '';
  }

  function route(row, i, preset, audited) {
    const calls = row.calls ?? [];
    const site = calls.length === 1 && row.attribution !== 'ambiguous' ? calls[0] : null;
    const supplied = !site && reportedLocation(row);
    const label = site ? escape(site.path) + ':' + escape(site.line) : (supplied || model(row));
    const detail = [site || supplied ? model(row) : '', meta(row), row.basis === 'reported' ? 'Reported' : 'List price',
      supplied ? 'Path from export' : '',
      row.priceOnly ? 'Price only' : '', row.attribution === 'ambiguous' ? 'Attribution uncertain' : '',
      calls.some(c => c.switchable) ? 'Switch already installed' :
        audited && cheaper(row) ? (row.patchable ? 'Eligible for preview' : 'No eligible patch') : ''].filter(Boolean).join(' · ');
    return `<div class="route" data-patchable="${Number(row.patchable === true)}" data-current="${row.current}" data-estimated="${row.estimated}">
      <details><summary><b>${label}</b><small>${detail}</small></summary>
        ${row.catalogId && row.model !== row.catalogId ? `<p>Listed as <code>${escape(row.catalogId)}</code></p>` : ''}
        ${rates(row)}${locations(calls)}
      </details>
      <div class="cells">${rowCosts(row, 1)}</div>
      <label class="switch"><input type="checkbox" role="switch"${chosen(row, preset) ? ' checked' : ''} aria-label="Switch ${label}${meta(row) ? ' ' + meta(row) : ''}, row ${i + 1}">
        <span aria-hidden="true"></span></label>
    </div>`;
  }

  function skipped(row) {
    const reasons = row.issues?.length ? row.issues.map(escape).join(' · ') :
      row.hasUsage ? 'Verify pricing and compatibility.' : 'Add token counts to estimate costs.';
    return `<article><div class="split"><b>${model(row)} ${meta(row)}</b>
      ${Number.isFinite(row.current) ? '<strong>' + amount(row.current) + ' current cost</strong>' : ''}</div>
      ${row.usagePath && !row.calls?.length ? `<p class="fine">Path from export · <code>${reportedLocation(row)}</code></p>` : ''}
      <p>${reasons}</p>${rates(row)}${locations(row.calls)}</article>`;
  }

  function markup(report) {
    const rows = (report.rows ?? []).filter(priced);
    const excluded = (report.rows ?? []).filter(r => !priced(r));
    const insights = report.insights ?? [];
    const findingsTitle = insights.every(r => r.path) ? 'Code findings' :
      insights.every(r => !r.path) ? 'Usage findings' : 'Code and usage findings';
    const sample = Boolean(report.sampleOnly);
    const warnings = (report.warnings ?? []).map(w => `<p class="notice">${escape(w)}</p>`).join('');
    const unverified = rows.some(r => r.priceOnly);
    const period = sample ? 'Sample' : 'Monthly';
    const audited = Boolean(report.plan);
    const restricted = audited && rows.some(r => cheaper(r) && !r.patchable);
    const eligible = audited && rows.some(r => chosen(r, 'eligible'));
    const preset = restricted ? (eligible ? 'eligible' : 'none') : rows.some(cheaper) ? 'cheaper' : 'none';
    const recommended = rows.map(row => ({ ...row, selected: chosen(row, preset) }));
    const uncertain = rows.some(r => r.attribution === 'ambiguous');
    const mixed = rows.some(cheaper) && rows.some(r => r.estimated > r.current);
    const controls = rows.length ? `<section class="planner" data-preset="${preset}" data-sample="${Number(sample)}" data-demo="${Number(!!report.demo)}"
        data-basis="${new Set(rows.map(r => r.basis)).size > 1 ? 'mixed' : rows[0].basis === 'reported' ? 'reported' : 'list'}"
        data-excluded="${excluded.filter(row => row.hasUsage).length}" data-days="${Number(report.days) || 0}">
      <div class="hero">
        <div class="stat" aria-live="polite" aria-atomic="true">${headline(recommended, 1, sample)}</div>
        <div class="plans" role="group" aria-label="${period} cost by scenario">${plans(rows, preset)}</div>
      </div>
      ${coverage(report, rows)}
      ${unverified || uncertain ? `<p class="notice"><b>${unverified ? 'Price comparison only.' : 'Attribution uncertain.'}</b> Some routes lack a verified code match. Paths from an export are user-supplied. Check routing, endpoints and features before switching.</p>` : ''}
      <div class="split plan-title"><h2>Compare routes</h2>
        <button type="button" data-summary class="hide-print">Download cost summary ↓</button>
      </div>
      <p class="fine">${period} costs in USD. Open a route for details. Switches only change this estimate.</p>
      ${restricted ? `<p class="reason">${eligible ? 'The default plan includes only routes eligible for a code preview.' :
        'No cheaper route is eligible for an automatic patch. Keep the current setup while you verify the routes.'} The cheaper-only scenario assumes each route can move separately.</p>` :
        mixed ? '<p class="reason">The cheaper-only estimate assumes you can route traffic separately. Keep routes with a lower current price where they are.</p>' :
        !rows.some(cheaper) ? '<p class="reason">Keep your current provider at these rates. None of the priced routes would cost less.</p>' : ''}
      <div class="routes">
        <div class="route labels"><span>Call site or model</span><span>Current</span><span>Offer</span><span>If moved</span><span>Switch</span></div>
        ${rows.map((r, i) => route(r, i, preset, audited)).join('')}
      </div>
      ${sample ? '' : `<div class="volume">
        <label for="volume">Usage volume <output for="volume">100%</output></label>
        <input class="hide-print" type="range" id="volume" min="25" max="200" step="5" value="100">
        <button class="link hide-print" data-reset>Reset</button>
        <span class="fine">Scales both costs at the same token mix and rates.</span>
      </div>`}
    </section>` : `<section class="empty"><h1>${report.rows?.length ? 'No comparable usage yet' : 'No cost estimate yet'}</h1>
      <p>${report.rows?.length ? 'Review the models below to complete your estimate.' :
        'Check your model IDs, pricing data and token counts.'}</p></section>`;
    return `<div class="report">
      ${report.demo ? '<p class="notice"><b>Illustrative example.</b> Fictional calls, usage and prices. No traffic is sent.</p>' : ''}
      ${controls}${warnings}
      ${report.local && !report.anonymous && report.plan?.skipped?.length ? `<details class="skipped"><summary>Why some files were skipped (${report.plan.skipped.length})</summary>
        ${report.plan.skipped.map(item => `<p><code>${escape(item.path)}</code> ${escape(item.reason)}</p>`).join('')}</details>` : ''}
      ${report.local && !report.anonymous && (rows.some(cheaper) || report.benchmark?.model) ? `<section class="next">
        <h2>Test before switching</h2>
        <p>Check which calls can move independently. Compare quality, latency, tools and streaming on a small sample.</p>
        <div class="next-actions">
          ${eligible || (!audited && rows.some(r => !r.priceOnly && cheaper(r))) ? '<details><summary>Preview a change</summary><p>Run <code>reduce-ai-costs save</code> in the project with the same usage, period and catalog options. This checks patch eligibility and shows the diff without editing files. Price comparisons alone cannot justify a switch.</p></details>' : ''}
          ${!eligible && !rows.some(r => !r.priceOnly && cheaper(r)) ? '<details><summary>Check your code</summary><p>Run <code>reduce-ai-costs --usage FILE</code> with your own billing export from the project folder. A price alone cannot establish compatibility or eligibility for a change.</p></details>' : ''}
          ${report.benchmark?.model && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(report.benchmark.model) ?
            `<a href="https://www.cheaperinference.com/agent/benchmark?model=${encodeURIComponent(report.benchmark.model)}" rel="noreferrer noopener" target="_blank">Check trial availability for ${escape(report.benchmark.model)} ↗</a>` : ''}
        </div>
        <p class="fine">Live tests need separate approval and may incur charges.${report.benchmark?.model ? ' The trial uses fixed sample prompts only.' : ''}</p>
      </section>` : ''}
      ${excluded.length ? `<section><h2>${rows.length ? 'Outside the estimate' : 'Models to review'} <small>${excluded.length}</small></h2>${excluded.map(skipped).join('')}</section>` : ''}
      ${report.calls?.length ? `<section><h2>Detected calls</h2>${report.calls.map(c => '<article><b>' + model(c) + '</b>' + locations([c]) + '</article>').join('')}</section>` : ''}
      ${insights.length ? `<section><h2>${findingsTitle} <small>${insights.length}</small></h2>
        <p class="fine">These experiments may overlap. Their potential savings are excluded from the routing estimate.</p>${insights.map(item =>
        `<article><div class="kicker">${escape(String(item.category ?? '').replaceAll('_', ' '))}</div><h3>${escape(item.title)}</h3>
        <p>${escape(item.detail)}</p><p><b>${escape(item.action)}</b></p>
        <code>${escape(item.path)}${item.path && item.line != null ? ':' + escape(item.line) : ''} ${escape(item.model)}</code>
        ${item.diff ? `<details class="experiment"><summary>Example only · review the change</summary><pre><code>${String(item.diff).split('\n').map(escape).join('\n')}</code></pre></details>` : ''}</article>`).join('')}</section>` : ''}
      <footer>${report.anonymous ? 'Summary of quoted rates · USD' : report.source ? 'Prices from ' + escape(report.source) + ' · USD base rates' : 'Pricing unavailable'}
        ${!report.demo && report.files > 0 ? ' · ' + escape(report.files) + (report.files === 1 ? ' source file scanned' : ' source files scanned') : ''}</footer></div>`;
  }

  // Only download on an explicit click. The summary deliberately uses
  // numeric totals and known labels, never arbitrary text from the report.
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function summary(rows, scale, data) {
    const plan = scenario(rows, scale);
    const basis = data.basis === 'reported' ? 'Reported costs' :
      data.basis === 'list' ? 'Reference list prices' : 'Reported costs and reference list prices';
    const days = Number(data.days);
    const usd = value => amount(value).replace('&lt;', '<');
    return [
      'Reduce AI Costs · ' + (data.demo === '1' ? 'Illustrative example · ' : '') +
        (data.sample === '1' ? 'Sample only' : days ? days + ' days projected to 30' : 'Monthly estimate'),
      basis + ' · ' + Math.round(scale * 100) + '% volume · USD',
      'Current cost ' + usd(plan.current),
      'Selected plan ' + usd(plan.proposed),
      (plan.savings < 0 ? 'Estimated increase ' : 'Estimated savings ') + usd(Math.abs(plan.savings)),
      plan.selected + ' of ' + rows.length + ' priced routes selected. ' + Number(data.excluded || 0) + ' usage groups excluded.',
      'Compared traffic only. Confirm that the selected routes can be separated and tested in your app.',
      '',
    ].join('\n');
  }

  function activate(root) {
    const planner = root.querySelector('.planner');
    if (!planner) return;
    const sample = planner.dataset.sample === '1';
    const routes = Array.from(planner.querySelectorAll('[data-current]'));
    const slider = planner.querySelector('#volume');
    const presets = planner.querySelectorAll('[data-plan]');
    const readRows = () => routes.map(el => ({
      current: Number(el.dataset.current), estimated: Number(el.dataset.estimated),
      selected: el.querySelector('input').checked, patchable: el.dataset.patchable === '1',
    }));
    const volume = () => slider ? Number(slider.value) / 100 : 1;
    planner.querySelector('[data-summary]').onclick = () =>
      download('ai-cost-summary.txt', summary(readRows(), volume(), planner.dataset), 'text/plain;charset=utf-8');
    function update(preset) {
      const rows = readRows();
      const scale = volume();
      if (slider) planner.querySelector('output').textContent = slider.value + '%';
      planner.querySelector('.stat').innerHTML = headline(rows, scale, sample);
      routes.forEach((el, i) => {
        el.querySelector('.cells').innerHTML = rowCosts(rows[i], scale);
      });
      for (const button of presets) {
        button.setAttribute('aria-pressed', String(button.dataset.plan === preset));
        button.querySelector('strong').innerHTML = planCost(rows, button.dataset.plan, scale);
      }
    }
    let preset = planner.dataset.preset;
    function select(plan) {
      preset = plan;
      const rows = readRows();
      routes.forEach((el, i) => {
        el.querySelector('input').checked = chosen(rows[i], plan);
      });
      update(preset);
    }
    for (const button of presets) button.onclick = () => select(button.dataset.plan);
    for (const el of routes) el.querySelector('input').onchange = () => {
      preset = null;
      update(preset);
    };
    if (slider) {
      slider.oninput = () => update(preset);
      planner.querySelector('[data-reset]').onclick = () => {
        slider.value = '100';
        update(preset);
      };
    }
    select(preset);
  }
  return { markup, activate, scenario, estimateMarkup, download, summary };
}

const styles = `
:root { color-scheme: light; --ink: #151713; --muted: #5c6057; --line: #d6d8cc; --paper: #f7f7f2; --lime: #c5f66c; --mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace }
* { box-sizing: border-box }
[hidden] { display: none !important }
body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.48 "Helvetica Neue", Helvetica, Arial, sans-serif; font-variant-numeric: tabular-nums; overflow-wrap: anywhere }
header, main { width: min(1080px, 92%); margin: auto }
header, .split, .brand, nav, .volume { display: flex; align-items: center; justify-content: space-between; gap: 12px }
header { padding: 21px 0; border-bottom: 1px solid var(--line) }
.brand { font-weight: 650; font-size: 19px; letter-spacing: -.055em; justify-content: flex-start; gap: 9px; line-height: 1.1 }
.brand span { display: grid; place-items: center; background: var(--lime); width: 34px; height: 34px; border-radius: 8px; font: 700 16px var(--mono); letter-spacing: -.09em }
nav { flex-wrap: wrap; justify-content: flex-end; gap: 8px }
button, input, textarea, select { font: inherit; color: inherit }
button, .group { background: white; border: 1px solid var(--line); border-radius: 8px }
button { padding: 9px 14px; cursor: pointer; font-size: 14px; font-weight: 550; line-height: 1.35 }
button:hover { background: #edf0e5; border-color: #bbc0b0 }
button:disabled { cursor: wait; opacity: .72 }
:focus-visible { outline: 3px solid #518125; outline-offset: 3px }
button.link { background: none; border: none; padding: 4px; text-decoration: underline; text-underline-offset: 3px }
.group { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 3px; max-width: 100% }
.group button { border: none; padding: 7px 12px; border-radius: 5px; color: var(--muted); background: transparent }
.group button:hover { color: var(--ink); background: var(--paper) }
.group [aria-pressed=true], .group [aria-pressed=true]:hover, button.primary { color: white; background: var(--ink) }
.primary:hover { background: #34392e }
h1, h2, h3, p { margin: 0 }
h1, h2, h3 { line-height: 1.1; font-weight: 550; letter-spacing: -.045em }
h1 { font-size: clamp(32px, 4.6vw, 58px) }
h2 { font-size: clamp(24px, 3vw, 32px) }
h3 { font-size: 21px; margin-top: 8px }
p { margin-top: 7px }
code, .kicker, .labels { font: 12px/1.55 var(--mono) }
.kicker, .labels { text-transform: uppercase; letter-spacing: .065em; font-size: 11px; font-weight: 550; color: var(--muted) }
.fine, small, footer { color: var(--muted); font-size: 13px }
.report { margin: 30px 0 48px }
.hero { display: grid; grid-template-columns: 1.1fr 1fr; align-items: center; gap: clamp(22px, 5vw, 60px); color: white; background: #151913; padding: clamp(22px, 3.5vw, 36px); border-radius: 18px }
.hero > * { min-width: 0 }
.hero h1 { color: #dde1d7; font-size: 19px; font-weight: 450; letter-spacing: -.015em }
.figure { color: var(--lime); margin: 9px 0 13px; font-size: clamp(48px, 7.1vw, 84px); font-weight: 500; line-height: 1; letter-spacing: -.035em }
.figure.compact { font-size: clamp(30px, 4.3vw, 49px) }
.figure.costly { color: #ffb58c }
.figure.equal { color: white }
.plans { display: grid; gap: 6px }
.plans button, .range p { display: flex; justify-content: space-between; align-items: center; gap: 12px; background: #262b23; color: white; padding: 13px 16px; border: none; text-align: left }
.plans button:hover { background: #343c30 }
.plans button:focus-visible { outline-color: white }
.plans button[aria-pressed=true] { background: var(--lime); color: var(--ink) }
.plans strong, .range b { font: 600 14px/1.35 var(--mono); text-align: right }
.range p { border-radius: 8px; flex-wrap: wrap }
.skipped, .next { margin-top: 24px }
.reason { font-size: 14px; margin-top: 12px }
.next-actions { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0 8px; align-items: flex-start }
.next-actions a, .next-actions summary { display: inline-block; border-radius: 8px; background: var(--lime); border: 1px solid #adcf72; padding: 10px 14px; color: var(--ink); font-weight: 550; font-size: 14px }
.next-actions summary { background: var(--ink); color: white; border-color: var(--ink) }
.next-actions summary::after { content: " +" }
.next-actions details[open] summary::after { content: " −" }
.next-actions a { text-decoration: none }
.next-actions a:hover, .next-actions summary:hover { text-decoration: underline }
.experiment { margin-top: 10px; font-size: 14px }
.experiment pre { background: #edf0e5; border-radius: 8px; padding: 12px; white-space: pre-wrap; overflow-wrap: anywhere }
.hero .fine { color: #c8cbbf }
.coverage { padding: 20px 0 19px; font-size: 14px; border-bottom: 1px solid var(--line) }
.coverage strong { margin-right: 10px }
.coverage .fine { margin-top: 3px }
.notice { padding: 13px 17px; border-radius: 8px; color: #544422; background: #f6ebd4; font-size: 14px; margin: 15px 0 }
section + section, .notice + section:not(.planner) { margin-top: 40px }
.split { flex-wrap: wrap }
.plan-title { margin: 24px 0 8px }
.routes { margin-top: 16px; border: 1px solid var(--line); border-radius: 12px; background: white; overflow: hidden }
.route { display: grid; grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)) minmax(0, 1.15fr) 62px; align-items: start; padding: 18px 22px; column-gap: 12px; text-align: right }
.route + .route { border-top: 1px solid var(--line) }
.route > :first-child { text-align: left }
.labels { padding-block: 11px; background: #eeefe7 }
.cells { display: contents }
.cells span { font-size: 16px; letter-spacing: -.02em }
.positive { color: #286536 }
.negative { color: #a04420 }
summary { cursor: pointer }
summary b { font: 600 14px var(--mono); letter-spacing: -.025em }
summary small { display: block; font-weight: 400; line-height: 1.4; margin: 3px 0 0 15px }
.rates { margin: 10px 0 0; font-size: 13px }
.rates .fine { margin-bottom: 3px }
.switch { position: relative; justify-self: end; cursor: pointer }
.switch input { margin: 0; position: absolute; width: 100%; height: 100%; inset: 0; opacity: 0; cursor: pointer }
.switch span { display: block; width: 43px; height: 24px; background: #e3e5df; border-radius: 20px; box-shadow: inset 0 0 0 1px #bac0b3; padding: 4px }
.switch span::after { content: ""; display: block; background: #696e64; border-radius: 50%; width: 16px; height: 16px }
.switch input:checked + span { background: var(--lime); box-shadow: inset 0 0 0 1px #95bf47 }
.switch input:checked + span::after { transform: translateX(19px); background: var(--ink) }
.switch input:focus-visible + span { outline: 3px solid #518125; outline-offset: 3px }
.volume { margin: 16px 0 0; justify-content: flex-start; flex-wrap: wrap; font-size: 14px }
.volume output { display: inline-block; width: 42px; text-align: right; font-weight: bold }
input[type=range] { accent-color: var(--ink); width: 180px; max-width: 100%; cursor: pointer }
.volume .fine { margin-left: auto }
h2 small { margin-left: 4px; vertical-align: middle; letter-spacing: 0; font: 14px var(--mono) }
article { padding: 17px 0; border-top: 1px solid var(--line) }
h2 + article { margin-top: 15px }
article p { color: #4f534b; max-width: 85ch }
article code { display: inline-block; max-width: 100%; margin-top: 5px }
.empty { padding: 26px 0 }
footer { margin-top: 22px; border-top: 1px solid var(--line); padding-top: 18px }
@media (max-width: 750px) {
  .hero { grid-template-columns: minmax(0, 1fr); gap: 18px }
  .figure { font-size: clamp(40px, 10.5vw, 65px) }
  .route { grid-template-columns: 1fr 44px; text-align: left; padding: 16px; gap: 13px 8px }
  .labels { display: none }
  .switch { grid-area: 1 / 2 }
  .cells { display: grid; grid-column: 1 / -1; grid-template-columns: 1fr 1fr 1.18fr; gap: 6px }
  .cells span { font-size: 14px }
  .cells span::before { content: attr(data-label); display: block; color: var(--muted); font-size: 12px }
  .volume .fine { margin-left: 0; flex-basis: 100% }
  input[type=range] { flex: 1 1 90px }
  .report { margin-top: 20px }
  .group button { font-size: 13px; padding-inline: 9px }
  header { flex-wrap: wrap; padding: 16px 0 }
  .brand { font-size: 17px }
  nav button { font-size: 13px; padding: 7px 9px }
}
@media print {
  @page { margin: 13mm }
  body { background: white; font-size: 11pt; print-color-adjust: exact; -webkit-print-color-adjust: exact }
  header, main { width: 100% }
  header { padding: 0 0 12px }
  nav, .hide-print { display: none !important }
  article, .route, .hero, .coverage { break-inside: avoid }
  h2, .plan-title { break-after: avoid }
  .hero { grid-template-columns: 1fr 1fr; background: white; color: black; border: 1px solid var(--line); padding: 20px }
  .hero h1, .hero .fine, .hero .figure { color: black }
  .figure, .figure.compact { font-size: 34px }
  .switch span, .switch input { display: none }
  .switch::after { content: "Keep" }
  .switch:has(input:checked)::after { content: "Switch" }
  .routes { overflow: visible }
  .volume { margin-top: 10px }
  .report { margin: 12px 0 }
}`;

// Hash the exact inline program. User data is escaped in the body, never
// interpolated into the executable script. The report allows no connections.
export function documentShell({ title, body, script, web = false, css = '' }) {
  script = script.replace(/\r\n?/g, '\n');
  if (/<\/script/i.test(script)) throw new Error('Unexpected script end tag.');
  const hash = createHash('sha256').update(script).digest('base64');
  const destination = web ? 'https://api.cheaperinference.com/public/models' : "'none'";
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${destination}; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>${title} | Cheaper Inference</title>
<style>${styles}\n${css}</style>
</head><body>
<header><div class="brand"><span aria-hidden="true">↓$</span>Reduce AI Costs</div>
<nav class="hide-print"${web ? ' hidden' : ''}>${web ? '<button id="edit">Edit usage</button>' : ''}<button id="print">Print / Save PDF</button></nav></header>
<main>${body}</main>
<script>${script}</script>
</body></html>\n`;
}

export function renderHTML(report, { anonymous = false } = {}) {
  if (anonymous) {
    // Keep only the figures needed for scenario planning. Never pass through
    // source identifiers, arbitrary labels, rate cards, diagnostics or locations.
    const aliases = new Map();
    const rows = (report.rows ?? []).map(row => {
      if (!aliases.has(row.model)) aliases.set(row.model, 'Model ' + (aliases.size + 1));
      return {
        model: aliases.get(row.model), basis: row.basis, priceOnly: row.priceOnly,
        patchable: row.patchable === true, attribution: row.attribution === 'ambiguous' ? 'ambiguous' : undefined,
        current: row.current, estimated: row.estimated, savings: row.savings,
        hasUsage: row.hasUsage, issues: row.issues?.length ? ['Excluded from the comparison'] : [],
      };
    });
    report = { rows, plan: Boolean(report.plan), sampleOnly: report.sampleOnly, days: report.days, coverage: report.coverage,
      warnings: ['Summary only. Model names and code locations are hidden. Cost figures are visible.'] };
  }
  return documentShell({
    title: 'AI cost report', body: reportView().markup({ ...report, anonymous, local: true }),
    script: `"use strict";\n(${reportView.toString()})().activate(document.querySelector("main"));
document.querySelector("#print").onclick = () => window.print();`,
  });
}
