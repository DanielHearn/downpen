import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = path.join(root, 'extension', 'src');
const manifestDir = path.join(root, 'extension', 'manifests');
const outputDir = path.join(root, 'extension', 'build');
const sourceFiles = fs.readdirSync(sourceDir);

for (const browser of ['chrome', 'firefox']) {
  const browserDir = path.join(outputDir, browser);
  fs.mkdirSync(browserDir, { recursive: true });

  for (const file of sourceFiles) {
    fs.copyFileSync(path.join(sourceDir, file), path.join(browserDir, file));
  }

  fs.copyFileSync(path.join(manifestDir, `${browser}.json`), path.join(browserDir, 'manifest.json'));
  console.log(`Built ${path.relative(root, browserDir)}`);
}
