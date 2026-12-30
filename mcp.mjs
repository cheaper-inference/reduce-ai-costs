// Read-only stdio MCP bridge. Only the operator chooses files and network mode.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const execute = promisify(execFile);
const entry = fileURLToPath(new URL('./bin.mjs', import.meta.url));
const modern = '2026-07-28';
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const serverInfo = { name: 'reduce-ai-costs', version: '1.4.0' };
const capabilities = { tools: {} };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkedPath(value, directory) {
  if (!value || value === '-') throw new Error();
  const path = resolve(value);
  const info = lstatSync(path);
  if (directory ? !info.isDirectory() : !info.isFile() || info.size > 16 * 1024 * 1024) throw new Error();
  return realpathSync(path);
}

function launch() {
  const { values } = parseArgs({ options: {
    root: { type: 'string' }, usage: { type: 'string' }, catalog: { type: 'string' },
    'scan-only': { type: 'boolean' },
  } });
  const root = checkedPath(values.root, true);
  if (values['scan-only'] && (values.usage !== undefined || values.catalog !== undefined)) throw new Error();
  const files = ['usage', 'catalog'].filter(k => values[k] !== undefined)
    .map(k => [k, checkedPath(values[k], false)]);
  return {
    online: !values['scan-only'] && values.catalog === undefined,
    args() {
      // Recheck the pinned paths before each audit, including symlink replacements.
      if (checkedPath(root, true) !== root) throw new Error();
      const args = [entry, '--root', root, '--json', values['scan-only'] ? '--scan-only' : '--no-discover'];
      for (const [key, path] of files) {
        if (checkedPath(path, false) !== path) throw new Error();
        args.push('--' + key, path);
      }
      return args;
    },
  };
}

let config;
try { config = launch(); }
catch {
  console.error('Use node mcp.mjs --root DIR [--scan-only | --catalog FILE --usage FILE]. Choose existing, non-symlink inputs up to 16 MiB per file.');
  process.exit(1);
}

const tool = {
  name: 'analyze_ai_costs',
  description: 'Audit the configured application for model usage and compatible savings. ' +
    (config.online ? 'Downloads public prices and identifies eligible benchmark options without uploading project data or running inference.' : 'Runs offline.'),
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: config.online },
};

// Expose just audit metadata. Omit all source paths, raw errors and prompts.
function summarize(report) {
  const call = c => ({
    sdk: c.sdk, provider: c.provider, model: c.model, endpoint: c.endpoint, features: c.features,
    endpointSupported: c.endpointSupported, featureSupport: c.featureSupport, keepSdk: c.keepSdk,
  });
  const rows = report.rows?.slice(0, 25).map(r => ({
    model: r.model, catalogId: r.catalogId, provider: r.provider, endpoint: r.endpoint, issues: r.issues, basis: r.basis, priceOnly: r.priceOnly,
    list: r.list, quote: r.quote, threshold: r.threshold, hasUsage: r.hasUsage,
    current: r.current, estimated: r.estimated, savings: r.savings, patchable: r.patchable, attribution: r.attribution,
    callCount: r.calls.length, calls: r.calls.slice(0, 3).map(call),
  }));
  const out = {
    files: report.files, sdks: report.sdks, source: report.source, days: report.days,
    sampleOnly: report.sampleOnly, coverage: report.coverage,
    insights: report.insights?.slice(0, 12).map(({ category, title, detail, action, model }) =>
      ({ category, title, detail, action, model })),
    totals: report.totals, patchableSavingsUsd: report.plan?.savings, benchmark: report.benchmark, warningCount: report.warnings.length, rowCount: report.rows?.length,
    rows, callCount: report.calls?.length, calls: report.calls?.slice(0, 50).map(call),
    truncated: report.insights?.length > 12 || (report.rows ? report.rows.length > 25 || report.rows.some(r => r.calls.length > 3)
      : report.calls.length > 50),
  };
  const text = JSON.stringify(out);
  if (Buffer.byteLength(text) <= 48 * 1024) return text;
  return JSON.stringify({ files: out.files, totals: out.totals, source: out.source,
    days: out.days, sampleOnly: out.sampleOnly, coverage: out.coverage, benchmark: out.benchmark, truncated: true });
}

async function analyze() {
  try {
    const { stdout } = await execute(process.execPath, config.args(), {
      timeout: 35000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    });
    return { content: [{ type: 'text', text: summarize(JSON.parse(stdout)) }] };
  } catch {
    return { isError: true, content: [{ type: 'text', text:
      'Audit failed. Check configured inputs, catalog availability and project size with the local CLI.' }] };
  }
}

function error(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

let initialized = false;
async function handle(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return error(null, -32700, 'Parse error'); }
  if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
    return error(null, -32600, 'Invalid Request');
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // Notifications never produce replies or launch scans.
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid ID');
  if (!object(params)) return error(id, -32602, 'Invalid parameters');
  const version = params._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (version !== undefined && version !== modern)
    return error(id, -32022, 'Unsupported protocol version', { supported: [modern], requested: typeof version === 'string' ? version.slice(0, 32) : 'invalid' });
  const reply = result => ({ jsonrpc: '2.0', id, result: version === modern ? {
    resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo }, ...result,
  } : result });
  if (method === 'server/discover') return reply({ supportedVersions: [modern], capabilities });
  if (method === 'initialize') {
    initialized = true;
    const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0];
    return reply({ protocolVersion, serverInfo, capabilities });
  }
  if (method === 'ping') return reply({});
  if (!initialized && version !== modern) return error(id, -32002, 'Initialize first');
  if (method === 'tools/list') return reply({ tools: [tool] });
  if (method !== 'tools/call') return error(id, -32601, 'Method not found');
  const args = params.arguments === undefined ? {} : params.arguments;
  if (params.name !== tool.name || !object(args) || Object.keys(args).length ||
      Object.keys(params).some(k => !['name', 'arguments', '_meta'].includes(k)))
    return error(id, -32602, 'Only analyze_ai_costs with empty arguments is available');
  return reply(await analyze());
}

// Process one request at a time. Discard oversized frames until the next newline.
let pending = '', oversized = false;
for await (const chunk of process.stdin.setEncoding('utf8')) {
  const parts = chunk.split('\n');
  for (const [i, part] of parts.entries()) {
    if (!oversized) {
      pending += part;
      if (Buffer.byteLength(pending) > 64 * 1024) { oversized = true; pending = ''; }
    }
    if (i === parts.length - 1) continue;
    const response = oversized ? error(null, -32600, 'Request too large') : await handle(pending);
    if (response && !process.stdout.write(JSON.stringify(response) + '\n')) await once(process.stdout, 'drain');
    pending = '';
    oversized = false;
  }
}
