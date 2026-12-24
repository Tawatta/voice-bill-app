import test from 'node:test';
import assert from 'node:assert/strict';
import { allPages } from '../src/pages.js';

const source = (total, calls = []) => ({ calls, fetch: async (after, n) => { calls.push(after); const from = after == null ? 0 : after + 1; return Array.from({ length: Math.max(0, Math.min(n, total - from)) }, (_, i) => from + i); } });

test('a list longer than one page comes back whole, in order, nothing twice', async () => {
  const s = source(2750), l = await allPages(s.fetch, 1000);
  assert.deepEqual(l, Array.from({ length: 2750 }, (_, i) => i));
  assert.deepEqual(s.calls, [null, 999, 1999]);
});
test('a list that fits one page is read once', async () => {
  const s = source(30); assert.equal((await allPages(s.fetch, 1000)).length, 30); assert.equal(s.calls.length, 1);
});
test('a list that ends exactly at a page end, and an empty one', async () => {
  assert.equal((await allPages(source(2000).fetch, 1000)).length, 2000);
  assert.deepEqual(await allPages(source(0).fetch, 1000), []);
});
