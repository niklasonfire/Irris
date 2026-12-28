import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPreview, parseValue } from '../src/mobile/editorPreview.ts';

test('a tool fits landscape, square and portrait photos against the top margin on a small screen', () => {
  const size = { width: 320, height: 420 };
  assert.deepEqual(fitPreview(size, 2, true), { width: 320, height: 160, top: 16 });
  assert.deepEqual(fitPreview(size, 1, true), { width: 320, height: 320, top: 16 });
  assert.deepEqual(fitPreview(size, 0.5, true), { width: 194, height: 388, top: 16 });
  assert.deepEqual(fitPreview(size, 2, false), { width: 320, height: 160, top: 130 });
});

test('precise exposure accepts signed decimal input and rejects invalid or out-of-range values', () => {
  const range = { min: -5, max: 5, step: 0.01 };
  assert.equal(parseValue('−0,35', range), -0.35);
  assert.equal(parseValue('+1.123', range), 1.12);
  for (const invalid of [' ', '0x1', 'NaN', '-5.01', '5,01']) {
    assert.equal(parseValue(invalid, range), undefined);
  }
});
