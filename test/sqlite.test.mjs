import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readSqlite } from '../skills/reduce-ai-costs/scripts/sqlite.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const skip = !sqlite;

async function fixture(t, sql) {
  const dir = await mkdtemp(join(tmpdir(), 'reduce-costs-db-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'sample.db');
  const db = new sqlite.DatabaseSync(file);
  try { db.exec(sql); } finally { db.close(); }
  return file;
}

test('reads only mapped request fields, preserves the database and normalizes endpoints', { skip }, async t => {
  const file = await fixture(t, [
    'CREATE TABLE usage(model_id TEXT, input_tokens INT, output_tokens INT, cache_read_input_tokens INT,',
    'cache_creation_input_tokens INT, cost_usd REAL, endpoint TEXT, source_path TEXT, source_line INT, prompt TEXT);',
    "INSERT INTO usage VALUES('gpt-5', 20, 3, 5, 8, 0.01, '/v1/responses', 'app.py', 5, 'private');",
    'CREATE TABLE unrelated(model TEXT, input INT, output INT);',
    "INSERT INTO unrelated VALUES('other', 1, 1);",
  ].join(' '));
  const before = await readFile(file);
  assert.deepEqual(await readSqlite(file, 'usage'), { requests: [{
    model: 'gpt-5', input: 20, output: 3, cache_read: 5, cache_write: 8, current_usd: 0.01,
    endpoint: 'responses', path: 'app.py', line: 5,
  }] });
  assert.deepEqual(await readFile(file), before);
});

test('rejects dynamic SQL, views, generated fields, ambiguous names and symlinks', { skip }, async t => {
  const file = await fixture(t, [
    'CREATE TABLE requests(model TEXT, input INT, output INT);',
    "INSERT INTO requests VALUES('gpt-5', 1, 1);",
    'CREATE VIEW hidden AS SELECT * FROM requests;',
    'CREATE TABLE computed(model TEXT, input INT, output INT AS (input+1));',
    'CREATE TABLE ambiguous(model TEXT, model_id TEXT, input INT, output INT);',
    'CREATE TABLE missing(model TEXT);',
    'CREATE TABLE empty(model TEXT, input INT, output INT);',
  ].join(' '));
  for (const name of ['requests; DROP TABLE requests', 'requests"', 'main.requests', 'sqlite_schema',
      'hidden', 'computed', 'ambiguous', 'missing', 'empty', 'no_table_here']) {
    await assert.rejects(readSqlite(file, name));
  }
  await symlink(file, file + '.link');
  await assert.rejects(readSqlite(file + '.link', 'requests'));
  assert.equal((await readSqlite(file, 'requests')).requests.length, 1);
});

test('rejects invalid counts, text prompts and oversized samples without reporting contents', { skip }, async t => {
  const file = await fixture(t, [
    'CREATE TABLE trace(model TEXT, input TEXT, output INT);',
    "INSERT INTO trace VALUES('gpt-5', 'private-prompt', 42);",
    'CREATE TABLE too_many(model TEXT, input INT, output INT);',
    'WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<100001)',
    "INSERT INTO too_many SELECT 'gpt-5',1,1 FROM seq;",
  ].join(' '));
  await assert.rejects(readSqlite(file, 'trace'), error =>
    /Invalid usage/.test(error.message) && !/private-prompt/.test(error.message));
  await assert.rejects(readSqlite(file, 'too_many'), /100,000/);
});

test('OmniRoute call_logs uses inclusive input, preserves reasoning output and excludes dashboard cost', { skip }, async t => {
  const file = await fixture(t, [
    'CREATE TABLE call_logs(model TEXT, provider TEXT, tokens_in INT, tokens_out INT, tokens_cache_read INT,',
    'tokens_cache_write INT, tokens_reasoning INT, duration_ms INT, status_code INT, endpoint TEXT,',
    'path TEXT, cost_usd REAL, request_body TEXT, tokens_total INT);',
    "INSERT INTO call_logs VALUES('gpt-5','openai',100,12,60,15,8,270,200,'/v1/responses','/private',2.5,'private',112);",
    'CREATE TABLE generic(model TEXT, input_tokens INT, output_tokens INT, cache_read_tokens INT);',
    "INSERT INTO generic VALUES('gpt-5',100,12,60);",
  ].join(' '));
  assert.deepEqual(await readSqlite(file, 'call_logs'), {requests: [{
    model: 'gpt-5', provider: 'openai', input: 25, output: 12, cache_read: 60, cache_write: 15,
    latency_ms: 270, success: true, endpoint: 'responses',
  }]});
  assert.equal((await readSqlite(file, 'generic')).requests[0].input, 100);
});

test('OmniRoute call_logs rejects impossible cache counts or conflicting totals', { skip }, async t => {
  for (const counts of ['20,3,21,23', '20,3,2,29']) {
    const file = await fixture(t, [
      'CREATE TABLE call_logs(model TEXT, tokens_in INT, tokens_out INT, tokens_cache_read INT, tokens_total INT);',
      "INSERT INTO call_logs VALUES('gpt-5'," + counts + ');',
    ].join(' '));
    await assert.rejects(readSqlite(file, 'call_logs'), /Invalid usage/);
  }
});

test('OmniRoute explicit bills take precedence and zero-token failures remain visible', { skip }, async t => {
  const file = await fixture(t, [
    'CREATE TABLE call_logs(model TEXT, tokens_in INT, tokens_out INT, status_code INT, billed_usd REAL, cost_usd REAL);',
    "INSERT INTO call_logs VALUES('gpt-5',100,12,200,0.01,9),('gpt-5',0,0,503,0,9);",
  ].join(' '));
  const { requests } = await readSqlite(file, 'call_logs');
  assert.deepEqual(requests.map(r => [r.success, r.current_usd]), [[true, 0.01], [false, 0]]);
});
