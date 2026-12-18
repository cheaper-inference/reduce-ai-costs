import { modelId } from './scan.mjs';

// All amounts are USD. Usage buckets are mutually exclusive.
const buckets = ['input', 'output', 'cache_read', 'cache_write'];
const endpoints = {
  chat: '/v1/chat/completions', messages: '/v1/messages',
  responses: '/v1/responses', embeddings: '/v1/embeddings',
};
const capability = {
  tools: 'tool-use', json_schema: 'structured-output', json_object: 'structured-output',
  prompt_caching: 'explicit-caching',
};
const direct = {
  openai: ['chat', 'responses', 'embeddings'],
  anthropic: ['messages'], '@anthropic-ai/sdk': ['messages'],
};

function keysOnly(object, allowed) {
  return object && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).every(k => allowed.includes(k));
}

export function validateUsage(data) {
  const replay = data?.requests !== undefined;
  const field = replay ? 'requests' : 'models';
  if (!keysOnly(data, ['days', field]) || !Array.isArray(data[field]) || !data[field].length)
    throw new Error('Expected a nonempty models or requests array.');
  if (data.days !== undefined && (!Number.isSafeInteger(data.days) || data.days <= 0))
    throw new Error('days must be a positive integer. Omit it for monthly totals.');
  const seen = new Set();
  for (const [i, row] of data[field].entries()) {
    if (!keysOnly(row, ['model', 'current_usd', ...buckets]) ||
        typeof row.model !== 'string' || !modelId(row.model) ||
        !buckets.every(k => (k.startsWith('cache_') && row[k] === undefined) ||
          (Number.isSafeInteger(row[k]) && row[k] >= 0)) ||
        (row.current_usd !== undefined && (!Number.isFinite(row.current_usd) || row.current_usd < 0))) {
      throw new Error('Invalid usage row ' + (i + 1) + '. Check token counts and USD fields.');
    }
    if (!replay && seen.has(row.model)) throw new Error('Combine duplicate model rows before comparing.');
    seen.add(row.model);
  }
  return data;
}

function match(models, id, calls) {
  if (!id) return null;
  const exact = models.filter(m => m.id === id);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const names = new Set([id]);
  // Anthropic's native claude-...-4-6 may be listed as anthropic/claude-...-4-6.
  const providers = new Set(calls.map(c => c.provider));
  if (providers.size === 1 && !id.includes('/') && ['openai', 'anthropic', 'google'].includes(calls[0].provider))
    names.add(calls[0].provider + '/' + id);
  const aliases = models.filter(m => names.has(m.id) || (Array.isArray(m.aliases) && m.aliases.some(a => names.has(a))));
  return aliases.length === 1 ? aliases[0] : null;
}

function check(call, model) {
  const path = endpoints[call.endpoint];
  const paths = model.supported_endpoints ?? (model.endpoint ? [model.endpoint] : null);
  const endpoint = path && Array.isArray(paths) ? paths.includes(path) : null;
  const flags = new Set(Array.isArray(model.features) ? model.features : []);
  const features = {};
  for (const key of call.features) {
    const flag = model['supports_' + key];
    features[key] = typeof flag === 'boolean' ? flag : flags.has(capability[key]) ? true : null;
  }
  const keepSdk = ['openai', 'anthropic'].includes(call.provider) && !call.customBase && direct[call.sdk]?.includes(call.endpoint) && endpoint === true;
  const issues = [];
  if (call.provider === 'cheaper-inference') issues.push('already on Cheaper Inference');
  else if (call.customBase || call.provider === 'unknown') issues.push('check custom route and actual price');
  if (endpoint !== true) issues.push(call.endpoint + (endpoint === false ? ' endpoint unavailable' : ' endpoint unverified'));
  for (const [key, status] of Object.entries(features)) {
    if (status !== true) issues.push(key + (status === false ? ' unsupported' : ' unverified'));
  }
  return { ...call, endpointSupported: endpoint, featureSupport: features, keepSdk: Boolean(keepSdk), issues };
}

