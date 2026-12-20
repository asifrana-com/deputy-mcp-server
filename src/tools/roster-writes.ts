// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyRoster, SearchClause } from '../client.js';
import {
  areaClause,
  dateClauses,
  describeTimes,
  Directory,
  employeeDisplayName,
  fromSchema,
  locationIdSchema,
  mapShift,
  mealBreakMinutes,
  resolveRange,
  resolveScope,
  toSchema,
  type ShiftOut,
  type ToolContext,
} from '../domain.js';
import { previewHints } from '../lib/annotations.js';
import { ToolError } from '../lib/errors.js';
import { cleanOptional, round2 } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { toUnix, unixToIso } from '../lib/time.js';
import { conflictWarnings, locationOffset, previewOutputSchema, previewResult, requireShift, type Pending } from './pending.js';

const MAX_SHIFT_HOURS = 24;
const PUBLISH_CAP = 500;

const NOTIFY_MODES = {
  sms_and_email: 1,
  sms: 2,
  email: 3,
  none: 4,
  require_confirmation: 5,
} as const;
const NOTIFY_LABEL: Record<keyof typeof NOTIFY_MODES, string> = {
  sms_and_email: 'by SMS and email',
  sms: 'by SMS',
  email: 'by email',
  none: 'without notifying anyone',
  require_confirmation: 'and ask each person to confirm their shifts',
};

const timeInput = (what: string) =>
  z
    .string()
    .min(10)
    .max(40)
    .describe(`${what}: ISO 8601 with the location's UTC offset, e.g. 2026-12-19T15:00:00-05:00. Without an offset, DEPUTY_TIMEZONE is used.`);

