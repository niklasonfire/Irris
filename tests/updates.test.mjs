import test from 'node:test';
import assert from 'node:assert/strict';
import { selectUpdate, readChannel } from '../src/mobile/updates.ts';

const stable = { code: 1000000002, preview: false, version: '1.7.4-stable.1000000002', notes: 'Stable notes' };
const preview = { code: 1000000003, preview: true, version: '1.7.4-preview.1000000003', notes: 'Preview notes' };

test('default and unknown channels use Stable, Preview opts into prereleases', () => {
  const versions = [preview, stable];
  for (const saved of [null, 'stable', 'unknown']) {
    assert.equal(selectUpdate(versions, 1, readChannel(saved)), stable);
  }
  assert.equal(selectUpdate(versions, 1, readChannel('preview')), preview);
});

test('switching back never downgrades or reinstalls, and Preview also receives newer Stable', () => {
  const versions = [stable, preview];
  assert.equal(selectUpdate(versions, preview.code, 'stable'), undefined);
  assert.equal(selectUpdate(versions, stable.code, 'stable'), undefined);
  assert.equal(selectUpdate(versions, 1, 'preview'), preview);
  const next = { ...stable, code: 1000000004, version: '1.8.0-stable.1000000004' };
  assert.equal(selectUpdate([...versions, next], preview.code, 'preview'), next);
});
