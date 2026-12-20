#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Prints the approximate token cost of the tool definitions a client sends the model
 * (about 4 characters per token). With --check, fails when the total passes
 * config.tokenBudget in package.json, so growth has to be a decision.
 */

import { readFile } from 'node:fs/promises';
import { listBuiltTools, tokenEstimate } from './lib/tools.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const all = tokenEstimate(await listBuiltTools({ writes: true }));
const reads = tokenEstimate(await listBuiltTools({ writes: false }));

for (const p of all.per) console.log(`${String(p.tokens).padStart(6)}  ${p.name}`);
console.log(`${String(reads.total).padStart(6)}  total, read-only (default, ${reads.per.length} tools)`);
console.log(`${String(all.total).padStart(6)}  total, writes enabled (${all.per.length} tools)`);

const budget = pkg.config?.tokenBudget;
if (process.argv.includes('--check') && budget) {
  if (all.total > budget) {
    console.error(`Tool definitions grew to ~${all.total} tokens, over the budget of ${budget}. Trim descriptions or raise config.tokenBudget with a reason.`);
    process.exit(1);
  }
  console.log(`Within the budget of ${budget}.`);
}
