// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'vitest';
import { connect, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const writes = () => connect({ env: { DEPUTY_ENABLE_WRITES: 'true' } });
const writeCalls = (harness: Harness) => harness.mock.requests.filter((r) => r.method !== 'GET' && !r.path.endsWith('/QUERY'));

describe('preview then commit', () => {
  it('creates a shift only on commit, and finds its id', async () => {
    h = await writes();
    const preview = await h.call('deputy_shifts_create_preview', {
      start: '2026-12-21T07:00:00-05:00',
      end: '2026-12-21T15:00:00-05:00',
      area_id: 11,
      employee_id: 101,
      meal_break_minutes: 30,
    });
    expect(preview.isError).toBe(false);
    expect(preview.data.summary).toBe('Create a shift for Sam Example at Riverside Café, Front of House, Mon 21 Dec 07:00–15:00 (7.5 h, draft).');
    expect(preview.data.warnings).toEqual([]);
    expect(writeCalls(h)).toHaveLength(0);

    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('done');
    expect(commit.data.results[0].id).toBe(3000);
    const created = h.mock.world.rosters.find((r) => r.Id === 3000)!;
    expect(created).toMatchObject({ Employee: 101, OperationalUnit: 11, Published: false, TotalTime: 7.5 });

    const again = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(again.isError).toBe(true);
    expect(again.data.error).toContain('already used');
    expect(h.mock.count('/supervise/roster', 'POST')).toBe(1);
  });

  it('warns about clashes, leave and unavailability before creating', async () => {
    h = await writes();
    const clash = await h.call('deputy_shifts_create_preview', {
      start: '2026-12-19T12:00',
      end: '2026-12-19T20:00',
      area_id: 12,
      employee_id: 102,
    });
    const text = clash.data.warnings.join(' ');
    expect(text).toContain('already scheduled Sat 19 Dec 10:00–18:00');
    expect(text).toContain('pending leave');
    const other = await h.call('deputy_shifts_create_preview', {
      start: '2026-12-19T16:00:00-05:00',
      end: '2026-12-19T20:00:00-05:00',
      area_id: 21,
      employee_id: 105,
    });
    expect(other.data.warnings.join(' ')).toContain("primary location is Riverside Café");
    expect(other.data.warnings.join(' ')).toContain('unavailable');
  });

  it('refuses impossible shifts', async () => {
    h = await writes();
    const backwards = await h.call('deputy_shifts_create_preview', { start: '2026-12-21T15:00:00-05:00', end: '2026-12-21T07:00:00-05:00', area_id: 11 });
    expect(backwards.data.field).toBe('end');
    const openWithEmployee = await h.call('deputy_shifts_create_preview', {
      start: '2026-12-21T07:00:00-05:00',
      end: '2026-12-21T15:00:00-05:00',
      area_id: 11,
      employee_id: 101,
      open: true,
    });
    expect(openWithEmployee.data.field).toBe('open');
    const archived = await h.call('deputy_shifts_create_preview', { start: '2026-12-21T07:00:00-05:00', end: '2026-12-21T15:00:00-05:00', area_id: 41 });
    expect(archived.data.error).toContain('archived');
  });

  it('assigns an open shift and keeps it published', async () => {
    h = await writes();
    const preview = await h.call('deputy_shifts_assign_preview', { shift_id: 1900, employee_id: 103 });
    expect(preview.data.summary).toContain('Give Jordan Demo the open shift 1900');
    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('done');
    expect(h.mock.world.rosters.find((r) => r.Id === 1900)).toMatchObject({ Employee: 103, Open: false, Published: true });
    const taken = await h.call('deputy_shifts_assign_preview', { shift_id: 1900, employee_id: 101 });
    expect(taken.data.error).toContain('already assigned to Jordan Demo');
  });

  it('updates a shift with a before/after diff and refuses worked shifts', async () => {
    h = await writes();
    const preview = await h.call('deputy_shifts_update_preview', { shift_id: 1011, start: '2026-12-19T08:00:00-05:00', comment: 'Opening shift' });
    expect(preview.data.changes).toEqual(['Time: Sat 19 Dec 07:00–15:00 → Sat 19 Dec 08:00–15:00', 'Comment: replaced']);
    expect(preview.data.warnings.join(' ')).toContain('published');
    await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    const r = h.mock.world.rosters.find((x) => x.Id === 1011)!;
    expect(r.StartTimeLocalized).toBe('2026-12-19T08:00:00-05:00');
    expect(r.Published).toBe(true);
    expect(r.Comment).toBe('Opening shift');

    const worked = await h.call('deputy_shifts_update_preview', { shift_id: 1000, start: '2026-12-14T08:00:00-05:00' });
    expect(worked.data.error).toContain('already has a timesheet');
    const same = await h.call('deputy_shifts_update_preview', { shift_id: 1011, start: '2026-12-19T08:00:00-05:00' });
    expect(same.data.confirmation_token).toBeNull();
    const unassign = await h.call('deputy_shifts_update_preview', { shift_id: 1012, unassign: true, open: true });
    expect(unassign.data.changes).toEqual(['Employee: Jordan Demo → nobody', 'Open shift: no → yes']);
  });

  it('publishes drafts per location with the chosen notification', async () => {
    h = await writes();
    const preview = await h.call('deputy_roster_publish_preview', { from: '2026-12-14', to: '2026-12-20', notify: 'email' });
    expect(preview.data.summary).toBe('Publish 10 draft shift(s) for all locations from 2026-12-14 to 2026-12-20 by email.');
    expect(preview.data.changes).toHaveLength(2);
    expect(preview.data.warnings.join(' ')).toContain('Riverside Café: 1 shift(s) have nobody assigned');
    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('done');
    const publishes = h.mock.requests.filter((r) => r.path.endsWith('/roster/publish'));
    expect(publishes).toHaveLength(2);
    for (const p of publishes) expect(p.body).toMatchObject({ intMode: 3, blnAllLocationsMode: 0 });
    expect(h.mock.world.rosters.filter((r) => !r.Published)).toHaveLength(0);
    const nothing = await h.call('deputy_roster_publish_preview', { from: '2026-12-14', to: '2026-12-20', notify: 'none' });
    expect(nothing.data.confirmation_token).toBeNull();
  });

  it('requires a notification choice to publish', async () => {
    h = await writes();
    const r = await h.client.callTool({ name: 'deputy_roster_publish_preview', arguments: {} }).catch((e: unknown) => e);
    expect(r instanceof Error || (r as { isError?: boolean }).isError).toBe(true);
  });

  it('approves timesheets, skipping in-progress and disputed ones, and flags gaps', async () => {
    h = await writes();
    const preview = await h.call('deputy_timesheets_approve_preview', { from: '2026-12-14', to: '2026-12-16' });
    expect(preview.data.summary).toBe('Approve 3 timesheet(s) for all locations, 2026-12-14 to 2026-12-16: 21.5 h, cost 459.');
    const skipped = preview.data.skipped.join(' ');
    expect(skipped).toContain('disputed');
    expect(skipped).toContain('still clocked in');
    expect(preview.data.warnings.join(' ')).toContain('6.5 h worked vs 7.5 h scheduled');
    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('done');
    expect(h.mock.count('/supervise/timesheet/approve')).toBe(3);
    const disputed = await h.call('deputy_timesheets_approve_preview', { timesheet_ids: [5010], include_disputed: true });
    expect(disputed.data.changes[0]).toContain('Morgan Fixture');
  });

  it('reports partial failures per record', async () => {
    h = await writes();
    const preview = await h.call('deputy_timesheets_approve_preview', { timesheet_ids: [5006, 5008] });
    h.mock.failNext('/supervise/timesheet/approve', 412, { body: { error: { code: 412, message: 'Timesheet already exported' } } });
    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('partial');
    expect(commit.data.results[0]).toMatchObject({ ok: false, error: 'Deputy returned HTTP 412: Timesheet already exported' });
    expect(commit.data.results[1].ok).toBe(true);
  });

  it('does not retry a failed write on a server error', async () => {
    h = await writes();
    const preview = await h.call('deputy_timesheets_approve_preview', { timesheet_ids: [5006] });
    h.mock.failNext('/supervise/timesheet/approve', 503);
    const commit = await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(commit.data.status).toBe('failed');
    expect(h.mock.count('/supervise/timesheet/approve')).toBe(1);
  });

  it('answers leave and lists the shifts it affects', async () => {
    h = await writes();
    const preview = await h.call('deputy_leave_respond_preview', { leave_id: 7001, decision: 'approve', comment: 'Enjoy!' });
    expect(preview.data.summary).toBe("Approve Alex Sample's leave request 7001 for 2026-12-19 (7.5 h).");
    expect(preview.data.warnings[0]).toContain('Sat 19 Dec 10:00–18:00');
    await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(h.mock.world.leave.find((l) => l.Id === 7001)).toMatchObject({ Status: 1, ApprovalComment: 'Enjoy!' });
    const decided = await h.call('deputy_leave_respond_preview', { leave_id: 7004, decision: 'approve' });
    expect(decided.data.error).toContain('declined, not pending');
  });

  it('posts a memo to the chosen locations', async () => {
    h = await writes();
    const preview = await h.call('deputy_memos_post_preview', { message: 'Team meeting\u200B on Monday at 9.', location_ids: [1, 2], require_confirmation: true });
    expect(preview.data.summary).toContain('Riverside Café, Harbour Street Kitchen (about 9 active staff');
    expect(preview.data.warnings[0]).toContain('Hidden');
    await h.call('deputy_changes_commit', { confirmation_token: preview.data.confirmation_token });
    expect(h.mock.world.memos[0]).toMatchObject({ strContent: 'Team meeting on Monday at 9.', arrAssignedCompanyIds: [1, 2], blnRequireConfirm: 1 });
    const noTarget = await h.call('deputy_memos_post_preview', { message: 'Hi' });
    expect(noTarget.data.field).toBe('location_ids');
  });

  it('refuses malformed and unknown tokens without calling Deputy', async () => {
    h = await writes();
    const malformed = await h.client.callTool({ name: 'deputy_changes_commit', arguments: { confirmation_token: 'yes please' } }).catch((e: unknown) => e);
    expect(malformed instanceof Error || (malformed as { isError?: boolean }).isError).toBe(true);
    const unknown = await h.call('deputy_changes_commit', { confirmation_token: 'cnf_AAAAAAAAAAAAAAAAAAAAAAAA' });
    expect(unknown.data.error).toContain('Unknown or expired');
    expect(writeCalls(h)).toHaveLength(0);
  });
});
