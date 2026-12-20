#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Live smoke test against a real Deputy install. Use a trial or sandbox, never production.
 *
 *   DEPUTY_BASE_URL=https://<trial>.na.deputy.com DEPUTY_ACCESS_TOKEN=... npm run smoke
 *   SMOKE_COMMIT=1 npm run smoke     # also applies changes (trial or sandbox only)
 *
 * Runs every read tool and every preview tool. With SMOKE_COMMIT=1 it also commits:
 *   - creates a draft unassigned shift 14 days out, commented "MCP smoke test"
 *   - updates it, assigns it, and publishes only that shift without notifying anyone
 *   - approves one pending timesheet, answers one pending leave request (decline), and posts a memo
 * It also checks the API behaviours the docs leave open (see research notes):
 * the create response, Date range filters, publishing only the listed shifts, and leave updates.
 * Reads .env if present. Never prints the token.
 */

import { existsSync } from 'node:fs';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

if (existsSync('.env')) process.loadEnvFile('.env');
if (!existsSync(new URL('../dist/server.js', import.meta.url))) {
  console.error('dist/ is missing. Run `npm run build` first.');
  process.exit(1);
}
if (!process.env.DEPUTY_BASE_URL || !process.env.DEPUTY_ACCESS_TOKEN) {
  console.error('Set DEPUTY_BASE_URL and DEPUTY_ACCESS_TOKEN (a trial or sandbox install), or put them in .env.');
  process.exit(1);
}
const commit = process.env.SMOKE_COMMIT === '1';

const { createServer } = await import('../dist/server.js');
const { loadConfig } = await import('../dist/config.js');
const { createLogger } = await import('../dist/lib/log.js');
const { PreviewStore } = await import('../dist/lib/preview.js');

