// The scanner and patch planner use the same template. A switch is only
// recognized when the entire generated block matches, including both URLs,
// the original native constructor and the dedicated-key checks.
const apiOrigin = new URL('https://api.cheaperinference.com').origin;

export function replacement(python, name, sdk, before, options) {
  const anthropic = sdk.endsWith('Anthropic');
  const url = anthropic ? apiOrigin : new URL('/v1', apiOrigin).href;
  const original = anthropic ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
  if (python) return [
    'import os as _ci_os',
    'if _ci_os.environ.get("CHEAPER_INFERENCE_ENABLED") == "1":',
    '    if (not _ci_os.environ.get("CHEAPER_INFERENCE_API_KEY", "").strip() or',
    '            _ci_os.environ["CHEAPER_INFERENCE_API_KEY"] == _ci_os.environ.get("' + original + '")):',
    '        raise RuntimeError("Set a dedicated CHEAPER_INFERENCE_API_KEY")',
    ...(anthropic ? ['    if _ci_os.environ.get("ANTHROPIC_AUTH_TOKEN"):',
      '        raise RuntimeError("Isolate the canary from ANTHROPIC_AUTH_TOKEN")'] : []),
    '    ' + name + ' = ' + sdk + '(',
    '        base_url="' + url + '", api_key=_ci_os.environ["CHEAPER_INFERENCE_API_KEY"]',
    '    )',
    'else:',
    '    ' + before,
  ];
  return [
    'const ' + name + ' = (() => {',
    '  if (process.env.CHEAPER_INFERENCE_ENABLED !== "1") return new ' + sdk + '(' + options + ');',
    '  const key = process.env.CHEAPER_INFERENCE_API_KEY;',
    '  if (!key?.trim() || key === process.env.' + original + ') {',
    '    throw new Error("Set a dedicated CHEAPER_INFERENCE_API_KEY");',
    '  }',
    ...(anthropic ? ['  if (process.env.ANTHROPIC_AUTH_TOKEN) {',
      '    throw new Error("Isolate the canary from ANTHROPIC_AUTH_TOKEN");', '  }'] : []),
    '  return new ' + sdk + '({ baseURL: "' + url + '", apiKey: key });',
    '})();',
  ];
}

// Recognize only the native SDK's own environment variable. Never copy an
// arbitrary constructor argument (which could be a literal key) into a diff.
export function nativeOptions(python, provider, options, imports) {
  if (!options.trim()) return true;
  const key = provider.toUpperCase() + '_API_KEY';
  if (python) {
    if (!imports.some(line => /^import os\s*$/.test(line))) return false;
    const env = /^\s*api_key\s*=\s*os\.environ\[\s*(["'])([A-Z_]+)\1\s*\]\s*,?\s*$/.exec(options)
      ?? /^\s*api_key\s*=\s*os\.(?:getenv|environ\.get)\(\s*(["'])([A-Z_]+)\1\s*\)\s*,?\s*$/.exec(options);
    return env?.[2] === key;
  }
  const env = /^\s*\{\s*apiKey\s*:\s*process\.env\.([A-Z_]+)\s*,?\s*\}\s*,?\s*$/.exec(options);
  return env?.[1] === key;
}

export function readSwitch(lines, at, python) {
  let name, sdk, options, before;
  if (python) {
    if (lines[at] !== 'import os as _ci_os') return;
    const fallback = [at + 9, at + 11].find(i => lines[i - 1] === 'else:');
    const match = /^    (([a-zA-Z_]\w*)\s*=\s*((?:Async)?(?:OpenAI|Anthropic))\((.*)\)\s*)$/.exec(lines[fallback]);
    if (!match) return;
    [, before, name, sdk, options] = match;
  } else {
    const declaration = /^const ([a-zA-Z_]\w*) = \(\(\) => \{$/.exec(lines[at]);
    if (!declaration) return;
    const match = /^  if \(process\.env\.CHEAPER_INFERENCE_ENABLED !== "1"\) return new (OpenAI|Anthropic)\((.*)\);$/.exec(lines[at + 1]);
    if (!match) return;
    name = declaration[1];
    [, sdk, options] = match;
  }
  const provider = sdk.endsWith('Anthropic') ? 'anthropic' : 'openai';
  if (!nativeOptions(python, provider, options, python ? lines.slice(0, at) : [])) return;
  const block = replacement(python, name, sdk, before, options);
  if (!block.every((line, i) => line === lines[at + i])) return;
  return { name, provider, length: block.length };
}
