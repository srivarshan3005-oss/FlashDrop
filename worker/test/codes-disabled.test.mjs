import test from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, ORIGIN } from './harness.mjs';

test('six-digit code routes are disabled by default', async () => {
  const w = await startWorker(8821);
  try {
    for (const path of ['/v1/codes', '/v1/codes/redeem']) {
      const r = await fetch(`${w.url}${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(r.status, 410, path);
    }
  } finally {
    await w.stop();
  }
});
