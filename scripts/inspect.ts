// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * npm run inspect: the MCP Inspector CLI (v2) against the built server, wired to the
 * mock Deputy over HTTP. tools/list with --strict schema checks (writes off and on),
 * then a tools/call for every tool. Run `npm run build` first (npm run inspect does).
 *
 * The Inspector isn't a devDependency; it runs through npx. It needs Node 22.23.4+ or
 * 24.22.1+, so on other Node versions it runs under Node 22 from npm (`-p node@22`).
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { TOKEN } from '../test/fixtures/world.js';
import { startMockServer } from '../test/mock/server.js';

const INSPECTOR = '@modelcontextprotocol/inspector@2.20.0';

if (!existsSync(new URL('../dist/index.js', import.meta.url))) {
  console.error('dist/index.js is missing. Run `npm run build` first.');
  process.exit(1);
}

function inspectorPrefix(): string[] {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const supported = (major === 22 && minor >= 23) || (major === 24 && minor >= 22) || major >= 26;
  return supported ? ['-y', INSPECTOR, '--cli'] : ['-y', '-p', 'node@22', '-p', INSPECTOR, 'mcp-inspector', '--cli'];
}

function run(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn('npx', [...inspectorPrefix(), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

const { server: mock, url } = await startMockServer(0);
const env = (writes: boolean) => [
  '-e', `DEPUTY_BASE_URL=${url}`,
  '-e', `DEPUTY_ACCESS_TOKEN=${TOKEN}`,
  '-e', 'DEPUTY_TIMEZONE=America/New_York',
  '-e', `DEPUTY_ENABLE_WRITES=${writes}`,
  '-e', 'LOG_LEVEL=silent',
];
const target = ['node', 'dist/index.js'];
const week = { from: '2026-12-14', to: '2026-12-20' };

// Each preview runs in its own server process, so commit is checked with an unknown token (expected isError).
const calls: [string, Record<string, unknown>, boolean?][] = [
  ['deputy_locations_list', {}],
  ['deputy_employees_search', { name: 'sam' }],
  ['deputy_shifts_search', { ...week, location_id: 1 }],
  ['deputy_shifts_open_list', week],
  ['deputy_staff_working_now', {}],
  ['deputy_shift_candidates_find', { shift_id: 1900 }],
  ['deputy_timesheets_search', { from: '2026-12-14', to: '2026-12-16' }],
  ['deputy_labour_summary', { from: '2026-12-14', to: '2026-12-15', group_by: 'location_day' }],
  ['deputy_leave_search', { ...week, status: 'all' }],
  ['deputy_availability_search', week],
  ['deputy_shifts_create_preview', { start: '2026-12-21T07:00:00-05:00', end: '2026-12-21T15:00:00-05:00', area_id: 11, employee_id: 101 }],
  ['deputy_shifts_update_preview', { shift_id: 1011, start: '2026-12-19T08:00:00-05:00' }],
  ['deputy_shifts_assign_preview', { shift_id: 1900, employee_id: 103 }],
  ['deputy_roster_publish_preview', { ...week, notify: 'email' }],
  ['deputy_timesheets_approve_preview', { from: '2026-12-14', to: '2026-12-16' }],
  ['deputy_leave_respond_preview', { leave_id: 7001, decision: 'approve' }],
  ['deputy_memos_post_preview', { message: 'Team meeting on Monday at 9.', location_ids: [1] }],
  ['deputy_changes_commit', { confirmation_token: 'cnf_AAAAAAAAAAAAAAAAAAAAAAAA' }, true],
];

let failures = 0;
try {
  for (const writes of [false, true]) {
    const list = await run([...target, ...env(writes), '--method', 'tools/list', '--strict', '--format', 'json']);
    let names: string[] = [];
    try {
      names = (JSON.parse(list.out) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    } catch {
      /* reported below */
    }
    const ok = list.code === 0 && names.length === (writes ? 18 : 10);
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} tools/list --strict (writes ${writes ? 'on' : 'off'}): ${names.length} tools${ok ? '' : `\n${(list.err || list.out).slice(0, 2000)}`}`);
  }
  for (const [name, args, expectError] of calls) {
    const res = await run([...target, ...env(true), '--method', 'tools/call', '--tool-name', name, '--tool-args-json', JSON.stringify(args), '--format', 'json']);
    let isError: boolean | undefined;
    try {
      isError = Boolean((JSON.parse(res.out) as { result: { isError?: boolean } }).result.isError);
    } catch {
      /* reported below */
    }
    // The Inspector exits non-zero with code "tool_is_error" when a tool returns isError.
    const ok = expectError ? isError === true || `${res.out}${res.err}`.includes('tool_is_error') : res.code === 0 && isError === false;
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} tools/call ${name}${expectError ? ' (expected error)' : ''}${ok ? '' : `\n${(res.err || res.out).slice(0, 2000)}`}`);
  }
} finally {
  mock.close();
}

if (failures) {
  console.error(`${failures} Inspector check(s) failed.`);
  process.exit(1);
}
console.log('All Inspector checks passed.');
