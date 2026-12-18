import { readdir, lstat, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const ignored = /^(?:node_modules|vendor|dist|build|coverage|out|target|venv|env|__pycache__|__tests__|tests?|specs?|docs?|examples?|fixtures?|samples?|mocks?|generated|site-packages)$/i;
const sources = /\.(?:[mc]?[jt]sx?|py)$/i;
const sdkNames = new Set(['openai', 'anthropic', 'google-genai', 'google-generativeai', '@anthropic-ai/sdk',
  '@google/genai', '@google/generative-ai', '@ai-sdk/openai', '@ai-sdk/anthropic', '@ai-sdk/google', 'ai']);
const literal = s => /^['"`]/.test(s) ? s.slice(1, -1) : undefined;

// Preserve strings as single tokens. A prompt or comment that looks like code
// should never count as a call. No imports, eval or project commands.
function tokenize(source, python) {
  const t = [], lines = [], ends = [], stack = [];
  const token = python ? /#[^\n]*|"""|'''|[\w$]+|\S/g : /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\w$]+|\S/g;
  let line = 1, last = 0, match;
  while ((match = token.exec(source))) {
    let word = match[0];
    if (word.startsWith(python ? '#' : '//') || word.startsWith('/*')) continue;
    while (last < match.index) if (source[last++] === '\n') line++;
    if (/^['"`]/.test(word)) {
      let j = token.lastIndex;
      while (j < source.length && !source.startsWith(word, j)) j += source[j] === '\\' ? 2 : 1;
      token.lastIndex = j + word.length;
      word = source.slice(match.index, token.lastIndex);
    }
    if (/^[({\[]$/.test(word)) stack.push(t.length);
    if (/^[)}\]]$/.test(word) && stack.length) {
      const open = stack.pop();
      ends[open] = t.length;
      ends[t.length] = open;
    }
    t.push(word);
    lines.push(line);
  }
  return { t, lines, ends };
}

// Only expose plausible model IDs. Never return source snippets, credentials,
// full URLs, or evaluated expressions in the inventory.
export function modelId(value) {
  if (!value || !/^\w[\w./:-]{0,149}$/.test(value) || value.includes('//')) return null;
  if (/^(?:sk-|ci_live_|ci_test_|AIza|gh[pousr]_|AKIA|eyJ)|[a-zA-Z0-9]{32}/.test(value)) return null;
  return value;
}

function route(value) {
  let host;
  try { host = new URL(value).hostname; } catch { return 'unknown'; }
  return new Map([
    ['api.openai.com', 'openai'], ['api.anthropic.com', 'anthropic'],
    ['generativelanguage.googleapis.com', 'google'], ['openrouter.ai', 'openrouter'],
    ['api.cheaperinference.com', 'cheaper-inference'], ['cheaperinference.com', 'cheaper-inference'],
  ]).get(host) || 'unknown';
}

function features(t, fields, start, end, method) {
  const found = new Set();
  const has = (...keys) => keys.some(k => fields.has(k) && !['false', 'False', 'null', 'None'].includes(t[fields.get(k)]));
  if (/stream/i.test(method) || has('stream')) found.add('streaming');
  if (has('tools', 'tool_choice', 'functions', 'function_call')) found.add('tools');
  if (has('tools') && !['[', '{'].includes(t[fields.get('tools')])) found.add('dynamic_tools');
  if (has('service_tier', 'serviceTier', 'zdr', 'region', 'extra_body')) found.add('pricing_options');
  if (fields.has('...') || (!fields.size && start + 1 < end)) found.add('dynamic_options');
  if (has('reasoning', 'reasoning_effort', 'thinking', 'thinkingConfig')) found.add('reasoning');
  if (has('previous_response_id')) found.add('previous_response_id');
  if (has('output_schema', 'response_schema', 'responseSchema') || /parse|Object$/.test(method)) found.add('json_schema');
  for (let j = start; j < end; j++) {
    const key = literal(t[j]) ?? t[j];
    if (t[j - 1] === '.' && t[j - 2] === 'tools' && /^(?:webSearch(?:Preview)?|fileSearch|codeInterpreter|imageGeneration)$/.test(key)) {
      found.add('hosted_tools');
    }
    if (t[j + 1] !== ':' && t[j + 1] !== '=') continue;
    const type = key === 'type' && literal(t[j + 2]);
    if (/^(?:web_search(?:_preview)?|web_fetch|file_search|code_interpreter|code_execution|image_generation|computer(?:_use)?(?:_preview)?|mcp|tool_search)(?:[_-]\d[\d-]*)?$/.test(type)) {
      found.add('tools');
      found.add('hosted_tools');
    }
    if (type === 'json_schema' || type === 'json_object') found.add(type);
    if (['image', 'image_url', 'input_image'].includes(type) || key === 'image_url') found.add('vision');
    if (key === 'cache_control') found.add('prompt_caching');
  }
  if (has('response_format') && !found.has('json_object')) found.add('json_schema');
  return [...found].sort();
}

function inspect(source, path, sdks, calls) {
  const python = path.endsWith('.py');
  const { t, lines, ends } = tokenize(source, python);
  const imports = new Set(), constants = new Map(), clients = new Map(), models = new Map();
  const anthropic = python ? 'anthropic' : '@anthropic-ai/sdk';
  const google = python ? 'google-genai' : '@google/genai';
  const legacyGoogle = python ? 'google-generativeai' : '@google/generative-ai';

  // Limit lookup to a simple, complete literal or identifier.
  function value(i) {
    if (t[i] == null || (lines[i] === lines[i + 1] && !/^[,;)}\]]$/.test(t[i + 1]))) return;
    return literal(t[i]) ?? constants.get(t[i]);
  }
  function fields(open) {
    if (t[open] === '(' && t[open + 1] === '{') open++;
    const result = new Map();
    for (let j = open + 1; j < ends[open]; j++) {
      if (ends[j] > j) { j = ends[j]; continue; }
      if (j !== open + 1 && t[j - 1] !== ',') continue;
      const key = literal(t[j]) ?? t[j];
      if ((key === '.' && t[j + 1] === '.' && t[j + 2] === '.') || (key === '*' && t[j + 1] === '*')) result.set('...', j);
      else if ([':', '='].includes(t[j + 1])) result.set(key, j + 2);
      else if (!python && [',', '}'].includes(t[j + 1])) result.set(key, j);
    }
    return result;
  }

  for (let i = 0; i < t.length; i++) {
    if (['from', 'import', 'require'].includes(t[i])) {
      const j = t[i + 1] === '(' ? i + 2 : i + 1;
      let name = literal(t[j]) ?? (python ? t[j] : undefined);
      if (python && name === 'google' && ['genai', 'generativeai'].includes(t[j + 2])) name = 'google-' + t[j + 2];
      if (sdkNames.has(name)) { imports.add(name); sdks.add(name); }
    }
    if (t[i] === '=' && /^\w+$/.test(t[i - 1]) && t[i + 1] !== '=' &&
        (!python || lines[i - 2] !== lines[i] || t[i - 2] === ';')) {
      const key = t[i - 1];
      constants.set(key, constants.has(key) ? undefined : value(i + 1));
      const alias = clients.get(t[i + 1]);
      if (alias && (lines[i + 1] !== lines[i + 2] || t[i + 2] === ';')) clients.set(key, alias);
      else clients.delete(key);
    }
    if (t[i] !== '(' || !ends[i]) continue;
    const method = t[i - 1];
    let first = i - 1;
    while (t[first - 1] === '.' && /^[\w$]+$/.test(t[first - 2])) first -= 2;
    const assign = first - (t[first - 1] === 'new' ? 2 : 1);
    const dest = t[assign] === '=' ? t[assign - 1] : undefined;
    const chain = t.slice(first, i).join('');
    const name = ['this', 'self'].includes(t[first]) ? t[first + 2] : t[first];
    const client = clients.get(name) ?? (t[first - 1] === '.' ? clients.get(first - 2) : undefined);
    let endpoint, sdk, provider, customBase = false, model, args = i;

    if (/^(?:Async)?(?:AzureOpenAI|OpenAI|Anthropic)$|^create(?:OpenAI|Anthropic|GoogleGenerativeAI)$|^GoogleGen(?:erative)?AI$/.test(method)
        || /(?:^|\.)genai\.Client$/.test(chain)) {
      provider = /Anthropic/.test(method) ? 'anthropic' : /OpenAI/.test(method) ? 'openai' : 'google';
      sdk = method.startsWith('create') ? '@ai-sdk/' + provider
        : provider === 'google' ? google : provider === 'anthropic' ? anthropic : 'openai';
      const options = fields(i);
      if (method === 'GoogleGenerativeAI') sdk = legacyGoogle;
      const base = options.get('baseURL') ?? options.get('base_url') ?? options.get('azure_endpoint');
      const opaqueConfig = !python && !['{', ')'].includes(t[i + 1]) && method !== 'GoogleGenerativeAI';
      customBase = base !== undefined || method.includes('Azure') || opaqueConfig || options.has('...');
      if (customBase) provider = route(value(base));
      const meta = { provider, sdk, customBase };
      if (dest) clients.set(dest, meta);
      clients.set(ends[i], meta);
      sdks.add(sdk);
      continue;
    }

    if (method === 'GenerativeModel' || method === 'getGenerativeModel') {
      const key = fields(i).get('model') ?? fields(i).get('model_name') ?? i + 1;
      const meta = { sdk: legacyGoogle, provider: 'google', model: modelId(value(key)), customBase: false };
      if (dest) clients.set(dest, meta);
      clients.set(ends[i], meta);
      sdks.add(legacyGoogle);
      continue;
    }

    const selector = /^(openai|anthropic|google)(?:\.(chat|responses))?$/.exec(chain);
    if (client?.sdk.startsWith('@ai-sdk/') || (selector && imports.has('@ai-sdk/' + selector[1]))) {
      const family = client?.sdk.split('/')[1] ?? selector[1];
      const meta = client ?? { sdk: '@ai-sdk/' + family, provider: family, customBase: false };
      const entry = { ...meta, model: modelId(value(i + 1)),
        endpoint: family === 'anthropic' ? 'messages' : family === 'google' ? 'generateContent'
          : ['chat', 'responses'].includes(method) ? method : 'unknown' };
      if (dest) models.set(dest, entry);
      continue;
    }
    if (/^(?:stream|generate)(?:Text|Object)$/.test(method)) {
      const at = fields(i).get('model');
      const name = t[at], kind = t[at + 1] === '.' ? t[at + 2] : '';
      const meta = models.get(name) ?? clients.get(name);
      if (meta) ({ provider, sdk, customBase, endpoint, model } = meta);
      else if (imports.has('@ai-sdk/' + name)) {
        provider = name;
        sdk = '@ai-sdk/' + name;
      } else if (imports.has('ai')) {
        provider = 'unknown';
        sdk = 'ai';
        model = modelId(value(at));
      } else continue;
      endpoint ??= sdk.endsWith('/anthropic') ? 'messages' : sdk.endsWith('/google') ? 'generateContent'
        : ['chat', 'responses'].includes(kind) ? kind : 'unknown';
      const selectorOpen = at + (kind ? 3 : 1);
      if (model === undefined && t[selectorOpen] === '(') model = modelId(value(selectorOpen + 1));
    } else if (['fetch', 'post', 'request'].includes(method)) {
      const url = value(i + 1) ?? value(fields(i).get('url'));
      if (!url) continue;
      const match = /\/(chat\/completions|responses|messages|embeddings|completions)(?:[/?#]|$)/.exec(url);
      const gemini = /\/models\/([\w.-]+):(?:streamG|g)enerateContent/.exec(url);
      if (!match && !gemini) continue;
      provider = route(url);
      if (provider === 'unknown' && !url.includes('/v1/')) continue;
      endpoint = gemini ? 'generateContent' : match[1] === 'chat/completions' ? 'chat'
        : match[1] === 'completions' ? 'unknown' : match[1];
      sdk = 'http';
      customBase = !['openai', 'anthropic', 'google'].includes(provider);
      if (gemini) model = modelId(gemini[1]);
      for (let j = i + 1; j < ends[i]; j++) {
        if (t[j] === '{' && fields(j).has('model')) { args = j; break; }
      }
    } else {
      if (/(?:^|\.)chat\.completions\.(create|parse|stream)$/.test(chain)) endpoint = 'chat';
      else if (/(?:^|\.)responses\.(create|parse|stream)$/.test(chain)) endpoint = 'responses';
      else if (/(?:^|\.)embeddings\.create$/.test(chain)) endpoint = 'embeddings';
      else if (/(?:^|\.)messages\.(create|stream)$/.test(chain) &&
               (client || imports.has(anthropic) || /anthropic|claude/i.test(chain) || fields(i).has('model'))) endpoint = 'messages';
      else if (/^generate(?:_content(?:_stream)?|Content(?:Stream)?)$/.test(method)) endpoint = 'generateContent';
      else continue;
      provider = endpoint === 'messages' ? 'anthropic' : endpoint === 'generateContent' ? 'google' : 'openai';
      sdk = provider === 'anthropic' ? anthropic : provider === 'google' ? google : 'openai';
      if (client) ({ provider, sdk, customBase, model } = client);
      else if (!imports.has(name) || name !== provider) provider = 'unknown';
    }
    const params = fields(args);
    if (model === undefined) model = modelId(value(params.get('model')));
    sdks.add(sdk);
    calls.push({ path, line: lines[i], sdk, provider, model, endpoint, customBase,
      features: features(t, params, args, ends[args], method) });
  }
}

export async function scan(root) {
  if (!(await lstat(root)).isDirectory()) throw new Error('Choose a project directory, not a symlink.');
  const calls = [], sdks = new Set(), warnings = [];
  let files = 0, bytes = 0, skipped = 0;
  async function walk(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (error) {
      if (dir === root) throw error;
      skipped++;
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = entry.name;
      if (name.startsWith('.') || entry.isSymbolicLink()) continue;
      const file = join(dir, name);
      if (entry.isDirectory()) {
        if (!ignored.test(name)) await walk(file);
        continue;
      }
      if (!entry.isFile() || /(?:^|[.-])(?:spec|test|min|generated|d)\.|^test_|_test\.py$|^(?:secrets?|credentials?)\./i.test(name)) continue;
      const manifest = /^(?:package\.json|requirements\.txt|pyproject\.toml)$/.test(name);
      if (!manifest && !sources.test(name)) continue;
      let source;
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.size > 1024 * 1024 || bytes + info.size > 64 * 1024 * 1024) { skipped++; continue; }
        bytes += info.size;
        source = await readFile(file, 'utf8');
      } catch { skipped++; continue; }
      if (manifest) {
        for (const sdk of sdkNames) {
          if (name === 'package.json' ? source.includes('"' + sdk + '"')
            : ['openai', 'anthropic', 'google-genai', 'google-generativeai'].includes(sdk) &&
              new RegExp('(?:^|[\\s"\'])' + sdk + '(?=[\\s"\'\\[<>=~!]|$)', 'm').test(source)) sdks.add(sdk);
        }
      } else {
        files++;
        if (/ai|anthropic|claude|generat|stream|completions|responses|messages|embeddings|fetch|post/i.test(source)) {
          inspect(source, relative(root, file), sdks, calls);
        }
      }
    }
  }
  await walk(root);
  if (skipped) warnings.push(`Skipped ${skipped} unreadable or oversized files or directories (1 MiB per file, 64 MiB total).`);
  return { calls, sdks: [...sdks].sort(), warnings, files };
}
