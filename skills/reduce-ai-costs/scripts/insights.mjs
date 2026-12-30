// These are independent experiments on the recorded sample. They can overlap.
// Never add them to a routing quote or project source hints into traffic.
const inputTokens = r => r.input + (r.cache_read ?? 0) + (r.cache_write ?? 0);
const number = n => n.toLocaleString('en-US');
const usd = n => n > 0 && n < 0.000001 ? 'under $0.000001' : n.toLocaleString('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: n < 1 ? 6 : 2,
});
const priceKey = r => JSON.stringify([r.model, r.provider, r.endpoint]);

function sampleRates(rows) {
  const rates = new Map();
  for (const row of rows) {
    if (!row.requests || row.issues?.includes('failed request')) continue;
    // Without a unique, fully compared list-price scope, show counts only.
    // Do not infer negotiated unit rates from a billed total.
    const key = priceKey(row);
    const list = row.basis === 'list' && !row.issues?.length && row.attribution !== 'ambiguous' ? row.list : null;
    if (!rates.has(key)) rates.set(key, list);
    else if (JSON.stringify(rates.get(key)) !== JSON.stringify(list)) rates.set(key, null);
  }
  return rates;
}

// Illustrations only. No source text, prompts or original variable names.
const examples = {
  duplicate_calls: [
    '- result = await read_only(request)\n+ result = await coalesce((tenant, permissions, request_key), lambda: read_only(request))',
    '- const result = await readOnly(request);\n+ const result = await coalesce([tenant, permissions, requestKey], () => readOnly(request));',
  ],
  agent_loops: [
    '+ if turns >= turn_limit or tokens_used >= token_budget:\n+     return request_review()',
    '+ if (turns >= turnLimit || tokensUsed >= tokenBudget) return requestReview();',
  ],
  prompt_caching: [
    '+ messages = [*stable_prefix, *request_messages]',
    '+ const messages = [...stablePrefix, ...requestMessages];',
  ],
  long_context: [
    '- messages = history\n+ messages = keep_instructions_and_recent_turns(history, preserve_tool_pairs=True)',
    '- const messages = history;\n+ const messages = keepInstructionsAndRecentTurns(history, { preserveToolPairs: true });',
  ],
};

function observed(requests, rates) {
  let tokens = 0, amount = 0;
  const reported = requests.every(r => r.current_usd != null);
  for (const r of requests) {
    tokens += inputTokens(r) + r.output;
    if (reported) amount += r.current_usd;
    else {
      const list = rates.get(priceKey(r));
      for (const k of ['input', 'cache_read', 'cache_write', 'output']) {
        if (r[k]) amount += r[k] * (list?.[k] ?? NaN) / 1e6;
      }
    }
  }
  const evidence = { requests: requests.length, tokens };
  if (Number.isFinite(amount)) {
    evidence.sampleUsd = amount;
    evidence.basis = reported ? 'reported' : 'list';
  }
  return evidence;
}

function describe(evidence) {
  const cost = evidence.sampleUsd == null ? '' : ' (' + usd(evidence.sampleUsd) +
    (evidence.basis === 'reported' ? ' reported' : ' at list rates') + ')';
  return ' These calls used ' + number(evidence.tokens) + ' tokens in the sample' + cost + '.';
}

