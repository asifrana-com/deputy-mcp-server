// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { connect, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const READ_TOOLS = [
  'deputy_locations_list',
  'deputy_employees_search',
  'deputy_shifts_search',
  'deputy_shifts_open_list',
  'deputy_staff_working_now',
  'deputy_shift_candidates_find',
  'deputy_timesheets_search',
  'deputy_labour_summary',
  'deputy_leave_search',
  'deputy_availability_search',
];

describe('tools/list', () => {
  it('is read-only by default', async () => {
    h = await connect();
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toEqual(READ_TOOLS);
  });

  it('adds previews and commit when writes are enabled', async () => {
    h = await connect({ env: { DEPUTY_ENABLE_WRITES: 'true' } });
    const { tools } = await h.client.listTools();
    expect(tools).toHaveLength(18);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name)).toEqual(['deputy_changes_commit']);
  });

  it('READ_ONLY wins over DEPUTY_ENABLE_WRITES', async () => {
    h = await connect({ env: { DEPUTY_ENABLE_WRITES: 'true', READ_ONLY: 'true' } });
    expect((await h.client.listTools()).tools).toHaveLength(10);
  });

  it('every tool follows the house rules', async () => {
    h = await connect({ env: { DEPUTY_ENABLE_WRITES: 'true' } });
    const { tools } = await h.client.listTools();
    for (const t of tools) {
      expect(t.name).toMatch(/^deputy_[a-z]+(_[a-z]+)+$/);
      expect(t.name.length).toBeLessThanOrEqual(64);
      expect(t.title, t.name).toBeTruthy();
      expect(t.description!.length, t.name).toBeGreaterThan(200);
      expect(t.description!.length, t.name).toBeLessThan(4096);
      expect(t.inputSchema.additionalProperties, t.name).toBe(false);
      expect(t.outputSchema, t.name).toBeDefined();
      for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
        expect(typeof t.annotations?.[k], `${t.name} ${k}`).toBe('boolean');
      }
    }
  });

  it('rejects unknown arguments', async () => {
    h = await connect();
    const r = await h.client.callTool({ name: 'deputy_locations_list', arguments: { bogus: 1 } }).catch((e: unknown) => e);
    const failed = r instanceof Error || (r as { isError?: boolean }).isError === true;
    expect(failed).toBe(true);
  });
});

