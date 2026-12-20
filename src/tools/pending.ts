// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared pieces of the preview → commit flow: the pending-change payloads the
 * commit tool knows how to apply, the preview output shape, and the checks
 * that warn about clashes before a shift is saved.
 */

import { z } from 'zod';
import type { DeputyLeave, DeputyRoster, DeputyUnavailability } from '../client.js';
import { describeTimes, Directory, LEAVE_STATUS, leaveWindow, mapShift, overlaps, type ToolContext } from '../domain.js';
import { ToolError } from '../lib/errors.js';
import { offsetMinutes, unixToLocalDate } from '../lib/time.js';

export type Pending =
  | {
      kind: 'shift_save';
      mode: 'create' | 'update' | 'assign';
      body: Record<string, unknown>;
      /** For finding the new shift after a create, when Deputy's response has no id. */
      locate?: { start: number; end: number; areaId: number; employeeId: number };
      label: string;
    }
  | { kind: 'roster_publish'; intMode: number; batches: { locationId: number; label: string; ids: number[] }[] }
  | { kind: 'timesheets_approve'; items: { id: number; label: string }[] }
  | { kind: 'leave_respond'; id: number; status: 1 | 2; comment?: string; label: string }
  | { kind: 'memo_post'; body: Record<string, unknown>; label: string };

export const previewOutputSchema = z.object({
  action: z.string(),
  summary: z.string(),
  changes: z.array(z.string()).describe('What will change, one line per record.'),
  warnings: z.array(z.string()),
  skipped: z.array(z.string()).optional().describe('Records left out, with the reason.'),
  confirmation_token: z.string().nullable().describe('Pass to deputy_changes_commit to apply. Null when there is nothing to apply.'),
  expires_at: z.string().nullable(),
  next_step: z.string(),
});
export type PreviewOut = z.infer<typeof previewOutputSchema>;

export const confirmationTokenSchema = z
  .string()
  .regex(/^cnf_[A-Za-z0-9_-]{20,40}$/)
  .describe('The confirmation_token returned by a deputy_*_preview tool.');

/** Stores the change and builds the preview result. */
export function previewResult(
  ctx: ToolContext,
  action: string,
  summary: string,
  pending: Pending | null,
  parts: { changes: string[]; warnings?: string[]; skipped?: string[] },
): PreviewOut {
  const minutes = Math.round(ctx.previews.ttlMs / 60000);
  if (!pending) {
    return {
      action,
      summary,
      changes: parts.changes,
      warnings: parts.warnings ?? [],
      ...(parts.skipped?.length ? { skipped: parts.skipped } : {}),
      confirmation_token: null,
      expires_at: null,
      next_step: 'Nothing to apply.',
    };
  }
  const { token, expiresAt } = ctx.previews.create(action, summary, pending);
  return {
    action,
    summary,
    changes: parts.changes,
    warnings: parts.warnings ?? [],
    ...(parts.skipped?.length ? { skipped: parts.skipped } : {}),
    confirmation_token: token,
    expires_at: expiresAt,
    next_step: `Nothing has changed in Deputy yet. To apply exactly this, call deputy_changes_commit with the confirmation_token within ${minutes} minutes; it works once.`,
  };
}

/**
 * Warnings for putting an employee on a shift: other shifts at the same time,
 * unavailability, and leave. Deputy applies its own rules again when saving.
 */
export async function conflictWarnings(
  ctx: ToolContext,
  dir: Directory,
  employeeId: number,
  start: number,
  end: number,
  offset: number,
  excludeShiftId?: number,
): Promise<string[]> {
  const name = dir.employeeName(employeeId) ?? `Employee ${employeeId}`;
  const [rosters, unavailable, leave] = await Promise.all([
    ctx.client.query<DeputyRoster>('Roster', {
      search: [
        { field: 'Employee', type: 'eq', data: employeeId },
        { field: 'StartTime', type: 'lt', data: end },
        { field: 'EndTime', type: 'gt', data: start },
      ],
    }),
    ctx.client.query<DeputyUnavailability>('EmployeeAvailability', {
      search: [
        { field: 'Employee', type: 'eq', data: employeeId },
        { field: 'StartTime', type: 'lt', data: end },
        { field: 'EndTime', type: 'gt', data: start },
      ],
    }),
    ctx.client.query<DeputyLeave>('Leave', {
      search: [
        { field: 'Employee', type: 'eq', data: employeeId },
        { field: 'Status', type: 'in', data: [0, 1, 4, 5] },
        { field: 'DateStart', type: 'le', data: unixToLocalDate(end, offset) },
        { field: 'DateEnd', type: 'ge', data: unixToLocalDate(start, offset) },
      ],
    }),
  ]);
  const warnings: string[] = [];
  for (const r of rosters) {
    if (r.Id === excludeShiftId || !overlaps(r.StartTime, r.EndTime, start, end)) continue;
    const s = await mapShift(r, dir, false);
    warnings.push(`${name} is already scheduled ${describeTimes(s.start, s.end)} at ${s.location ?? 'another location'} (shift ${r.Id}).`);
  }
  if (unavailable.some((u) => overlaps(u.StartTime, u.EndTime, start, end))) {
    warnings.push(`${name} has marked themselves unavailable during this time.`);
  }
  for (const l of leave) {
    const w = leaveWindow(l, offset);
    if (w && overlaps(w.start, w.end, start, end)) {
      warnings.push(`${name} has ${LEAVE_STATUS[l.Status] ?? 'a'} leave during this time (leave ${l.Id}).`);
    }
  }
  return warnings;
}

/** UTC offset for a location: learned from Deputy data, else DEPUTY_TIMEZONE, else UTC. */
export function locationOffset(ctx: ToolContext, dir: Directory, locationId: number | null | undefined, unix: number): number {
  return (locationId ? dir.offsets.get(locationId) : undefined) ?? (ctx.config.timeZone ? offsetMinutes(ctx.config.timeZone, unix * 1000) : 0);
}

/** Loads one shift by id or throws a helpful error. */
export async function requireShift(ctx: ToolContext, id: number, field = 'shift_id'): Promise<DeputyRoster> {
  const found = await ctx.client.query<DeputyRoster>('Roster', { search: [{ field: 'Id', type: 'eq', data: id }], max: 1 });
  const r = found[0];
  if (!r) {
    throw new ToolError(`There is no shift with id ${id}.`, {
      field,
      nextStep: 'Find the shift with deputy_shifts_search or deputy_shifts_open_list.',
    });
  }
  return r;
}
