#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/** Regenerates (--write) or checks (--check) the README tool table between the TOOLS markers. */

import { readFile, writeFile } from 'node:fs/promises';
import { listBuiltTools, replaceTable, toolsTable } from './lib/tools.mjs';

const file = new URL('../README.md', import.meta.url);
const readme = await readFile(file, 'utf8');
const next = replaceTable(readme, toolsTable(await listBuiltTools({ writes: true })));

if (process.argv.includes('--write')) {
  await writeFile(file, next);
  console.log('Updated the README tool table.');
} else if (next !== readme) {
  console.error('The README tool table is out of date. Run `npm run readme:tools`.');
  process.exit(1);
} else {
  console.log('README tool table is current.');
}
