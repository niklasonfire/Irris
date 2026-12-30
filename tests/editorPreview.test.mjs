import test from 'node:test';
import assert from 'node:assert/strict';
import { fitPreview, limitPreviewPan, parseValue } from '../src/mobile/editorPreview.ts';

test('the preview centres landscape, square and portrait photos with equal vertical margins', () => {
  const size = { width: 320, height: 420 };
  assert.deepEqual(fitPreview(size, 2), { width: 320, height: 160, top: 130 });
  assert.deepEqual(fitPreview(size, 1), { width: 320, height: 320, top: 50 });
  assert.deepEqual(fitPreview(size, 0.5), { width: 194, height: 388, top: 16 });
});

test('zoom keeps the centre until an axis overflows and clamps pan symmetrically', () => {
  const size = { width: 320, height: 420 };
  const photo = fitPreview(size, 2);
  for (const sign of [-1, 1]) {
    const pan = { x: 500 * sign, y: 500 * sign };
    assert.deepEqual(limitPreviewPan(size, photo, { ...pan, scale: 2 }), { x: 160 * sign, y: 0, scale: 2 });
    assert.deepEqual(limitPreviewPan(size, photo, { ...pan, scale: 3 }), { x: 320 * sign, y: 30 * sign, scale: 3 });
  }
});

test('precise exposure accepts signed decimal input and rejects invalid or out-of-range values', () => {
  const range = { min: -5, max: 5, step: 0.01 };
  assert.equal(parseValue('−0,35', range), -0.35);
  assert.equal(parseValue('+1.123', range), 1.12);
  for (const invalid of [' ', '0x1', 'NaN', '-5.01', '5,01']) {
    assert.equal(parseValue(invalid, range), undefined);
  }
});
