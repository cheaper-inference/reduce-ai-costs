import { describeRange, estimateRange } from './estimate.mjs';

export const money = n => n == null ? 'unknown' : n.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
  maximumFractionDigits: Math.abs(n) < 1 ? 6 : 2,
});
const price = n => n == null ? '?' : '$' + Number(n.toPrecision(7));
const labels = {
  tools: 'Tool calling', streaming: 'Streaming', vision: 'Vision', reasoning: 'Reasoning',
  json_schema: 'Structured output', json_object: 'JSON output', prompt_caching: 'Explicit caching',
};
const location = c => JSON.stringify(c.path) + ':' + c.line + ' (' + c.sdk + ', ' + c.endpoint + ')';
const route = row => [row.model || 'Dynamic model', row.provider, row.endpoint].filter(Boolean).join(' · ');

function summary({ totals: t, rows, sampleOnly, plan }) {
  const base = t.basis.length > 1 ? 'Reported and list-price costs' :
    t.basis[0] === 'list' ? 'Estimated current cost at list prices' : 'Reported cost';
  const scope = t.partial ? ' for compared usage only' : '';
  const period = sampleOnly ? ' in this sample' : '/month';
  const compared = rows.filter(r => r.savings !== null);
  const cheaper = compared.filter(r => r.savings > 0);
  const saved = cheaper.reduce((sum, r) => sum + r.savings, 0);
  const selective = saved > 0 && compared.some(r => r.savings < 0);
  const recommended = plan?.savings > 0 ? plan.savings : saved;
  const projected = t.current - recommended;
  const unit = sampleOnly ? ' in this sample' : ' per month';
  const lines = [];
  if (recommended > 0) {
    const prefix = plan?.savings > 0 ? 'You could save ' : 'Price comparison only · You could save ';
    lines.push('**' + prefix + money(recommended) + period + scope + '**', '',
      base + unit + '  ' + money(t.current),
      (plan?.savings > 0 ? 'Recommended plan' : 'Lower-cost routes if separable') + unit + '  ' + money(projected),
      'Estimated savings  ' + Number((100 * recommended / t.current).toFixed(2)) + '%');
    if (plan?.savings > 0) {
      for (const c of plan.candidates)
        lines.push('Preview ' + JSON.stringify(c.path) + ' · ' + c.model + ' · ' + money(c.savings) + ' less' + period);
    } else if (selective) {
      lines.push('If routing can be separated, switch only ' + cheaper.map(route).join(', ') +
        ' to save ' + money(saved) + period + '.');
    }
    if (plan?.savings > 0 && saved > plan.savings + 1e-9)
      lines.push('Needs manual review  ' + money(saved - plan.savings) + period + ' in additional price differences.');
    if (!sampleOnly) lines.push('At the same volume and rates for 12 months  ' + money(t.current * 12) + ' → ' +
      money(projected * 12) + ' (' + money(recommended * 12) + ' saved)');
    if (selective || saved > recommended + 1e-9)
      lines.push('Switching all compared usage  ' + money(t.estimated) + period + ' (' + money(Math.abs(t.savings)) +
        (t.savings < 0 ? ' more' : ' less') + ').');
  } else {
    lines.push(t.savings < 0 ? '**Cheaper Inference could cost ' + money(-t.savings) + ' more' + period + scope + '**'
      : '**No estimated price difference**', '', base + unit + '  ' + money(t.current),
      'Cheaper Inference estimate' + unit + '  ' + money(t.estimated));
    if (t.percent !== null && t.percent < 0)
      lines.push('Estimated increase  ' + Number((-t.percent).toFixed(2)) + '%');
  }
  if (compared.some(r => r.priceOnly))
    lines.push('', 'Price only for rows without matching source. SDK and feature compatibility are unverified.');
  const matched = compared.filter(r => !r.priceOnly);
  if (!matched.length) return lines;
  const calls = matched.flatMap(r => r.calls);
  lines.push('', 'Catalog checks for matched calls only');
  lines.push(matched.every(r => r.model === r.catalogId) ? '✓ Same model IDs' : '✓ Same models via listed IDs or aliases');
  for (const feature of new Set(calls.flatMap(c => c.features)))
    lines.push('✓ ' + (labels[feature] || feature) + ' supported');
  if (calls.every(c => c.keepSdk)) lines.push('✓ Keep the current SDK and update its base URL and key');
  else lines.push('Review client configuration before switching.');
  return lines;
}

function experiments(report) {
  if (!report.insights?.length) return [];
  const lines = ['', '**Experiments to try**', 'Savings from these experiments are excluded from the estimate.'];
  for (const item of report.insights)
    lines.push('', item.title + ' · ' + item.model + (item.path ? ' · ' + JSON.stringify(item.path) + ':' + item.line : ''),
      item.detail, item.action, ...(item.diff ? ['Illustrative edit · review before use', item.diff] : []));
  return lines;
}

