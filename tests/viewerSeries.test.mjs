import test from 'node:test';
import assert from 'node:assert/strict';
import { browse } from '../src/mobile/viewerSeries.ts';

const device = { key: '/a', local: { path: '/a' } };
const cloud = (key) => ({ key, remote: { id: key } });
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(cloud);
const merged = { ...a, local: device.local };
const keys = (session) => session.items.map((i) => i.key);

test('a visit retains its order, appends pages, refreshes rights and follows the original copy after splitting', () => {
  const opening = browse(undefined, [b, a, c, device], '/a');
  const next = browse(opening, [d, merged, c, b], '/a');
  assert.deepEqual(keys(next), ['b', 'c', 'a']);
  assert.equal(next.index, 2);
  assert.equal(next.items[next.index], merged);
  const split = browse(next, [d, c, b, device, a], '/a', [d.remote]);
  assert.deepEqual(keys(split), ['b', 'c', '/a', 'd']);
  assert.equal(split.index, 2);
  assert.equal(browse(browse(undefined, [merged, b], 'a'), [b, a, device], 'a').items[0], a);
});

test('removed members leave a successor, predecessor or empty collection', () => {
  const opening = browse(undefined, [a, b, c], 'b');
  assert.equal(browse(opening, [c, a], 'b').replacement, c);
  assert.equal(browse(opening, [a], 'b').replacement, a);
  assert.deepEqual(keys(browse(opening, [], 'b')), []);
});