export function rosterWriteTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_shifts_create_preview',
      hints: previewHints('Preview a new shift'),
      description: [
        'Checks a new shift and returns a preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token.',
        'Give start, end and area_id (areas are listed by deputy_locations_list). Leave out employee_id for an unassigned shift, and set open: true to offer it to staff. The preview warns when the person is already working, unavailable or on leave at that time.',
        'The shift is saved as a draft unless publish is true. Publishing here makes it visible to the employee straight away and Deputy may notify them under its own settings; to choose how staff are told, save drafts and use deputy_roster_publish_preview.',
        'Pay, cost and award rules are applied by Deputy when the shift is saved.',
      ].join(' '),
      input: z.strictObject({
        start: timeInput('Start'),
        end: timeInput('End'),
        area_id: z.number().int().positive().describe('Area (operational unit) the shift is in.'),
        employee_id: z.number().int().positive().optional().describe('Who works it. Omit for an unassigned shift.'),
        open: z.boolean().default(false).describe('Offer the shift to staff as an open shift (only without employee_id).'),
        meal_break_minutes: z.number().int().min(0).max(240).optional().describe('Unpaid meal break in minutes. Omitted: none is sent.'),
        comment: z.string().max(500).optional().describe('Note shown on the shift.'),
        publish: z.boolean().default(false).describe('Publish immediately instead of saving a draft. Default false.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const start = toUnix(args.start, 'start', ctx.config.timeZone);
        const end = toUnix(args.end, 'end', ctx.config.timeZone);
        checkTimes(start, end);
        const area = await dir.requireArea(args.area_id);
        if (!area.active) throw new ToolError(`Area ${area.id} (${area.name}) is archived.`, { field: 'area_id', nextStep: 'Pick an active area from deputy_locations_list.' });
        const location = await dir.requireLocation(area.locationId);
        if (args.open && args.employee_id) {
          throw new ToolError('A shift with an employee can\'t also be open.', { field: 'open', nextStep: 'Drop employee_id to create an open shift, or set open to false.' });
        }
        const offset = locationOffset(ctx, dir, location.id, start);
        const warnings: string[] = [];
        let who = args.open ? 'an open shift' : 'an unassigned shift';
        if (args.employee_id) {
          const e = await dir.requireEmployee(args.employee_id);
          if (e.Active === false) throw new ToolError(`${employeeDisplayName(e)} is not an active employee.`, { field: 'employee_id' });
          who = `a shift for ${employeeDisplayName(e)}`;
          if (e.Company && e.Company !== location.id) {
            const home = await dir.location(e.Company);
            warnings.push(`${employeeDisplayName(e)}'s primary location is ${home?.name ?? `location ${e.Company}`}, not ${location.name}.`);
          }
          warnings.push(...(await conflictWarnings(ctx, dir, e.Id, start, end, offset)));
        }
        const comment = cleanOptional(args.comment, 500);
        const when = describeTimes(unixToIso(start, offset), unixToIso(end, offset));
        const hours = round2((end - start) / 3600 - (args.meal_break_minutes ?? 0) / 60);
        const state = args.publish ? 'published' : 'draft';
        const summary = `Create ${who} at ${location.name}, ${area.name}, ${when} (${hours} h, ${state}).`;
        const body: Record<string, unknown> = {
          intStartTimestamp: start,
          intEndTimestamp: end,
          intRosterEmployee: args.employee_id ?? 0,
          blnPublish: args.publish ? 1 : 0,
          intOpunitId: area.id,
          blnForceOverwrite: 0,
          blnOpen: args.open ? 1 : 0,
          ...(args.meal_break_minutes !== undefined ? { intMealbreakMinute: args.meal_break_minutes } : {}),
          ...(comment ? { strComment: comment } : {}),
        };
        const pending: Pending = {
          kind: 'shift_save',
          mode: 'create',
          body,
          locate: { start, end, areaId: area.id, employeeId: args.employee_id ?? 0 },
          label: summary,
        };
        return previewResult(ctx, 'create_shift', summary, pending, { changes: [summary], warnings });
      },
    }),

    defineTool({
      name: 'deputy_shifts_update_preview',
      hints: previewHints('Preview changes to a shift'),
      description: [
        'Checks changes to an existing shift (times, area, who works it, meal break, comment, open) and returns a before/after preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token.',
        'Only the fields you pass change. Set unassign: true to take the person off the shift. The shift keeps its published or draft state; a published shift stays published, and Deputy may tell the people affected under its own settings.',
        'Shifts that already have a timesheet can\'t be changed here; change the timesheet in Deputy instead. To put someone on an open or unassigned shift, deputy_shifts_assign_preview is simpler.',
      ].join(' '),
      input: z.strictObject({
        shift_id: z.number().int().positive().describe('Shift to change.'),
        start: timeInput('New start').optional(),
        end: timeInput('New end').optional(),
        area_id: z.number().int().positive().optional().describe('Move the shift to this area.'),
        employee_id: z.number().int().positive().optional().describe('Give the shift to this employee.'),
        unassign: z.boolean().default(false).describe('Remove the employee, leaving the shift unassigned.'),
        open: z.boolean().optional().describe('Offer (true) or stop offering (false) the shift to staff. Only for shifts without an employee.'),
        meal_break_minutes: z.number().int().min(0).max(240).optional().describe('New unpaid meal break in minutes.'),
        comment: z.string().max(500).optional().describe('Replace the shift note. Pass an empty string to clear it.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const r = await requireShift(ctx, args.shift_id);
        if (r.MatchedByTimesheet) {
          throw new ToolError(`Shift ${r.Id} already has a timesheet (${r.MatchedByTimesheet}), so it can't be changed here.`, {
            field: 'shift_id',
            nextStep: 'Change the timesheet in Deputy, or pick a shift that has not been worked yet.',
          });
        }
        if (args.unassign && args.employee_id) throw new ToolError('Pass either employee_id or unassign, not both.', { field: 'unassign' });
        const before = await mapShift(r, dir, true);
        const start = args.start ? toUnix(args.start, 'start', ctx.config.timeZone) : r.StartTime;
        const end = args.end ? toUnix(args.end, 'end', ctx.config.timeZone) : r.EndTime;
        checkTimes(start, end);
        const areaId = args.area_id ?? r.OperationalUnit ?? before.area_id;
        if (!areaId) throw new ToolError(`Shift ${r.Id} has no area; pass area_id.`, { field: 'area_id' });
        const area = await dir.requireArea(areaId);
        const location = await dir.requireLocation(area.locationId);
        const currentEmployee = r.Employee && r.Employee > 0 ? r.Employee : 0;
        const employeeId = args.unassign ? 0 : (args.employee_id ?? currentEmployee);
        const open = employeeId ? false : (args.open ?? Boolean(r.Open));
        if (args.open && employeeId) {
          throw new ToolError('A shift with an employee can\'t be open.', { field: 'open', nextStep: 'Pass unassign: true as well, or leave open out.' });
        }
        const meal = args.meal_break_minutes ?? mealBreakMinutes(r.Mealbreak);
        const comment = args.comment !== undefined ? (cleanOptional(args.comment, 500) ?? '') : (cleanOptional(r.Comment, 500) ?? '');
        const offset = locationOffset(ctx, dir, location.id, start);

        const changes: string[] = [];
        const afterTimes = describeTimes(unixToIso(start, offset), unixToIso(end, offset));
        const beforeTimes = describeTimes(before.start, before.end);
        if (start !== r.StartTime || end !== r.EndTime) changes.push(`Time: ${beforeTimes} → ${afterTimes}`);
        if (areaId !== before.area_id) changes.push(`Area: ${before.location ?? '?'}, ${before.area ?? '?'} → ${location.name}, ${area.name}`);
        const warnings: string[] = [];
        if (employeeId !== currentEmployee) {
          let afterName = 'nobody';
          if (employeeId) {
            const e = await dir.requireEmployee(employeeId);
            if (e.Active === false) throw new ToolError(`${employeeDisplayName(e)} is not an active employee.`, { field: 'employee_id' });
            afterName = employeeDisplayName(e);
          }
          changes.push(`Employee: ${before.employee ?? 'nobody'} → ${afterName}`);
        }
        if (open !== Boolean(r.Open)) changes.push(`Open shift: ${r.Open ? 'yes' : 'no'} → ${open ? 'yes' : 'no'}`);
        if (meal !== mealBreakMinutes(r.Mealbreak)) changes.push(`Meal break: ${mealBreakMinutes(r.Mealbreak)} → ${meal} minutes`);
        if (args.comment !== undefined && comment !== (cleanOptional(r.Comment, 500) ?? '')) changes.push(comment ? 'Comment: replaced' : 'Comment: cleared');
        if (!changes.length) {
          return previewResult(ctx, 'update_shift', `Shift ${r.Id} already matches; nothing to change.`, null, { changes: [] });
        }
        if (employeeId) warnings.push(...(await conflictWarnings(ctx, dir, employeeId, start, end, offset, r.Id)));
        if (r.Published) warnings.push('This shift is published, so the change is visible to staff as soon as it is saved.');
        const summary = `Update shift ${r.Id} (${before.employee ?? 'unassigned'}, ${beforeTimes} at ${before.location ?? location.name}).`;
        const pending: Pending = {
          kind: 'shift_save',
          mode: 'update',
          label: summary,
          body: shiftBody(r.Id, start, end, employeeId, area.id, open, meal, comment, Boolean(r.Published)),
        };
        return previewResult(ctx, 'update_shift', summary, pending, { changes, warnings });
      },
    }),

    defineTool({
      name: 'deputy_shifts_assign_preview',
      hints: previewHints('Preview filling a shift'),
      description: [
        'Checks putting an employee on an open or unassigned shift and returns a preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token.',
        'The preview warns when the person is already working, unavailable or on leave at that time, or is based at another location. The shift stays published if it was published.',
        'Find candidates first with deputy_shift_candidates_find. To move a shift from one person to another, use deputy_shifts_update_preview.',
      ].join(' '),
      input: z.strictObject({
        shift_id: z.number().int().positive().describe('Open or unassigned shift to fill.'),
        employee_id: z.number().int().positive().describe('Employee to put on it.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const r = await requireShift(ctx, args.shift_id);
        const s = await mapShift(r, dir, true);
        if (r.Employee && r.Employee > 0) {
          throw new ToolError(`Shift ${r.Id} is already assigned to ${s.employee}.`, {
            field: 'shift_id',
            nextStep: 'Use deputy_shifts_update_preview to give it to someone else, or pick a shift from deputy_shifts_open_list.',
          });
        }
        if (!s.area_id || !s.location_id) throw new ToolError(`Shift ${r.Id} has no area, so it can't be assigned here.`, { field: 'shift_id' });
        const e = await dir.requireEmployee(args.employee_id);
        if (e.Active === false) throw new ToolError(`${employeeDisplayName(e)} is not an active employee.`, { field: 'employee_id' });
        const name = employeeDisplayName(e);
        const offset = locationOffset(ctx, dir, s.location_id, r.StartTime);
        const warnings = await conflictWarnings(ctx, dir, e.Id, r.StartTime, r.EndTime, offset, r.Id);
        if (e.Company && e.Company !== s.location_id) {
          const home = await dir.location(e.Company);
          warnings.unshift(`${name}'s primary location is ${home?.name ?? `location ${e.Company}`}, not ${s.location}.`);
        }
        if (r.Published) warnings.push(`The shift is published, so ${name} will see it once it is saved; Deputy may notify them.`);
        const when = describeTimes(s.start, s.end);
        const summary = `Give ${name} the ${r.Open ? 'open' : 'unassigned'} shift ${r.Id}: ${s.location}, ${s.area}, ${when} (${s.hours} h).`;
        const pending: Pending = {
          kind: 'shift_save',
          mode: 'assign',
          label: summary,
          body: shiftBody(r.Id, r.StartTime, r.EndTime, e.Id, s.area_id, false, mealBreakMinutes(r.Mealbreak), cleanOptional(r.Comment, 500) ?? '', Boolean(r.Published)),
        };
        return previewResult(ctx, 'assign_shift', summary, pending, { changes: [summary], warnings });
      },
    }),

    defineTool({
      name: 'deputy_roster_publish_preview',
      hints: previewHints('Preview publishing the roster'),
      description: [
        'Finds draft (unpublished) shifts in a date range and previews publishing them, grouped by location, with a confirmation token; nothing is published until deputy_changes_commit is called with the token.',
        'notify is required and says how Deputy tells staff: none, email, sms, sms_and_email, or require_confirmation (staff are asked to confirm each shift). Publishing makes the shifts visible to staff in the Deputy app.',
        'Pass shift_ids to publish specific shifts, or a date range (default today plus 6 days, up to 31) and location_id. Up to 500 shifts per preview.',
      ].join(' '),
      input: z.strictObject({
        notify: z.enum(['none', 'email', 'sms', 'sms_and_email', 'require_confirmation']).describe('How Deputy tells staff about their shifts.'),
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: today.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: from + 6 days.'),
        location_id: locationIdSchema,
        shift_ids: z.array(z.number().int().positive()).min(1).max(PUBLISH_CAP).optional().describe('Publish only these shifts (ignores the date range).'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        let records: DeputyRoster[];
        let scopeLabel: string;
        let rangeLabel = '';
        if (args.shift_ids) {
          records = (
            await ctx.client.queryAll<DeputyRoster>('Roster', { search: [{ field: 'Id', type: 'in', data: [...new Set(args.shift_ids)] }] }, PUBLISH_CAP)
          ).records;
          const missing = args.shift_ids.filter((id) => !records.some((r) => r.Id === id));
          if (missing.length) throw new ToolError(`No shift with id ${missing.join(', ')}.`, { field: 'shift_ids', nextStep: 'Check the ids with deputy_shifts_search.' });
          scopeLabel = 'the listed shifts';
        } else {
          const range = resolveRange(ctx, args.from, args.to, { fromOffset: 0, toOffset: 6 }, 31);
          const scope = await resolveScope(ctx, dir, args.location_id);
          const search: SearchClause[] = [...dateClauses('Date', range), ...areaClause(scope), { field: 'Published', type: 'eq', data: false }];
          const res = await ctx.client.queryAll<DeputyRoster>('Roster', { search, sort: { StartTime: 'asc' } }, PUBLISH_CAP + 1);
          if (res.records.length > PUBLISH_CAP) {
            throw new ToolError(`More than ${PUBLISH_CAP} draft shifts match.`, { field: 'to', nextStep: 'Publish a shorter date range or one location at a time.' });
          }
          records = res.records;
          scopeLabel = scope.label;
          rangeLabel = ` from ${range.from} to ${range.to}`;
        }
        const skipped: string[] = [];
        const drafts = records.filter((r) => {
          if (r.Published) skipped.push(`Shift ${r.Id}: already published.`);
          return !r.Published;
        });
        if (!drafts.length) {
          return previewResult(ctx, 'publish_roster', `No draft shifts to publish for ${scopeLabel}${rangeLabel}.`, null, { changes: [], skipped });
        }
        await dir.loadEmployees(drafts.map((r) => r.Employee ?? 0));
        const shifts: ShiftOut[] = [];
        for (const r of drafts) shifts.push(await mapShift(r, dir, false));
        const byLocation = new Map<number, ShiftOut[]>();
        for (const s of shifts) {
          if (!s.location_id) {
            skipped.push(`Shift ${s.id}: no area or location, so it can't be published per location.`);
            continue;
          }
          byLocation.set(s.location_id, [...(byLocation.get(s.location_id) ?? []), s]);
        }
        const changes: string[] = [];
        const warnings: string[] = [];
        const batches: { locationId: number; label: string; ids: number[] }[] = [];
        for (const [locationId, list] of [...byLocation.entries()].sort((a, b) => (a[1][0]!.location ?? '').localeCompare(b[1][0]!.location ?? ''))) {
          const name = list[0]!.location ?? `Location ${locationId}`;
          const people = new Map<string, number>();
          for (const s of list) if (s.employee) people.set(s.employee, (people.get(s.employee) ?? 0) + 1);
          const unassigned = list.filter((s) => !s.employee_id);
          const dates = list.map((s) => s.date ?? '').sort();
          changes.push(
            `${name}: ${list.length} shift(s), ${round2(list.reduce((n, s) => n + s.hours, 0))} h, ${dates[0]} to ${dates[dates.length - 1]}` +
              (people.size ? `; ${[...people.entries()].map(([p, n]) => `${p} ${n}`).join(', ')}` : '') +
              (unassigned.length ? `; ${unassigned.length} without an employee` : ''),
          );
          const notOpen = unassigned.filter((s) => !s.open).length;
          if (notOpen) warnings.push(`${name}: ${notOpen} shift(s) have nobody assigned and are not open, so no one will pick them up.`);
          batches.push({ locationId, label: name, ids: list.map((s) => s.id) });
        }
        const total = batches.reduce((n, b) => n + b.ids.length, 0);
        const summary = `Publish ${total} draft shift(s) for ${scopeLabel}${rangeLabel} ${NOTIFY_LABEL[args.notify]}.`;
        const pending: Pending = { kind: 'roster_publish', intMode: NOTIFY_MODES[args.notify], batches };
        return previewResult(ctx, 'publish_roster', summary, pending, { changes, warnings, skipped });
      },
    }),
  ];
}

function checkTimes(start: number, end: number): void {
  if (end <= start) throw new ToolError('"end" must be after "start".', { field: 'end' });
  if ((end - start) / 3600 > MAX_SHIFT_HOURS) {
    throw new ToolError(`The shift is longer than ${MAX_SHIFT_HOURS} hours.`, { field: 'end', nextStep: 'Check the dates; split long work into separate shifts.' });
  }
}

/** Body for POST /supervise/roster when changing an existing shift. Deputy expects every field. */
function shiftBody(
  rosterId: number,
  start: number,
  end: number,
  employeeId: number,
  areaId: number,
  open: boolean,
  mealMinutes: number,
  comment: string,
  published: boolean,
): Record<string, unknown> {
  return {
    intRosterId: rosterId,
    intStartTimestamp: start,
    intEndTimestamp: end,
    intRosterEmployee: employeeId,
    blnPublish: published ? 1 : 0,
    intOpunitId: areaId,
    blnForceOverwrite: 0,
    blnOpen: open ? 1 : 0,
    intMealbreakMinute: mealMinutes,
    strComment: comment,
  };
}
