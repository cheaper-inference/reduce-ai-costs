import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { scan } from '../skills/reduce-ai-costs/scripts/scan.mjs';

async function project(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'reduce-costs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), body);
  }
  return dir;
}

test('tracks individual calls, fixed IDs, dynamic models and features without copying source', async t => {
  const dir = await project(t, {
    'app.py': `from openai import AsyncOpenAI
client = AsyncOpenAI(api_key="sk-test-supersecret")
MODEL = 'gpt-4.1'
# client.responses.create(model='fake')
prompt = """client.responses.create(model='fake')"""
await client.chat.completions.create(
    model=MODEL, tools=[{"type":"function"}], stream=True, messages=[],
    response_format={"type": "json_object"})
await client.responses.create(model=cfg.model, stream=False,
    input=[{"type":"input_image"}], reasoning={"effort":"high"},
    previous_response_id="private")
`,
    'src/ai.ts': `import Anthropic from "@anthropic-ai/sdk";
// client.messages.create({ model: "fake" })
const client = new Anthropic()
client.messages.stream({ model: 'claude-sonnet-4-5', messages: [
  {role: 'user', content: [{type: "text", text:"tools: fake", cache_control: {type:"ephemeral"}}]}
] })`,
  });
  const result = await scan(dir);
  assert.equal(result.files, 2);
  assert.deepEqual(result.sdks, ['@anthropic-ai/sdk', 'openai']);
  assert.deepEqual(result.calls, [
    { path: 'app.py', line: 6, sdk: 'openai', provider: 'openai', endpoint: 'chat', model: 'gpt-4.1',
      customBase: false, features: ['json_object', 'streaming', 'tools'] },
    { path: 'app.py', line: 9, sdk: 'openai', provider: 'openai', endpoint: 'responses', model: null,
      customBase: false, features: ['previous_response_id', 'reasoning', 'vision'] },
    { path: 'src/ai.ts', line: 4, sdk: '@anthropic-ai/sdk', provider: 'anthropic', endpoint: 'messages',
      model: 'claude-sonnet-4-5', customBase: false, features: ['prompt_caching', 'streaming'] },
  ]);
});

test('distinguishes existing Cheaper Inference routes, custom bases and HTTP calls', async t => {
  const dir = await project(t, { 'api.mjs': `
const url = 'https://api.cheaperinference.com/v1';
const ci = new OpenAI({baseURL:url});
const gateway = new OpenAI({baseURL:process.env.BASE_URL});
ci.responses.create({model:'gpt-5'});
gateway.chat.completions.create({model:'gpt-5'});
fetch("https://openrouter.ai/api/v1/chat/completions", {
  method:'POST', body:JSON.stringify({ model: 'openai/gpt-5', stream: true })
});
new OpenAI({baseURL:'https://api.cheaperinference.com.evil.test'}).responses.create({model:'gpt-5'});
`,
  'rest.py': `requests.post("https://api.openai.com/v1/chat/completions",
    json={"model":"gpt-4o","tools": TOOLS}, headers=headers)` });
  const { calls } = await scan(dir);
  assert.deepEqual(calls.map(c => [c.sdk, c.provider, c.customBase]), [
    ['openai', 'cheaper-inference', true], ['openai', 'unknown', true],
    ['http', 'openrouter', true], ['openai', 'unknown', true], ['http', 'openai', false],
  ]);
  assert.deepEqual(calls[2].features, ['streaming']);
  assert.equal(calls[2].model, 'openai/gpt-5');
  assert.deepEqual(calls[4].features, ['dynamic_tools', 'tools']);
});