function rate(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function rates(model, prefix = '') {
  return Object.fromEntries(buckets.map(k => [k, rate(model[prefix + k + '_per_million'])]));
}

function monthly(row, prices, scale) {
  let sum = 0;
  for (const k of buckets) {
    if (!row[k]) continue;
    if (prices[k] == null) return null;
    sum += row[k] * prices[k];
  }
  return sum * scale / 1e6;
}

// Reprice a local token-only trace. Never read prompts.
function aggregate(requests) {
  const totals = new Map();
  for (const r of requests) {
    const row = totals.get(r.model) ?? { model: r.model, count: 0, maxInput: 0, maxOutput: 0,
      maxTotal: 0, current_usd: r.current_usd === undefined ? undefined : 0 };
    if ((r.current_usd === undefined) !== (row.current_usd === undefined))
      throw new Error('Supply current_usd for every request of a model or omit it throughout.');
    if (r.current_usd !== undefined) row.current_usd += r.current_usd;
    for (const k of buckets) {
      row[k] = (row[k] ?? 0) + (r[k] ?? 0);
      if (!Number.isSafeInteger(row[k])) throw new Error('Token count exceeds integer precision.');
    }
    row.count++;
    const input = r.input + (r.cache_read ?? 0) + (r.cache_write ?? 0);
    row.maxInput = Math.max(row.maxInput, input);
    row.maxOutput = Math.max(row.maxOutput, r.output);
    row.maxTotal = Math.max(row.maxTotal, input + r.output);
    totals.set(r.model, row);
  }
  return [...totals.values()];
}

function compareRow(id, calls, usage, models, scale) {
  const model = match(models, id, calls);
  const issues = [];
  const checked = model ? calls.map(c => check(c, model)) : calls;
  if (!calls.length) issues.push('usage only, verify the call site');
  if (!id) issues.push('resolve the runtime model ID');
  else if (!model) issues.push('no unique catalog match');
  if (model) {
    if (!['text', 'embedding'].includes(model.model_type) || model.media_unit != null)
      issues.push('requires separate pricing');
    if (model.available_until && !(Date.parse(model.available_until) > Date.now()))
      issues.push('model availability expired or invalid');
    if (model.default_pricing_scope?.serviceTier && model.default_pricing_scope.serviceTier !== 'standard')
      issues.push('check nonstandard pricing tier');
    if (model.is_visible === false) issues.push('model hidden');
    if (usage?.count) {
      if (model.input_token_price_threshold != null && usage.maxInput > model.input_token_price_threshold)
        issues.push('replay crosses the base pricing tier');
      if ((model.context_length && usage.maxTotal > model.context_length) ||
          (model.max_output_tokens && usage.maxOutput > model.max_output_tokens))
        issues.push('replay exceeds model limits');
    }
    for (const c of checked) issues.push(...c.issues);
  }
  const list = model && rates(model, 'reference_');
  const quote = model && rates(model);
  let current = null, estimated = null, basis = null;
  if (usage) {
    if (usage.current_usd !== undefined) {
      current = usage.current_usd * scale;
      basis = 'reported';
    } else if (list && !issues.length) {
      current = monthly(usage, list, scale);
      basis = 'list';
    }
    if (!buckets.some(k => usage[k] > 0)) issues.push('no token volume');
    if (!issues.length) {
      estimated = monthly(usage, quote, scale);
      if (current === null) issues.push('missing list rate, supply current_usd');
      if (estimated === null) issues.push('missing Cheaper Inference rate');
    }
  }
  const comparable = current !== null && estimated !== null && !issues.length;
  return {
    model: id, catalogId: model?.id ?? null, calls: checked, issues: [...new Set(issues)],
    list, quote, threshold: model?.input_token_price_threshold ?? null,
    requests: usage?.count ?? null,
    replayUsd: comparable && usage.count ? { current: current / scale, estimated: estimated / scale } : null,
    hasUsage: Boolean(usage), basis, current, estimated,
    savings: comparable ? current - estimated : null,
  };
}

export function compare(inventory, catalog, data) {
  if (!Array.isArray(catalog?.models) || !catalog.models.length ||
      catalog.models.some(m => typeof m?.id !== 'string' || !m.id))
    throw new Error('Expected a nonempty public catalog with model IDs.');
  const usage = data === undefined ? { models: [] } : validateUsage(data);
  const scale = usage.days ? 30 / usage.days : 1;
  const volumes = usage.models ?? aggregate(usage.requests);
  const groups = new Map(volumes.map(u => [u.model, { usage: u, calls: [] }]));
  for (const call of inventory.calls) {
    if (!groups.has(call.model)) groups.set(call.model, { calls: [] });
    groups.get(call.model).calls.push(call);
  }
  const rows = Array.from(groups, ([id, group]) =>
    compareRow(id, group.calls, group.usage, catalog.models, scale));
  const included = rows.filter(r => r.savings !== null);
  const total = key => included.reduce((n, r) => n + r[key], 0);
  const current = total('current'), estimated = total('estimated');
  return {
    files: inventory.files, sdks: inventory.sdks, warnings: inventory.warnings,
    rows, days: usage.days ?? null,
    totals: included.length ? {
      current, estimated, savings: current - estimated,
      percent: current > 0 ? 100 * (current - estimated) / current : null,
      compared: included.length, partial: included.length !== rows.length,
      basis: [...new Set(included.map(r => r.basis))],
    } : null,
  };
}
