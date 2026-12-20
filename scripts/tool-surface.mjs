#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Writes or checks tool-surface.json: every tool (writes enabled) with its title,
 * annotations, description and schemas. A change to the public tool surface
 * then shows up as a diff in review. Run `npm run build` first.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { listBuiltTools, surfaceOf } from './lib/tools.mjs';

const file = new URL('../tool-surface.json', import.meta.url);
const next = JSON.stringify(surfaceOf(await listBuiltTools({ writes: true })), null, 2) + '\n';

if (process.argv.includes('--write')) {
  await writeFile(file, next);
  console.log('Wrote tool-surface.json');
} else {
  const current = await readFile(file, 'utf8').catch(() => '');
  if (current !== next) {
    const names = (s) => (s ? JSON.parse(s).map((t) => t.name) : []);
    const before = new Set(names(current));
    const after = new Set(names(next));
    const added = [...after].filter((n) => !before.has(n));
    const removed = [...before].filter((n) => !after.has(n));
    console.error('tool-surface.json is out of date.');
    if (added.length) console.error(`  Added: ${added.join(', ')}`);
    if (removed.length) console.error(`  Removed or renamed: ${removed.join(', ')}`);
    console.error('  Review the change, then run `npm run surface` and commit the file.');
    process.exit(1);
  }
  console.log('tool-surface.json is current.');
}