const config = loadConfig({ ...process.env, DEPUTY_ENABLE_WRITES: 'true', READ_ONLY: 'false' });
if (config.problems.length) {
  console.error(config.problems.join('\n'));
  process.exit(1);
}
const previews = new PreviewStore();
const handler = createMcpHandler(() => createServer({ config, logger: createLogger('warn'), previews }));
const client = new Client({ name: 'deputy-smoke', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
await client.connect(new StreamableHTTPClientTransport(new URL('http://smoke.local/mcp'), { fetch: (u, i) => handler.fetch(new Request(u, i)) }));

let failures = 0;
const notes = [];
async function call(name, args = {}, { expectError = false } = {}) {
  const started = Date.now();
  const res = await client.callTool({ name, arguments: args });
  const data = res.structuredContent ?? JSON.parse(res.content?.[0]?.text ?? '{}');
  const ok = Boolean(res.isError) === expectError;
  if (!ok) failures++;
  const detail = res.isError ? `${data.error} → ${data.next_step}` : (data.summary ?? '');
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${Date.now() - started} ms)${detail ? `: ${String(detail).slice(0, 200)}` : ''}`);
  return data;
}
const today = new Date();
const iso = (d) => d.toISOString().slice(0, 10);
const plus = (n) => iso(new Date(today.getTime() + n * 86_400_000));

try {
  const locs = await call('deputy_locations_list');
  const loc = locs.locations?.find((l) => l.is_workplace && l.areas.length);
  if (!loc) throw new Error('The install needs at least one location with an area.');
  const area = loc.areas[0];
  const emps = await call('deputy_employees_search', { location_id: loc.id, limit: 5 });
  const emp = emps.employees?.[0];
  const shifts = await call('deputy_shifts_search', { from: plus(-7), to: plus(7), location_id: 'all' });
  if (shifts.shifts?.some((s) => s.date < plus(-7) || s.date > plus(7))) notes.push('Date range filter returned shifts outside the range: check ge/le on Roster.Date.');
  const open = await call('deputy_shifts_open_list', { location_id: 'all' });
  await call('deputy_staff_working_now', { location_id: 'all' });
  const sheets = await call('deputy_timesheets_search', { location_id: 'all', status: 'pending_approval' });
  await call('deputy_labour_summary', { location_id: 'all', group_by: 'location_day' });
  const leave = await call('deputy_leave_search', { location_id: 'all' });
  await call('deputy_availability_search', { location_id: 'all' });
  if (open.shifts?.[0]) await call('deputy_shift_candidates_find', { shift_id: open.shifts[0].id });

  const offset = (shifts.shifts?.[0]?.start ?? '').slice(19) || 'Z';
  const day = plus(14);
  const created = await call('deputy_shifts_create_preview', {
    start: `${day}T09:00:00${offset}`,
    end: `${day}T13:00:00${offset}`,
    area_id: area.id,
    comment: 'MCP smoke test',
  });
  if (emp && open.shifts?.[0]) await call('deputy_shifts_assign_preview', { shift_id: open.shifts[0].id, employee_id: emp.id });
  const future = shifts.shifts?.find((s) => s.date > plus(0));
  if (future) await call('deputy_shifts_update_preview', { shift_id: future.id, comment: 'MCP smoke test preview' });
  await call('deputy_roster_publish_preview', { location_id: loc.id, notify: 'none' });
  const approve = sheets.timesheets?.[0] ? await call('deputy_timesheets_approve_preview', { timesheet_ids: [sheets.timesheets[0].id] }) : undefined;
  const answer = leave.leave?.[0] ? await call('deputy_leave_respond_preview', { leave_id: leave.leave[0].id, decision: 'decline', comment: 'MCP smoke test' }) : undefined;
  const memo = await call('deputy_memos_post_preview', { message: 'MCP smoke test: please ignore.', location_ids: [loc.id] });

  if (!commit) {
    console.log('\nPreviews only. Set SMOKE_COMMIT=1 (trial or sandbox only) to apply changes.');
  } else {
    const made = await call('deputy_changes_commit', { confirmation_token: created.confirmation_token });
    const id = made.results?.[0]?.id;
    if (!id) notes.push('Created shift id not found: check what POST /supervise/roster returns.');
    else {
      const upd = await call('deputy_shifts_update_preview', { shift_id: id, end: `${day}T14:00:00${offset}` });
      await call('deputy_changes_commit', { confirmation_token: upd.confirmation_token });
      if (emp) {
        const asg = await call('deputy_shifts_assign_preview', { shift_id: id, employee_id: emp.id });
        await call('deputy_changes_commit', { confirmation_token: asg.confirmation_token });
      }
      const before = await call('deputy_shifts_search', { location_id: loc.id, status: 'draft', from: plus(0), to: plus(30) });
      const pub = await call('deputy_roster_publish_preview', { shift_ids: [id], notify: 'none' });
      await call('deputy_changes_commit', { confirmation_token: pub.confirmation_token });
      const after = await call('deputy_shifts_search', { location_id: loc.id, status: 'draft', from: plus(0), to: plus(30) });
      if (after.totals?.shifts !== before.totals?.shifts - 1) notes.push('Publishing one shift changed more than one draft: check blnAllLocationsMode.');
    }
    if (approve?.confirmation_token) await call('deputy_changes_commit', { confirmation_token: approve.confirmation_token });
    if (answer?.confirmation_token) {
      await call('deputy_changes_commit', { confirmation_token: answer.confirmation_token });
      const check = await call('deputy_leave_search', { status: 'declined', location_id: 'all' });
      if (!check.leave?.some((l) => l.id === leave.leave[0].id)) notes.push('Declined leave did not show as declined: check the Leave resource update.');
    }
    await call('deputy_changes_commit', { confirmation_token: memo.confirmation_token });
    await call('deputy_changes_commit', { confirmation_token: memo.confirmation_token }, { expectError: true });
  }
} catch (err) {
  failures++;
  console.error(`FAIL ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await client.close();
  await handler.close();
}

for (const n of notes) console.log(`NOTE ${n}`);
if (failures) {
  console.error(`\n${failures} smoke check(s) failed.`);
  process.exit(1);
}
console.log('\nSmoke test passed.');
