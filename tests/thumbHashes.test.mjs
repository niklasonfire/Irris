import test from 'node:test';
import assert from 'node:assert/strict';
import { rgbaToThumbHash } from 'thumbhash';
import { placeholder, cachedPlaceholder } from '../src/mobile/thumbHashes.ts';

test('valid panoramic, square and transparent ThumbHashes work while malformed and truncated data are ignored', () => {
  for (const alpha of [160, 255]) {
    for (let width = 1; width <= 7; width++) {
      const hash = Buffer.from(rgbaToThumbHash(width, 7, new Uint8Array(width * 7 * 4).fill(alpha)));
      assert.match(placeholder(hash.toString('base64')), /^data:image\/png;base64,/);
      assert.equal(placeholder(hash.subarray(0, -1).toString('base64')), undefined);
    }
  }
  assert.equal(placeholder('bad encoding!'), undefined);
  assert.equal(placeholder(null), undefined);
});

test('scrolling through new hashes evicts old placeholders', () => {
  const hash = Buffer.from(rgbaToThumbHash(1, 7, new Uint8Array(28).fill(255)));
  const first = hash.toString('base64');
  placeholder(first);
  for (let i = 0; i < 512; i++) {
    hash.writeUInt16LE(i, 6);
    placeholder(hash.toString('base64'));
  }
  assert.equal(cachedPlaceholder(first), undefined);
  assert.ok(cachedPlaceholder(hash.toString('base64')));
});