test('handles Google GenAI and Vercel model selectors and bound model variables', async t => {
  const dir = await project(t, { 'app.ts': `
import { GoogleGenAI } from '@google/genai'
import { streamText, generateText } from 'ai'
import { openai } from '@ai-sdk/openai'
import { anthropic } from '@ai-sdk/anthropic'
const ai = new GoogleGenAI({apiKey: API_KEY})
ai.models.generateContentStream({model:"gemini-2.5-pro", contents:"ok"})
const model = anthropic('claude-3')
streamText({model, tools})
generateText({model: openai.chat('gpt-4o')})
generateText({model: openai('gpt-5')})
` });
  const { calls } = await scan(dir);
  assert.deepEqual(calls.map(c => [c.sdk, c.model, c.endpoint, c.features]), [
    ['@google/genai', 'gemini-2.5-pro', 'generateContent', ['streaming']],
    ['@ai-sdk/anthropic', 'claude-3', 'messages', ['dynamic_tools', 'streaming', 'tools']],
    ['@ai-sdk/openai', 'gpt-4o', 'chat', []],
    ['@ai-sdk/openai', 'gpt-5', 'unknown', []],
  ]);
});

test('ignores dependency, test and secret paths, oversize files, symlinks and model-like credentials', async t => {
  const ignored = 'client.responses.create({model: "should-be-ignored"})';
  const dir = await project(t, {
    'tests/main.js': ignored, 'node_modules/mod/index.ts': ignored, 'app.test.ts': ignored,
    'examples/app.py': ignored, '.config/service.ts': ignored, '.env': ignored, 'dist/a.js': ignored,
    'huge.js': ignored + ' '.repeat(1024 * 1024), 'secrets.py': ignored,
    'main.js': `throw Error('This file must never run')
client.responses.create({ model:'sk-test-secret' })
client.chat.completions.create({ model:'gpt-' + version })`,
    'requirements.txt': 'anthropic>=1.0', 'package.json': '{"dependencies":{"@ai-sdk/openai":"latest"}}',
  });
  await symlink(join(dir, 'tests/main.js'), join(dir, 'link.js'));
  await symlink(join(dir, 'tests'), join(dir, 'src'));
  const result = await scan(dir);
  assert.equal(result.files, 1);
  assert.deepEqual(result.calls.map(c => c.model), [null, null]);
  assert.deepEqual(result.sdks, ['@ai-sdk/openai', 'anthropic', 'openai']);
  assert.equal(result.warnings.length, 1);
});

test('distinguishes hosted tools from functions, and flags unresolved request options', async t => {
  const dir = await project(t, {
    'a.ts': `import {generateText} from "ai";
generateText({model: "openai/gpt-5", ...settings})
client.responses.create({ model:"gpt-5", tools: [{ type: "web_search_preview" }] })
client.responses.create({ model:"gpt-5", tools: [{ type: "function", name:"web_search" }] })
client.chat.completions.create(params)`,
    'b.py': `model = "gpt-5"
client.responses.create(model=model, tools=[{"type":"file_search"}])
client.responses.create(model=model, **options)
anthropic.messages.create(model="claude-sonnet-4", tools=[{"type":"web_search_20250305"}])`,
  });
  const { calls } = await scan(dir);
  assert.deepEqual(calls.map(c => [c.model, c.features]), [
    ['openai/gpt-5', ['dynamic_options']], ['gpt-5', ['hosted_tools', 'tools']],
    ['gpt-5', ['tools']], [null, ['dynamic_options']], ['gpt-5', ['hosted_tools', 'tools']],
    ['gpt-5', ['dynamic_options']], ['claude-sonnet-4', ['hosted_tools', 'tools']],
  ]);
});

test('recognizes old Google model bindings and class fields with a custom base', async t => {
  const dir = await project(t, {
    'google.py': `import google.generativeai as genai
model = genai.GenerativeModel("gemini-1.5-flash")
model.generate_content(prompt)
self.oai = OpenAI(base_url="https://api.cheaperinference.com/v1")
self.oai.responses.create(model="gpt-4o")`,
  });
  const { calls } = await scan(dir);
  assert.deepEqual(calls.map(c => [c.provider, c.model]), [
    ['google', 'gemini-1.5-flash'], ['cheaper-inference', 'gpt-4o'],
  ]);
});

