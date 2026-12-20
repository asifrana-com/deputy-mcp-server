// Makes the CLI entry executable after tsc (tsc keeps the shebang but not the mode).
import { chmodSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
if (!readFileSync(entry, 'utf8').startsWith('#!/usr/bin/env node')) {
  console.error('dist/index.js is missing its shebang');
  process.exit(1);
}
chmodSync(entry, 0o755);
