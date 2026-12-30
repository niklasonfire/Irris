import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const vendor = 'vendor/rapidraw';
const output = '.rapidraw';
const run = (cmd, ...args) =>
  execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();
const pin = run('git', 'rev-parse', ':' + vendor);
if (!existsSync(join(vendor, '.git'))) {
  run('git', 'submodule', 'update', '--init', '--depth', '1', '--', vendor);
}
if (
  run('git', '-C', vendor, 'rev-parse', 'HEAD') !== pin ||
  run('git', '-C', vendor, 'status', '--porcelain', '--untracked-files=no')
) {
  throw new Error(
    'RapidRAW differs from the pinned source. Check vendor/rapidraw before running git submodule update.',
  );
}

const stage = mkdtempSync('.rapidraw-');
try {
  const archive = resolve(stage, 'source.tar');
  run(
    'git',
    '-C',
    vendor,
    'archive',
    '--output',
    archive,
    pin,
    'src',
    'src-tauri/Cargo.toml',
    'src-tauri/tauri.conf.json',
    'src-tauri/src',
    'src-tauri/icc',
    'src-tauri/resources',
    'src-tauri/lensfun_db',
    'src-tauri/icons',
  );
  run('tar', '-xf', archive, '-C', stage);
  rmSync(archive);
  for (const patch of readdirSync('core/patches')
    .filter((name) => name.endsWith('.patch'))
    .sort()) {
    run('git', 'apply', '--whitespace=error', '--directory=' + stage, join('core/patches', patch));
  }
  for (const entry of readdirSync('core/extensions', { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const source = join(entry.parentPath, entry.name);
    const target = join(stage, 'src-tauri/src', relative('core/extensions', entry.parentPath));
    mkdirSync(target, { recursive: true });
    symlinkSync(relative(target, source), join(target, entry.name));
  }
  const translations = 'src/i18n/locales';
  for (const name of readdirSync(join(stage, translations))) {
    const target = join(stage, translations, name);
    const original = JSON.parse(readFileSync(target, 'utf8'));
    const additions = JSON.parse(readFileSync(join(translations, name), 'utf8'));
    if (original.mobile || !additions.mobile || Object.keys(additions).length !== 1) {
      throw new Error('Review the mobile translation namespace in ' + name);
    }
    writeFileSync(target, JSON.stringify({ ...original, mobile: additions.mobile }, null, 2) + '\n');
  }
  writeFileSync(join(stage, '.source-revision'), pin + '\n');
  if (existsSync(output)) {
    if (!existsSync(join(output, '.source-revision'))) throw new Error('Unexpected directory ' + output);
    rmSync(output, { recursive: true });
  }
  renameSync(stage, output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
for (const name of ['icons', 'resources', 'lensfun_db']) {
  const target = join('src-tauri', name);
  const source = join('..', output, 'src-tauri', name);
  if (!lstatSync(target, { throwIfNoEntry: false })) symlinkSync(source, target, 'dir');
  if (readlinkSync(target) !== source) throw new Error('Unexpected resource directory ' + target);
}
console.log('RapidRAW core prepared at ' + pin);