test('keeps aliased routes and leaves unknown clients, tool lists and pricing options for review', async t => {
  const dir = await project(t, { 'client.js': `
const ci = new OpenAI({baseURL:'https://api.cheaperinference.com/v1'});
const alias = ci;
alias.responses.create({model:'gpt-5'});
external.responses.create({model:'gpt-5'});
const provider = new OpenAI();
const tools = [{type:'file_search'}];
provider.responses.create({model:'gpt-5', tools});
provider.responses.create({model:'gpt-5', service_tier:'flex'});
` });
  const { calls } = await scan(dir);
  assert.equal(calls[0].provider, 'cheaper-inference');
  assert.equal(calls[1].provider, 'unknown');
  assert.deepEqual(calls[2].features, ['dynamic_tools', 'tools']);
  assert.deepEqual(calls[3].features, ['pricing_options']);
});

test('resolves JS and Python defaults safely, then accepts explicit deployment mappings', async t => {
  const dir = await project(t, {
    'app.py': 'from openai import OpenAI\napi = OpenAI()\n' +
      'CFG = {"model": os.getenv("LLM_MODEL", "gpt-5-mini")}\n' +
      'ask = api.responses.create\nask(model=CFG["model"])\n' +
      'api.responses.create(model=os.environ["CHAT_MODEL"])\n' +
      'api.responses.create(model=os.environ.get("OTHER_MODEL", "gpt-4.1"))\n',
    'lib.ts': 'const api = new OpenAI();\n' +
      'const cfg = {model: process.env.LLM_MODEL ?? "gpt-5-mini"};\n' +
      'const ask = api.chat.completions.create.bind(api.chat.completions);\n' +
      'ask({model: cfg.model});\n' +
      'api.responses.create({model: process.env["CHAT_MODEL"] || "gpt-5"});\n' +
      'api.responses.create({model: deployment.name});\n',
  });
  const {calls} = await scan(dir);
  assert.deepEqual(calls.map(c => c.model), ['gpt-5-mini', null, 'gpt-4.1', 'gpt-5-mini', 'gpt-5', null]);
  assert.ok(calls.filter(c => c.model).every(c => c.features.includes('unconfirmed_default')));
  assert.ok(calls.every(c => c.provider === 'openai'));
  const mapped = await scan(dir, { LLM_MODEL: 'gpt-5', CHAT_MODEL: 'gpt-4o', 'lib.ts:6': 'gpt-4o-mini' });
  assert.deepEqual(mapped.calls.map(c => c.model), ['gpt-5', 'gpt-4o', 'gpt-4.1', 'gpt-5', 'gpt-4o', 'gpt-4o-mini']);
  assert.deepEqual(mapped.calls.filter(c => c.features.includes('unconfirmed_default')).map(c => c.model), ['gpt-4.1']);
});

test('rejects malformed, sensitive or conflicting model bindings without echoing values', async t => {
  const dir = await project(t, {
    'app.ts': 'const api = new OpenAI();\napi.responses.create({model:"gpt-5"});\n' +
      'api.responses.create({model:process.env.API_SECRET});\n' +
      'api.responses.create({model:x}); api.responses.create({model:y});',
  });
  assert.equal((await scan(dir)).calls[1].modelEnv, undefined);
  for (const map of [null, [], { X: 3 }, { X: 'sk-secret' }, { API_KEY: 'x' }, {'app.ts:2':'gpt-4o'}, {'app.ts:4':'gpt-4o'}]) {
    await assert.rejects(scan(dir, map), error => !/sk-secret|API_KEY/.test(error.message));
  }
});

