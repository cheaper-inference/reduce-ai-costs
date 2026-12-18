const money = n => n === null ? 'unknown' : n.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
  maximumFractionDigits: Math.abs(n) < 0.01 ? 6 : 2,
});
const price = n => n === null ? '?' : '$' + Number(n.toPrecision(7));
const labels = {
  tools: 'Tool calling', streaming: 'Streaming', vision: 'Vision', reasoning: 'Reasoning',
  json_schema: 'Structured output', json_object: 'JSON output', prompt_caching: 'Explicit caching',
};
const location = c => JSON.stringify(c.path) + ':' + c.line + ' (' + c.sdk + ', ' + c.endpoint + ')';

function summary(t, rows) {
  const base = t.basis.length > 1 ? 'Reported and list-price costs' :
    t.basis[0] === 'list' ? 'Estimated current cost at list prices' : 'Reported cost';
  const what = t.partial ? ' for compared usage only' : '';
  const head = t.savings > 0 ? 'You could save ' + money(t.savings) + '/month' :
    t.savings < 0 ? 'Cheaper Inference could cost ' + money(-t.savings) + ' more/month' :
    'No estimated price difference';
  const lines = ['**' + head + what + '**', '',
    base + ' per month  ' + money(t.current),
    'Cheaper Inference estimate per month  ' + money(t.estimated)];
  if (t.percent !== null) lines.push((t.percent < 0 ? 'Estimated increase  ' : 'Estimated savings  ') +
    Number(Math.abs(t.percent).toFixed(2)) + '%');
  const compared = rows.filter(r => r.savings !== null);
  const cheaper = compared.filter(r => r.savings > 0);
  if (cheaper.length && compared.some(r => r.savings < 0)) {
    const saved = cheaper.reduce((sum, r) => sum + r.savings, 0);
    lines.push('', 'If routing can be separated, switch only ' + cheaper.map(r => r.model).join(', ') +
      ' to save ' + money(saved) + '/month. Estimated combined cost ' + money(t.current - saved) + '/month.');
  }
  const calls = compared.flatMap(r => r.calls);
  lines.push('', 'Catalog checks for the compared usage');
  lines.push(compared.every(r => r.model === r.catalogId) ? '✓ Same model IDs' : '✓ Same models via listed IDs or aliases');
  for (const feature of new Set(calls.flatMap(c => c.features))) {
    lines.push('✓ ' + (labels[feature] || feature) + ' supported');
  }
  if (calls.every(c => c.keepSdk)) lines.push('✓ Keep the current SDK and update its base URL and key');
  else lines.push('Review client configuration before switching.');
  return lines;
}

export function render(report) {
  const lines = [];
  if (report.totals) lines.push(...summary(report.totals, report.rows), '');
  else if (report.rows) lines.push('**No monthly savings estimate yet**', '');
  lines.push(report.files + (report.files === 1 ? ' source file scanned. ' : ' source files scanned. ') +
    (report.sdks.length ? 'Detected ' + report.sdks.join(', ') : 'No recognized clients') + '.');
  if (!report.rows) {
    for (const c of report.calls) lines.push(location(c) + ' ' + (c.model || 'dynamic') + ' ' + c.features.join(', '));
    return [...lines, ...report.warnings].join('\n');
  }

  lines.push(report.source, 'Public base rates in USD per million tokens, input / output. Prices can change.');
  if (report.days) lines.push('Extrapolated from ' + report.days + ' days to 30 days.');
  for (const row of report.rows) {
    lines.push('', '**' + (row.model || 'Dynamic model') +
      (row.catalogId && row.catalogId !== row.model ? ' → ' + row.catalogId : '') + '**');
    if (row.quote) lines.push('List ' + price(row.list.input) + ' / ' + price(row.list.output) +
      '   ·   Cheaper Inference ' + price(row.quote.input) + ' / ' + price(row.quote.output));
    if (row.current !== null || row.estimated !== null)
      lines.push('Monthly (' + (row.basis === 'list' ? 'list price' : 'reported') + ')  ' + money(row.current) + ' → ' + money(row.estimated) +
        (row.savings ? ' (' + money(Math.abs(row.savings)) + (row.savings > 0 ? ' less)' : ' more)') : ''));
    if (row.replayUsd) lines.push('Local cost benchmark over ' + row.requests + ' requests  ' +
      money(row.replayUsd.current) + ' → ' + money(row.replayUsd.estimated));
    if (row.threshold !== null) lines.push('Base tier assumed. Check requests above ' + row.threshold + ' input tokens.');
    for (const c of row.calls) lines.push(location(c) + ' ' + c.provider +
      (c.features.length ? ' · ' + c.features.join(', ') : ''));
    if (row.issues.length) lines.push('Excluded. ' + row.issues.join(', ') + '.');
    else if (!row.hasUsage) lines.push('Usage needed. Endpoint and detected features listed in the catalog.');
  }
  lines.push(...report.warnings);
  if (report.rows.some(r => !r.hasUsage && !r.issues.length))
    lines.push('', 'Share monthly input, output and cache token counts per model, plus actual token spend if available.');
  if (report.rows.some(r => r.savings > 0)) lines.push('',
    report.rows.some(r => r.requests) ? '**Would you like a live performance test or a migration patch?**' :
      '**Would you like me to run a free local cost benchmark or prepare a migration patch?**',
    'A live performance test needs separate approval and may incur charges.');
  return lines.join('\n');
}
