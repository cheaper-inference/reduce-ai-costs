import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

test('the standalone demo works outside the checkout and uses only the bundled fixtures', () => {
  const entry = fileURLToPath(new URL('../bin.mjs', import.meta.url));
  const result = execFileSync(process.execPath, [entry, '--demo', '--json'], {
    cwd: tmpdir(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000,
  });
  const { rows, totals, source } = JSON.parse(result);
  assert.equal(source, 'Local snapshot (illustrative demo only)');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].calls[0].keepSdk, true);
  assert.deepEqual(rows[0].calls[0].featureSupport, { streaming: true, tools: true });
  assert.equal(totals.current, 10800);
  assert.equal(totals.estimated, 7560);
  assert.equal(totals.savings, 3240);
  assert.equal(totals.percent, 30);
});