test('mixed and nonliteral tool lists are not verified inline function tools', async t => {
  const dir = await project(t, {
    'app.ts': 'const api = new OpenAI();\n' +
      'api.responses.create({model:"gpt-5",tools:[{type:"function"},...providerTools]});\n' +
      'api.responses.create({model:"gpt-5",tools:[toolFactory()]});\n' +
      'api.responses.create({model:"gpt-5",tools:[{type:"code_interpreter"}, {type:"function"}]});\n' +
      'api.responses.create({model:"gpt-5",tools:[{type:"function",parameters:{type:"web_search"}}]});\n',
  });
  assert.deepEqual((await scan(dir)).calls.map(c => c.features), [
    ['dynamic_tools','tools'], ['dynamic_tools','tools'], ['hosted_tools','tools'], ['tools'],
  ]);
});

test('recognizes explicit and runtime-selected LangChain and AI SDK calls without guessing custom hosts', async t => {
  const dir = await project(t, {
    'ai.ts': `import { openai as llm } from '@ai-sdk/openai';
import { generateText } from 'ai';
generateText({model: llm("gpt")});
generateText({model: llm.responses(process.env.MODEL)});
`,
    'chain.py': `from langchain_openai import ChatOpenAI
from langchain_anthropic import ChatAnthropic
direct = ChatOpenAI(model="gpt", use_responses_api=True)
direct.invoke("private input")
other = ChatAnthropic(model_name="claude")
await other.astream(messages)
custom = ChatOpenAI(model="gpt", base_url="https://private.invalid")
custom.invoke(prompt)
`,
    'lang.ts': `import { ChatOpenAI } from '@langchain/openai';
const chat = new ChatOpenAI({modelName:"gpt"});
await chat.invoke(messages);
await chat.stream(messages, options);
`,
  });
  const { calls } = await scan(dir, { MODEL: 'mapped' });
  assert.deepEqual(calls.map(c => [c.sdk, c.provider, c.endpoint, c.model, c.features]), [
    ['@ai-sdk/openai', 'openai', 'unknown', 'gpt', []],
    ['@ai-sdk/openai', 'openai', 'responses', 'mapped', []],
    ['langchain_openai', 'openai', 'responses', 'gpt', []],
    ['langchain_anthropic', 'anthropic', 'messages', 'claude', ['streaming']],
    ['langchain_openai', 'unknown', 'unknown', 'gpt', []],
    ['@langchain/openai', 'openai', 'unknown', 'gpt', []],
    ['@langchain/openai', 'openai', 'unknown', 'gpt', ['dynamic_options', 'streaming']],
  ]);
  assert.doesNotMatch(JSON.stringify(calls), /private/);
});

test('resolves only simple one-hop project imports of a direct SDK client', async t => {
  const dir = await project(t, {
    'a.py': 'from lib import client as remote\nremote.responses.create(model="gpt")',
    'lib.py': 'from openai import OpenAI\nclient = OpenAI()',
    'b.ts': 'import { client as remote } from "./shared";\nremote.responses.create({model:"gpt"});',
    'shared.ts': 'import OpenAI from "openai";\nexport const client = new OpenAI();',
    'c.ts': 'import { remote } from "./custom";\nremote.responses.create({model:"gpt"});',
    'custom.ts': 'import OpenAI from "openai";\nexport const remote = new OpenAI({baseURL:someHost});',
    'dual-use.ts': 'import { client } from "./dual";\nclient.responses.create({model:"gpt"});',
    'dual.ts': 'import OpenAI from "openai";\nexport const client = new OpenAI();',
    'dual.js': 'export const client = other;',
    'e.ts': 'import { client } from "./shared";\nfunction run(client) { return client.responses.create({model:"gpt"}); }',
  });
  assert.deepEqual((await scan(dir)).calls.map(c => [c.path, c.provider, !!c.shared]), [
    ['a.py', 'openai', true], ['b.ts', 'openai', true], ['c.ts', 'unknown', false],
    ['dual-use.ts', 'unknown', false], ['e.ts', 'unknown', false],
  ]);
});