export function render(report) {
  const lines = [];
  if (report.totals) lines.push(...summary(report), '');
  else if (report.rows) {
    const scenarios = report.rows.filter(r => !r.hasUsage && estimateRange(r));
    if (scenarios.length && !report.coverage?.totalRows) {
      lines.push('**What would change for each $1,000 at list prices?**', '');
      for (const row of scenarios) lines.push(route(row) + '   ' + describeRange(estimateRange(row)));
      lines.push('Each example assumes uncached standard tokens. Add usage to calculate your own bill.', '');
    } else lines.push('**No ' + (report.sampleOnly ? 'sample' : 'monthly') + ' savings estimate yet**', '');
  }
  const c = report.coverage;
  if (c?.totalRows) {
    lines.push('Compared ' + money(c.comparedUsd) + ' of ' + money(c.knownUsd) + ' in known baseline costs.' +
      (c.requests ? ' ' + c.comparedRequests + ' of ' + c.requests + ' requests.' : '') +
      (c.excludedRows ? ' Excluded ' + c.excludedRows + ' of ' + c.totalRows + ' usage groups.' : ''));
    if (c.unknownRows) lines.push('Baseline cost unknown for ' + c.unknownRows + ' groups. These are outside the known total.');
  }
  if (report.sampleOnly) lines.push('Sample only. Supply --days N only if these records cover N complete days.');
  if (report.days) lines.push('Projected from ' + report.days + ' days to 30 days.');
  lines.push(report.files + (report.files === 1 ? ' source file scanned. ' : ' source files scanned. ') +
    (report.sdks.length ? 'Detected ' + report.sdks.join(', ') : 'No recognized clients') + '.');
  if (!report.rows) {
    for (const call of report.calls) lines.push(location(call) + ' ' + (call.model || 'dynamic') + ' ' + call.features.join(', '));
    return [...lines, ...experiments(report), ...report.warnings].join('\n');
  }
  lines.push(report.source, 'Public base rates in USD per million tokens, input / output. Prices can change.');
  for (const row of report.rows) {
    lines.push('', '**' + route(row) +
      (row.catalogId && row.catalogId !== row.model ? ' → ' + row.catalogId : '') + '**' + (row.priceOnly ? ' · Price only' : ''));
    if (row.quote) lines.push('List ' + price(row.list.input) + ' / ' + price(row.list.output) +
      '   ·   Cheaper Inference ' + price(row.quote.input) + ' / ' + price(row.quote.output));
    if (row.current !== null || row.estimated !== null)
      lines.push((report.sampleOnly ? 'Sample' : 'Monthly') + ' (' + (row.basis === 'list' ? 'list price' :
        row.basis === 'reported' ? 'reported' : 'unknown baseline') + ')  ' + money(row.current) + ' → ' + money(row.estimated) +
        (row.savings ? ' (' + money(Math.abs(row.savings)) + (row.savings > 0 ? ' less)' : ' more)') : ''));
    if (row.savings < 0) lines.push('Keep the current provider for this route.');
    if (row.calls.some(c => c.switchable)) lines.push('Switch already installed. Compare control and pilot logs with reduce-ai-costs verify.');
    if (row.replayUsd) lines.push('Local cost benchmark over ' + row.requests + ' requests  ' +
      money(row.replayUsd.current) + ' → ' + money(row.replayUsd.estimated));
    if (row.threshold !== null) lines.push('Base tier boundary at ' + row.threshold + ' input tokens.');
    for (const call of row.calls) lines.push(location(call) + ' ' + call.provider +
      (call.features.length ? ' · ' + call.features.join(', ') : ''));
    if (row.issues.length) lines.push('Excluded' + (row.requests ? ' ' + row.requests + ' requests' : '') + '. ' + row.issues.join(', ') + '.');
    else if (!row.hasUsage) {
      const delta = ['input', 'output'].map(key => row.list[key] > 0 && row.quote[key] != null ?
        Number((100 * (row.list[key] - row.quote[key]) / row.list[key]).toFixed(2)) + '%' : '?');
      lines.push('Unit savings vs list (input / output)  ' + delta.join(' / ') + '. Usage needed for a total.');
    }
  }
  lines.push(...experiments(report), ...report.warnings);
  if (!report.rows.length) lines.push('No matched calls. Try a billing export with --usage FILE for a price-only estimate.');
  if (report.rows.some(r => !r.hasUsage && !r.issues.length))
    lines.push('', 'Add a billing export with --usage FILE or create a fillable JSON file with --usage-template.',
      'No export? Record token counts locally. See https://github.com/cheaper-inference/reduce-ai-costs#measure-your-own-traffic');
  if (report.rows.some(r => !r.model || r.issues.some(i => i.includes('unconfirmed_default'))))
    lines.push('Resolve runtime model IDs with --model-map FILE before relying on a quote.');
  if (report.plan) {
    for (const { path, reason } of report.plan.skipped)
      if (path && report.rows.some(r => r.savings > 0 && r.calls.some(c => c.path === path)))
        lines.push('Manual review · ' + JSON.stringify(path) + ' · ' + reason);
    if (report.plan.candidates.length)
      lines.push('', 'Preview eligible changes with reduce-ai-costs save and the same usage options. No files change during a preview.');
  } else if (report.rows.some(r => r.priceOnly && r.savings > 0)) {
    lines.push('', 'Run this audit with --root DIR pointing to your app to check compatibility before switching.');
  }
  if (report.benchmark) {
    const { model, browser_url } = report.benchmark;
    lines.push('', '**Try ' + model + ' with $1 in benchmark credit**',
      'Eligible accounts can test chat, streaming and tool calls for one hour. No card or deposit.',
      'Open ' + browser_url,
      'Only fixed sample prompts run after approval. Paid access requires a separate budget and approval.');
  } else if (report.rows.some(r => r.savings > 0))
    lines.push('Local cost replay is free. A live performance test needs separate approval and may incur charges.');
  else if (report.totals) lines.push('', 'Keep the current provider at these rates. Review the experiments above if available.');
  return lines.join('\n');
}
