import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function androidRelease(channel, run, version, tags = []) {
  if (!['stable', 'preview'].includes(channel)) throw new Error('Invalid release channel');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid Cargo version');
  if (!/^[1-9]\d*$/.test(run) || Number(run) > 1_100_000_000) throw new Error('Invalid workflow run number');
  const versionCode = 1_000_000_000 + Number(run);
  for (const existing of tags) {
    const code = /^android-(?:stable|preview)-(\d+)$/.exec(existing)?.[1];
    if (Number(code) >= versionCode) throw new Error('Equal or newer Android tag already exists');
  }
  const tag = `android-${channel}-${versionCode}`;
  return {
    versionCode,
    versionName: `${version}-${channel}.${versionCode}`,
    tag,
    asset: `Irris-${tag}-arm64-v8a.apk`,
    prerelease: channel === 'preview',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cargo = readFileSync(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
  const version = /^version = "([^"]+)"$/m.exec(cargo)?.[1];
  const [channel, run, tagFile] = process.argv.slice(2);
  const tags = tagFile ? readFileSync(tagFile, 'utf8').split('\n') : [];
  const release = androidRelease(channel, run, version, tags);
  for (const [key, value] of Object.entries(release)) console.log(`${key}=${value}`);
}
