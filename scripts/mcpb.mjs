#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Packs deputy-mcp-server.mcpb (Claude Desktop extension): manifest, built code and
 * production dependencies only. Run `npm run build` first (npm run mcpb does).
 * Signing happens in the release workflow, not here.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const stage = fileURLToPath(new URL('../build/mcpb/', import.meta.url));
const out = fileURLToPath(new URL('../deputy-mcp-server.mcpb', import.meta.url));

if (!existsSync(`${root}dist/index.js`)) {
  console.error('dist/ is missing. Run `npm run build` first.');
  process.exit(1);
}
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const f of ['manifest.json', 'icon.png', 'package.json', 'package-lock.json', 'README.md', 'LICENSE']) cpSync(`${root}${f}`, `${stage}${f}`);
cpSync(`${root}dist`, `${stage}dist`, { recursive: true, filter: (src) => !src.endsWith('.map') && !src.endsWith('.d.ts') });

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
execFileSync(npx, ['-y', 'npm@11', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: stage, stdio: 'inherit' });
rmSync(`${stage}package-lock.json`);
execFileSync(npx, ['mcpb', 'validate', `${stage}manifest.json`], { cwd: root, stdio: 'inherit' });
execFileSync(npx, ['mcpb', 'pack', stage, out], { cwd: root, stdio: 'inherit' });
rmSync(fileURLToPath(new URL('../build/', import.meta.url)), { recursive: true, force: true });
console.log(`Packed ${out}`);
