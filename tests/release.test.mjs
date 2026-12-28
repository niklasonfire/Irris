import test from 'node:test';
import assert from 'node:assert/strict';
import { androidRelease } from '../scripts/release.mjs';

test('stable exposes the exact Android release and updater contract', () => {
  assert.deepEqual(androidRelease('stable', '1', '1.7.4'), {
    versionCode: 1000000001,
    versionName: '1.7.4-stable.1000000001',
    tag: 'android-stable-1000000001',
    asset: 'Irris-android-stable-1000000001-arm64-v8a.apk',
    prerelease: false,
  });
});

test('preview and stable share one sequence, independent of the Cargo version', () => {
  const preview = androidRelease('preview', '2', '1.8.0');
  assert.equal(preview.prerelease, true);
  assert.equal(preview.tag, 'android-preview-1000000002');
  const stable = androidRelease('stable', '3', '1.7.5', [preview.tag]);
  assert.ok(stable.versionCode > preview.versionCode);
  assert.throws(() => androidRelease('preview', '2', '1.8.0', [stable.tag]), /already/);
  assert.throws(() => androidRelease('stable', '2', '1.8.0', [preview.tag]), /already/);
});

test('invalid inputs never reach Gradle or the GitHub output file', () => {
  for (const run of ['0', '-1', '1.1', '1e3', '1100000001']) {
    assert.throws(() => androidRelease('preview', run, '1.7.4'));
  }
  assert.throws(() => androidRelease('nightly', '1', '1.7.4'));
  assert.throws(() => androidRelease('stable', '1', '1.7.4\nasset=bad'));
});