export function insights(inventory, usage, rows = []) {
  const findings = [];
  const rates = sampleRates(rows);
  const byModel = new Map(), routes = new Map(), groups = [];
  function add(call) {
    const group = { call, requests: [] };
    groups.push(group);
    return group;
  }
  for (const call of inventory.calls) {
    if (!byModel.has(call.model)) byModel.set(call.model, []);
    byModel.get(call.model).push(add(call));
  }
  for (const request of usage?.requests ?? []) {
    const { model, path, line, provider, endpoint } = request;
    const key = JSON.stringify([model, path, line, provider, endpoint]);
    if (!routes.has(key)) {
      const possible = ({ call }) => (!path || call.path === path) && (!line || call.line === line) &&
        (!provider || call.provider === provider || call.provider === 'unknown') &&
        (!endpoint || call.endpoint === endpoint || call.endpoint === 'unknown');
      const matches = (byModel.get(model) ?? []).filter(possible);
      const site = matches[0]?.call;
      const certain = matches.length === 1 && !(byModel.get(null) ?? []).some(possible) &&
        (!provider || site.provider === provider) && (!endpoint || site.endpoint === endpoint);
      routes.set(key, certain ? matches[0] : add({ model, endpoint, path: '', line: 0 }));
    }
    routes.get(key).requests.push(request);
  }

  for (const { call, requests } of groups) {
    const { path, line, model, features = [], hints: h = {} } = call;
    function suggest(category, title, detail, action, evidence, scenario) {
      const diff = path && examples[category]?.[path.endsWith('.py') ? 0 : 1];
      findings.push({ category, title, detail, action, path, line, model: model ?? 'dynamic',
        ...(evidence && { evidence }), ...(scenario && { scenario }), ...(diff && { diff }) });
    }
    const seen = new Set(), repeats = [], failed = [], cache = [], long = [], large = [], sampled = [];
    let maxInput = 0, maxOutput = 0;
    for (const r of requests) {
      if (r.success === false) { failed.push(r); continue; }
      if (r.unsupported) continue;
      sampled.push(r);
      const input = inputTokens(r);
      maxInput = Math.max(maxInput, input);
      maxOutput = Math.max(maxOutput, r.output);
      if (r.input >= 2048 && r.cache_read === 0) cache.push(r);
      if (input >= 16000) long.push(r);
      if (r.output >= 2048) large.push(r);
      if (r.fingerprint) {
        if (seen.has(r.fingerprint)) repeats.push(r);
        seen.add(r.fingerprint);
      }
    }
    const n = requests.length;
    const tools = features.includes('tools');
    const text = call.endpoint !== 'embeddings';
    if (repeats.length) {
      const evidence = observed(repeats, rates);
      suggest('duplicate_calls', 'Check repeated requests',
        repeats.length + ' of ' + n + ' requests repeated an earlier fingerprint, excluding known failures.' + describe(evidence),
        'Confirm the same inputs, settings and permissions. Coalesce only concurrent, interchangeable reads within one tenant. Never replay side effects.',
        evidence);
    }
    if (failed.length || h.retries >= 3) {
      const evidence = failed.length ? observed(failed, new Map()) : undefined;
      suggest('retries', 'Bound retry costs',
        failed.length ? failed.length + ' of ' + n + ' requests failed.' + describe(evidence) + ' Failures alone do not establish retries.'
          : 'This call allows up to ' + h.retries + ' retries.',
        'Check for overlapping SDK and application retries. Retry transient failures with backoff, a deadline and a shared attempt limit.', evidence);
    }
    if (text && (h.steps > 1 || (tools && h.inLoop))) {
      const evidence = sampled.length ? observed(sampled, rates) : undefined;
      suggest('agent_loops', 'Limit agent turns',
        (h.steps > 1 ? 'The configured step limit is ' + h.steps + '.' : 'This loop can make repeated tool calls.') +
        (evidence ? ' The log contains ' + sampled.length + ' calls here.' + describe(evidence) + ' Count turns per task before cutting any.' : ''),
        'Stop on repeated tool arguments or unchanged results. Set a per-task token and turn budget and measure completion rates.', evidence);
    }
    if (text && (cache.length >= 2 || (h.prefixChars && !features.includes('prompt_caching')))) {
      let detail = 'The static system or developer prefix spans ' + h.prefixChars + ' characters.';
      let scenario;
      if (cache.length >= 2) {
        const candidates = cache.slice(1);
        const tokens = candidates.length * 1024;
        detail = cache.length + ' requests had at least 2,048 ordinary input tokens and zero recorded cache reads.' +
          ' If they shared a 1,024-token prefix and every later call hit the cache, ' + number(tokens) + ' sample tokens would move to the read rate';
        scenario = { tokens };
        const amount = candidates.reduce((sum, r) => {
          const list = rates.get(priceKey(r));
          return list?.input > list?.cache_read && list.cache_read != null
            ? sum + 1024 * (list.input - list.cache_read) / 1e6 : NaN;
        }, 0);
        if (Number.isFinite(amount)) {
          scenario.sampleUsd = amount;
          scenario.basis = 'list';
          detail += ' (' + usd(amount) + ' less at list rates before write costs)';
        }
        detail += '.';
      }
      suggest('prompt_caching', 'Check reusable prompt prefixes', detail,
        'Keep stable instructions and tool definitions first without changing message roles. Verify prefix matches, hit rates, retention and write charges.',
        cache.length >= 2 ? observed(cache, rates) : undefined, scenario);
    }
    function trim(records, threshold, field, name) {
      let tokens = 0, amount = 0;
      for (const r of records) {
        // Keep cache reads and writes unchanged in the input example.
        const excess = Math.max(0, r[field] - threshold);
        if (!excess) continue;
        tokens += excess;
        amount += excess * (rates.get(priceKey(r))?.[field] ?? NaN) / 1e6;
      }
      if (!tokens) return {};
      const scenario = { tokens };
      let detail = ' Trimming ' + name + ' to ' + number(threshold) + ' per call would remove ' + number(tokens) + ' sample tokens';
      if (Number.isFinite(amount)) {
        scenario.sampleUsd = amount;
        scenario.basis = 'list';
        detail += ' (' + usd(amount) + ' at list rates)';
      }
      return { detail: detail + '.', scenario };
    }
    if (text && (long.length || h.history)) {
      const example = trim(long, 16000, 'input', 'ordinary input');
      suggest('long_context', 'Review long inputs',
        long.length ? 'The largest sampled input contained ' + number(maxInput) + ' tokens including cached tokens.' + (example.detail ?? '')
          : 'This call passes a history variable. Check whether it grows with each turn.',
        'Measure input by turn. Keep instructions, recent messages and tool pairs. Check answer quality and include any summarization costs.',
        long.length ? observed(long, rates) : undefined, example.scenario);
    }
    if (h.inLoop && !tools && !features.includes('streaming') && !features.includes('dynamic_options')) suggest('batching', 'Check for independent calls',
      'A model call appears inside a loop without a visible streaming option.',
      'If each item is independent and can wait, test a batch endpoint. Compare actual rates, completion time and partial failures.');
    if (text && (large.length || h.outputLimit >= 4096)) {
      const example = trim(large, 2048, 'output', 'output');
      suggest('output', 'Check answer length',
        large.length ? 'The largest sampled response used ' + number(maxOutput) + ' output tokens.' + (example.detail ?? '')
          : 'The output limit is ' + h.outputLimit + ' tokens. Only generated tokens contribute to token usage.',
        'Measure successful response lengths by task. Test a concise format and a lower cap, checking truncation, reasoning and tool completion.',
        large.length ? observed(large, rates) : undefined, example.scenario);
    }
    if (text && model && !tools && !features.includes('vision') && !features.includes('reasoning') && !failed.length &&
        ((h.outputLimit > 0 && h.outputLimit <= 128) || (n >= 5 && n === sampled.length && maxOutput > 0 && maxOutput <= 128 && maxInput <= 2048)))
      suggest('model_selection', 'Benchmark a smaller model',
        h.outputLimit <= 128 ? 'This call caps output at ' + h.outputLimit + ' tokens.'
          : 'All ' + n + ' sampled requests used at most 2,048 input and 128 output tokens.',
        'Short answers can still require complex reasoning. Compare task accuracy and latency on labeled examples before considering a different model.');
  }
  return findings;
}
