import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = '/app';
const packages = [];
const pending = [root];
while (pending.length) {
  const directory = pending.pop();
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      pending.push(path);
    } else if (entry.name === 'package.json' && /\/node_modules\//.test(path)) {
      const { name, version } = JSON.parse(readFileSync(path, 'utf8'));
      if (typeof name === 'string' && typeof version === 'string') {
        packages.push({ name, version, path: relative(root, path) });
      }
    }
  }
}

if (!packages.length) throw new Error('No npm package manifests found in the runtime image');
console.log(JSON.stringify(packages));
