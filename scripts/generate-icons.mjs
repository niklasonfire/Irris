import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const svg = readFileSync('src/assets/irris.svg', 'utf8');
const res = 'src-tauri/gen/android/app/src/main/res';
const work = 'target/irris-icons';
const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
mkdirSync(work, { recursive: true });
mkdirSync('src-tauri/brand', { recursive: true });

function generate(name, artwork, dp) {
  const input = join(work, name + '.svg');
  writeFileSync(input, artwork);
  const sizes = Object.values(densities).map((density) => dp * density);
  if (name === 'ic_launcher') sizes.push(512);
  execFileSync('tauri', ['icon', input, '--output', work, ...sizes.flatMap((size) => ['--png', String(size)])]);
  const png = (size) => join(work, size + 'x' + size + '.png');
  for (const [density, scale] of Object.entries(densities)) {
    copyFileSync(png(dp * scale), join(res, 'mipmap-' + density, name + '.png'));
  }
  if (name === 'ic_launcher') copyFileSync(png(512), 'src-tauri/brand/irris.png');
}

const background = svg.match(/<rect id="background"[^>]+\/>/)?.[0];
const color = background?.match(/fill="(#[0-9A-F]{6})"/)?.[1];
if (!color || !svg.includes('viewBox="0 0 416 416"') || !background.includes('rx="98"')) {
  throw new Error('Review the Android icon masks after changing the master SVG.');
}
generate('ic_launcher', svg, 48);
generate('ic_launcher_round', svg.replace('rx="98"', 'rx="208"'), 48);
// Android masks a 108 dp foreground. Keep all three slides inside the central 66 dp circle.
const foreground = svg.replace(background, '').replace('0 0 416 416', '-120 -120 656 656');
generate('ic_launcher_foreground', foreground, 108);
writeFileSync(
  join(res, 'values/ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">${color}</color>
</resources>
`,
);
