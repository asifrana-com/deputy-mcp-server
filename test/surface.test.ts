// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import pkg from '../package.json' with { type: 'json' };
import { replaceTable, surfaceOf, tokenEstimate, toolsTable, type ListedTool } from '../scripts/lib/tools.mjs';
import { VERSION } from '../src/version.js';
import { connect, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

async function tools(): Promise<ListedTool[]> {
  h = await connect({ env: { DEPUTY_ENABLE_WRITES: 'true' } });
  return (await h.client.listTools()).tools as ListedTool[];
}

describe('published surface', () => {
  it('matches tool-surface.json (run `npm run surface` after a deliberate change)', async () => {
    const snapshot = JSON.parse(readFileSync(new URL('../tool-surface.json', import.meta.url), 'utf8')) as unknown;
    expect(surfaceOf(await tools())).toEqual(snapshot);
  });

  it('has a current README tool table (run `npm run readme:tools`)', async () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(replaceTable(readme, toolsTable(await tools()))).toBe(readme);
  });

  it('stays within the token budget', async () => {
    expect(tokenEstimate(await tools()).total).toBeLessThanOrEqual(pkg.config.tokenBudget);
  });

  it('keeps versions in step', () => {
    const server = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8')) as { version: string; packages: { version: string }[] };
    const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')) as { version: string };
    expect(VERSION).toBe(pkg.version);
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0]!.version).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
  });
});
