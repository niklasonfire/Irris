import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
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

// Exercise the actual hosted Linux step. The signing job must never check out project scripts.
test('signed APK size budget warns at 45 MB and blocks above 50 MB', { skip: process.platform !== 'linux' }, (t) => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const step = workflow.jobs.release.steps.find(({ id }) => id === 'apk_size');
  assert.ok(step);
  const cwd = mkdtempSync(join(tmpdir(), 'irris-apk-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const asset = androidRelease('preview', '1', '1.7.4').asset;
  const path = join(cwd, asset);
  writeFileSync(path, '');
  for (const [bytes, status, annotation] of [
    [44_999_999, 0, null],
    [45_000_000, 0, 'warning'],
    [50_000_000, 0, 'warning'],
    [50_000_001, 1, 'error'],
  ]) {
    truncateSync(path, bytes);
    writeFileSync(join(cwd, 'summary'), '');
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', step.run], {
      cwd,
      env: { PATH: process.env.PATH, ASSET: asset, GITHUB_STEP_SUMMARY: 'summary' },
      encoding: 'utf8',
    });
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout.match(/::(warning|error)::/)?.[1] ?? null, annotation);
    assert.ok(readFileSync(join(cwd, 'summary'), 'utf8').includes(`${asset} — ${bytes} bytes`));
  }
});