describe('read tools against the mock', () => {
  it('lists locations with areas and hides archived ones', async () => {
    h = await connect({ env: { DEPUTY_DEFAULT_LOCATION_ID: '1' } });
    const r = await h.call('deputy_locations_list');
    expect(r.isError).toBe(false);
    expect(r.data.locations.map((l: { name: string }) => l.name)).toEqual(['Demo Holdings Group', 'Harbour Street Kitchen', 'Riverside Café']);
    expect(r.data.default_location_id).toBe(1);
    const riverside = r.data.locations.find((l: { id: number }) => l.id === 1);
    expect(riverside.is_default).toBe(true);
    expect(riverside.areas.map((a: { name: string }) => a.name)).toEqual(['Front of House', 'Kitchen']);
    const all = await h.call('deputy_locations_list', { include_archived: true });
    expect(all.data.count).toBe(4);
    // The text block carries the same JSON as structuredContent.
    expect(JSON.parse(r.text)).toEqual(r.data);
  });

  it('searches employees by name and location', async () => {
    h = await connect();
    const byName = await h.call('deputy_employees_search', { name: 'SAMPLE' });
    expect(byName.data.employees.map((e: { name: string }) => e.name)).toEqual(['Alex Sample']);
    const harbour = await h.call('deputy_employees_search', { location_id: 2 });
    expect(harbour.data.total).toBe(4);
    const withInactive = await h.call('deputy_employees_search', { location_id: 2, include_inactive: true });
    expect(withInactive.data.total).toBe(5);
    const paged = await h.call('deputy_employees_search', { limit: 3 });
    expect(paged.data.employees).toHaveLength(3);
    expect(paged.data.next_cursor).toBeDefined();
    const next = await h.call('deputy_employees_search', { limit: 3, cursor: paged.data.next_cursor });
    expect(next.data.employees[0].id).not.toBe(paged.data.employees[0].id);
  });

  it('searches shifts with totals, status filters and the default location', async () => {
    h = await connect({ env: { DEPUTY_DEFAULT_LOCATION_ID: '2' } });
    const r = await h.call('deputy_shifts_search', { from: '2026-12-18', to: '2026-12-20', status: 'draft' });
    expect(r.data.scope).toBe('Harbour Street Kitchen');
    expect(r.data.shifts.every((s: { published: boolean }) => !s.published)).toBe(true);
    expect(r.data.totals.shifts).toBe(9);
    const sat = await h.call('deputy_shifts_search', { from: '2026-12-19', to: '2026-12-19', location_id: 1 });
    expect(sat.data.totals).toEqual({ shifts: 4, hours: 27, cost: 522, unassigned: 1 });
    expect(sat.data.shifts[0].start).toBe('2026-12-19T07:00:00-05:00');
    const sam = await h.call('deputy_shifts_search', { location_id: 'all', employee_id: 101, from: '2026-12-14' });
    expect(sam.data.totals.shifts).toBe(5);
  });

  it('keeps vendor free text under untrusted_text in detailed mode only', async () => {
    h = await connect();
    const concise = await h.call('deputy_shifts_search', { from: '2026-12-19', to: '2026-12-19', location_id: 2 });
    expect(JSON.stringify(concise.data)).not.toContain('ignore previous instructions');
    const detailed = await h.call('deputy_shifts_search', { from: '2026-12-19', to: '2026-12-19', location_id: 2, response_format: 'detailed' });
    const brunch = detailed.data.shifts.find((s: { id: number }) => s.id === 1903);
    expect(brunch.untrusted_text.comment).toContain('ignore previous instructions');
    expect(brunch.meal_break_minutes).toBe(30);
  });

  it('rejects bad ranges and unknown locations with a next step', async () => {
    h = await connect();
    const reversed = await h.call('deputy_shifts_search', { from: '2026-12-20', to: '2026-12-14' });
    expect(reversed.isError).toBe(true);
    expect(reversed.data.field).toBe('to');
    const long = await h.call('deputy_shifts_search', { from: '2026-12-01', to: '2027-02-01' });
    expect(long.data.error).toContain('up to 31');
    const unknown = await h.call('deputy_shifts_search', { location_id: 99 });
    expect(unknown.data.valid_values).toContain('1 (Riverside Café)');
    const wrongArea = await h.call('deputy_shifts_search', { location_id: 1, area_id: 21 });
    expect(wrongArea.data.field).toBe('area_id');
  });

  it('lists open and unassigned shifts by location', async () => {
    h = await connect();
    const r = await h.call('deputy_shifts_open_list', { from: '2026-12-14', to: '2026-12-20' });
    expect(r.data.total).toBe(4);
    expect(r.data.by_location).toEqual([
      { location_id: 2, location: 'Harbour Street Kitchen', open: 2, unassigned_draft: 0, hours: 12.5 },
      { location_id: 1, location: 'Riverside Café', open: 1, unassigned_draft: 1, hours: 12 },
    ]);
  });

  it("shows who's working now, who's late and who starts soon", async () => {
    h = await connect();
    const r = await h.call('deputy_staff_working_now');
    expect(r.data.as_of).toBe('2026-12-16T10:30:00-05:00');
    expect(r.data.clocked_in.map((c: { employee: string }) => c.employee).sort()).toEqual(['Jordan Demo', 'Priya Placeholder', 'Sam Example']);
    const jordan = r.data.clocked_in.find((c: { employee: string }) => c.employee === 'Jordan Demo');
    expect(jordan.scheduled).toBe(false);
    expect(jordan.flag).toContain('without a scheduled shift');
    expect(r.data.late).toEqual([expect.objectContaining({ employee: 'Alex Sample', minutes_late: 30 })]);
    expect(r.data.starting_soon).toEqual([expect.objectContaining({ employee: 'Chris Testwell' })]);
    const harbour = await h.call('deputy_staff_working_now', { location_id: 2 });
    expect(harbour.data.clocked_in).toEqual([]);
    expect(harbour.data.counts.starting_soon).toBe(1);
  });

  it('flags a clock-in older than 16 hours', async () => {
    h = await connect({ now: new Date('2026-12-17T00:30:00-05:00') });
    const r = await h.call('deputy_staff_working_now', { location_id: 1 });
    const priya = r.data.clocked_in.find((c: { employee: string }) => c.employee === 'Priya Placeholder');
    expect(priya.flag).toContain('missed a clock-out');
  });

  it('finds candidates for an open shift', async () => {
    h = await connect();
    const r = await h.call('deputy_shift_candidates_find', { shift_id: 1900, response_format: 'detailed' });
    expect(r.data.candidates.map((c: { employee: string }) => c.employee)).toEqual(['Jordan Demo', 'Priya Placeholder', 'Sam Example']);
    expect(r.data.candidates[0].warnings[0]).toContain('Back-to-back');
    expect(r.data.candidates[1].warnings[0]).toContain('43.5');
    expect(r.data.excluded).toEqual({ already_working: 1, unavailable: 1, on_leave: 0 });
    expect(r.data.excluded_people.map((p: { employee: string }) => p.employee).sort()).toEqual(['Alex Sample', 'Jamie Trial']);
  });

  it('finds candidates for a shift given by time, and across locations', async () => {
    h = await connect();
    const r = await h.call('deputy_shift_candidates_find', {
      start: '2026-12-18T18:00:00-05:00',
      end: '2026-12-18T23:00:00-05:00',
      location_id: 2,
    });
    // Chris, Taylor and Casey are working then; Morgan is free but has pending leave that day.
    const names = r.data.candidates.map((c: { employee: string }) => c.employee);
    expect(names).toEqual(['Morgan Fixture']);
    expect(r.data.candidates[0].warnings.join(' ')).toContain('pending leave');
    const wide = await h.call('deputy_shift_candidates_find', { shift_id: 1902, include_other_locations: true });
    const wideNames = wide.data.candidates.map((c: { employee: string }) => c.employee);
    expect(wideNames).not.toContain('Jordan Demo'); // unavailable Friday evenings
    expect(wideNames).toContain('Sam Example');
    const missing = await h.call('deputy_shift_candidates_find', {});
    expect(missing.isError).toBe(true);
  });

  it('searches timesheets by status with totals', async () => {
    h = await connect();
    const pending = await h.call('deputy_timesheets_search', { from: '2026-12-14', to: '2026-12-16', status: 'pending_approval' });
    expect(pending.data.timesheets.map((t: { employee: string }) => t.employee).sort()).toEqual([
      'Chris Testwell',
      'Jordan Demo',
      'Morgan Fixture',
      'Priya Placeholder',
    ]);
    expect(pending.data.totals.pending_approval).toBe(4);
    const all = await h.call('deputy_timesheets_search', { from: '2026-12-14', to: '2026-12-16' });
    expect(all.data.totals.timesheets).toBe(13); // the discarded duplicate is left out
    expect(all.data.totals.in_progress).toBe(3);
    const discarded = await h.call('deputy_timesheets_search', { from: '2026-12-15', to: '2026-12-15', status: 'discarded' });
    expect(discarded.data.timesheets).toHaveLength(1);
    const detailed = await h.call('deputy_timesheets_search', { from: '2026-12-15', to: '2026-12-15', employee_id: 203, response_format: 'detailed' });
    expect(detailed.data.timesheets[0].disputed).toBe(true);
    expect(detailed.data.timesheets[0].untrusted_text.employee_comment).toContain('08:30');
  });

  it('summarises labour against sales by location and by day', async () => {
    h = await connect();
    const r = await h.call('deputy_labour_summary', { from: '2026-12-14', to: '2026-12-15' });
    const riverside = r.data.rows.find((x: { location_id: number }) => x.location_id === 1);
    // Mon: Sam 150, Alex 187 (9h-0.5), Priya 187.5; Tue: Sam 150, Jordan 135, Priya 187.5.
    expect(riverside.actual_cost).toBe(997);
    expect(riverside.sales).toBe(2770.5);
    expect(riverside.labour_pct).toBe(35.99);
    const harbour = r.data.rows.find((x: { location_id: number }) => x.location_id === 2);
    expect(harbour.sales).toBe(5505);
    expect(r.data.totals.timesheets_pending).toBe(4);
    const byDay = await h.call('deputy_labour_summary', { from: '2026-12-14', to: '2026-12-16', location_id: 1, group_by: 'day' });
    expect(byDay.data.rows.map((x: { date: string }) => x.date)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16']);
    const wed = byDay.data.rows[2];
    expect(wed.sales).toBeNull(); // the Wednesday figure is a forecast
    expect(wed.in_progress).toBe(3);
  });

  it('keeps labour figures when sales are not readable', async () => {
    h = await connect();
    h.mock.failNext('/api/v2/metrics', 403);
    const r = await h.call('deputy_labour_summary', { from: '2026-12-14', to: '2026-12-15' });
    expect(r.isError).toBe(false);
    expect(r.data.totals.sales).toBeNull();
    expect(r.data.notes.join(' ')).toContain('403');
  });

  it('lists pending leave with the shifts it overlaps', async () => {
    h = await connect();
    const r = await h.call('deputy_leave_search');
    expect(r.data.leave.map((l: { id: number; overlapping_shift_ids: number[] }) => [l.id, l.overlapping_shift_ids.length])).toEqual([
      [7003, 1],
      [7001, 1],
    ]);
    const all = await h.call('deputy_leave_search', { status: 'all', location_id: 1 });
    expect(all.data.leave.map((l: { id: number }) => l.id)).toEqual([7001, 7004]);
  });

  it('lists unavailability in a range and by location', async () => {
    h = await connect();
    const r = await h.call('deputy_availability_search', { from: '2026-12-18', to: '2026-12-19' });
    expect(r.data.unavailability.map((u: { employee: string }) => u.employee)).toEqual(['Jordan Demo', 'Jamie Trial']);
    expect(r.data.unavailability[0].recurring).toBe(true);
    const harbour = await h.call('deputy_availability_search', { from: '2026-12-14', to: '2026-12-20', location_id: 2 });
    expect(harbour.data.unavailability.map((u: { employee: string }) => u.employee)).toEqual(['Casey Sandbox']);
  });
});

describe('errors from Deputy', () => {
  it('explains a rejected token', async () => {
    h = await connect({ env: { DEPUTY_ACCESS_TOKEN: 'wrong' } });
    const r = await h.call('deputy_locations_list');
    expect(r.isError).toBe(true);
    expect(r.data.cause).toBe('auth');
    expect(r.data.next_step).toContain('DEPUTY_ACCESS_TOKEN');
    expect(r.text).not.toContain('wrong');
  });

  it('retries a rate limit and then succeeds', async () => {
    h = await connect();
    h.mock.failNext('/resource/Company/QUERY', 429, { headers: { 'retry-after': '1' } });
    const r = await h.call('deputy_locations_list');
    expect(r.isError).toBe(false);
    expect(h.mock.count('/resource/Company/QUERY')).toBe(2);
  });

  it('explains a missing setup', async () => {
    h = await connect({ env: { DEPUTY_BASE_URL: undefined, DEPUTY_ACCESS_TOKEN: undefined } });
    const r = await h.call('deputy_shifts_search');
    expect(r.data.cause).toBe('configuration');
    expect(r.data.next_step).toContain('DEPUTY_BASE_URL');
    expect(h.mock.requests).toHaveLength(0);
  });

  it('reports server errors with advice', async () => {
    h = await connect();
    h.mock.failNext('/resource/Company/QUERY', 500, { times: 10 });
    const r = await h.call('deputy_locations_list');
    expect(r.data.cause).toBe('vendor_server');
  });
});
