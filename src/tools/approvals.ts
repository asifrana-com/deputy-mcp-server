// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyLeave, DeputyRoster, DeputyTimesheet, SearchClause } from '../client.js';
import {
  areaClause,
  dateClauses,
  describeTimes,
  Directory,
  fromSchema,
  LEAVE_STATUS,
  locationIdSchema,
  mapLeave,
  mapShift,
  mapTimesheet,
  resolveRange,
  resolveScope,
  toSchema,
  type ToolContext,
} from '../domain.js';
import { previewHints } from '../lib/annotations.js';
import { ToolError } from '../lib/errors.js';
import { cleanOptional, round2 } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { overlappingShifts } from './leave.js';
import { previewOutputSchema, previewResult, type Pending } from './pending.js';

const APPROVE_CAP = 100;
const HOURS_GAP_WARNING = 0.5;

export function approvalTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_timesheets_approve_preview',
      hints: previewHints('Preview approving timesheets'),
      description: [
        'Previews approving timesheets and returns a confirmation token; nothing is approved until deputy_changes_commit is called with the token. Approved timesheets are what Deputy sends to payroll.',
        'Pass timesheet_ids, or a date range (default the last 7 days including today, up to 31) with location_id and employee_id to approve everything pending there. Up to 100 per preview.',
        'Timesheets still in progress, discarded or already approved are skipped, and so are disputed ones unless include_disputed is true. The preview flags hours that differ from the scheduled shift by more than 30 minutes and timesheets with no shift.',
      ].join(' '),
      input: z.strictObject({
        timesheet_ids: z.array(z.number().int().positive()).min(1).max(APPROVE_CAP).optional().describe('Approve these timesheets (ignores the date range).'),
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: 6 days before to.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: today.'),
        location_id: locationIdSchema,
        employee_id: z.number().int().positive().optional().describe("Only this employee's timesheets."),
        include_disputed: z.boolean().default(false).describe('Also approve timesheets the employee has disputed. Default false.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        let records: DeputyTimesheet[];
        let scopeLabel: string;
        if (args.timesheet_ids) {
          const ids = [...new Set(args.timesheet_ids)];
          records = (await ctx.client.queryAll<DeputyTimesheet>('Timesheet', { search: [{ field: 'Id', type: 'in', data: ids }] }, APPROVE_CAP)).records;
          const missing = ids.filter((id) => !records.some((t) => t.Id === id));
          if (missing.length) {
            throw new ToolError(`No timesheet with id ${missing.join(', ')}.`, { field: 'timesheet_ids', nextStep: 'Check the ids with deputy_timesheets_search.' });
          }
          scopeLabel = `${ids.length} listed timesheet(s)`;
        } else {
          const range = resolveRange(ctx, args.from, args.to, { fromOffset: -6, toOffset: 0 }, 31);
          const scope = await resolveScope(ctx, dir, args.location_id);
          const search: SearchClause[] = [...dateClauses('Date', range), ...areaClause(scope), { field: 'TimeApproved', type: 'eq', data: false }];
          if (args.employee_id) search.push({ field: 'Employee', type: 'eq', data: args.employee_id });
          records = (await ctx.client.queryAll<DeputyTimesheet>('Timesheet', { search, sort: { StartTime: 'asc' } }, 1000)).records;
          scopeLabel = `${scope.label}, ${range.from} to ${range.to}`;
        }
        await dir.loadEmployees(records.map((t) => t.Employee));
        const skipped: string[] = [];
        const ready: DeputyTimesheet[] = [];
        for (const t of records.sort((a, b) => a.StartTime - b.StartTime)) {
          const name = dir.employeeName(t.Employee, t._DPMetaData?.EmployeeInfo?.DisplayName);
          if (t.Discarded) skipped.push(`${t.Id} (${name}): discarded.`);
          else if (t.IsInProgress) skipped.push(`${t.Id} (${name}): still clocked in.`);
          else if (t.TimeApproved) skipped.push(`${t.Id} (${name}): already approved.`);
          else if (t.Disputed && !args.include_disputed) skipped.push(`${t.Id} (${name}): disputed by the employee; pass include_disputed to approve anyway.`);
          else ready.push(t);
        }
        if (ready.length > APPROVE_CAP) {
          throw new ToolError(`${ready.length} timesheets are ready to approve; one preview handles up to ${APPROVE_CAP}.`, {
            field: 'to',
            nextStep: 'Narrow the date range, or approve one location or employee at a time.',
          });
        }
        if (!ready.length) {
          return previewResult(ctx, 'approve_timesheets', `No timesheets to approve for ${scopeLabel}.`, null, { changes: [], skipped });
        }
        const rosterIds = ready.map((t) => t.Roster ?? 0).filter((id) => id > 0);
        const rosters = rosterIds.length
          ? (await ctx.client.queryAll<DeputyRoster>('Roster', { search: [{ field: 'Id', type: 'in', data: rosterIds }] })).records
          : [];
        const rosterById = new Map(rosters.map((r) => [r.Id, r]));
        const changes: string[] = [];
        const warnings: string[] = [];
        const items: { id: number; label: string }[] = [];
        let hours = 0;
        let cost = 0;
        for (const t of ready) {
          const ts = await mapTimesheet(t, dir, false);
          const when = describeTimes(ts.start, ts.end ?? ts.start);
          const label = `${ts.employee}, ${when}, ${ts.hours} h${ts.cost !== null ? `, ${ts.cost}` : ''}${ts.location ? `, ${ts.location}` : ''}`;
          changes.push(`Approve ${t.Id}: ${label}`);
          items.push({ id: t.Id, label });
          hours += ts.hours;
          cost += ts.cost ?? 0;
          const r = t.Roster ? rosterById.get(t.Roster) : undefined;
          if (!r) {
            warnings.push(`${t.Id} (${ts.employee}, ${ts.date}): no scheduled shift matches this timesheet.`);
          } else {
            const scheduled = round2(r.TotalTime ?? (r.EndTime - r.StartTime) / 3600);
            if (Math.abs(ts.hours - scheduled) > HOURS_GAP_WARNING) {
              const s = await mapShift(r, dir, false);
              warnings.push(
                `${t.Id} (${ts.employee}, ${ts.date}): ${ts.hours} h worked vs ${scheduled} h scheduled (${describeTimes(s.start, s.end)}).`,
              );
            }
          }
        }
        const summary = `Approve ${items.length} timesheet(s) for ${scopeLabel}: ${round2(hours)} h, cost ${round2(cost)}.`;
        const pending: Pending = { kind: 'timesheets_approve', items };
        return previewResult(ctx, 'approve_timesheets', summary, pending, { changes, warnings, skipped });
      },
    }),

    defineTool({
      name: 'deputy_leave_respond_preview',
      hints: previewHints('Preview answering a leave request'),
      description: [
        'Previews approving or declining a pending leave request and returns a confirmation token; nothing changes until deputy_changes_commit is called with the token. Deputy shows the decision and comment to the employee.',
        'The preview lists shifts the person is scheduled for during the leave. Approving does not remove those shifts; reassign them with deputy_shifts_update_preview or deputy_shift_candidates_find.',
        'Only pending requests can be answered here. Find them with deputy_leave_search.',
      ].join(' '),
      input: z.strictObject({
        leave_id: z.number().int().positive().describe('Leave request id from deputy_leave_search.'),
        decision: z.enum(['approve', 'decline']).describe('Approve or decline the request.'),
        comment: z.string().max(500).optional().describe('Note to the employee, shown with the decision.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const found = await ctx.client.query<DeputyLeave>('Leave', { search: [{ field: 'Id', type: 'eq', data: args.leave_id }], max: 1 });
        const l = found[0];
        if (!l) throw new ToolError(`There is no leave request with id ${args.leave_id}.`, { field: 'leave_id', nextStep: 'Find it with deputy_leave_search.' });
        await dir.loadEmployees([l.Employee]);
        const leave = l.Company ? l : { ...l, Company: dir.employee(l.Employee)?.Company };
        const mapped = await mapLeave(leave, dir, false);
        if (l.Status !== 0) {
          throw new ToolError(`Leave request ${l.Id} is ${LEAVE_STATUS[l.Status] ?? `in status ${l.Status}`}, not pending.`, {
            field: 'leave_id',
            nextStep: 'Only pending requests can be answered. Change decided leave in Deputy.',
          });
        }
        const dates = mapped.date_start === mapped.date_end || !mapped.date_end ? mapped.date_start : `${mapped.date_start} to ${mapped.date_end}`;
        const verb = args.decision === 'approve' ? 'Approve' : 'Decline';
        const summary = `${verb} ${mapped.employee}'s leave request ${l.Id} for ${dates}${mapped.hours !== null ? ` (${mapped.hours} h)` : ''}.`;
        const comment = cleanOptional(args.comment, 500);
        const changes = [summary, ...(comment ? [`Comment to the employee: "${comment}"`] : [])];
        const warnings: string[] = [];
        if (args.decision === 'approve') {
          const shiftIds = (await overlappingShifts(ctx, dir, [leave])).get(l.Id) ?? [];
          if (shiftIds.length) {
            const rosters = (await ctx.client.queryAll<DeputyRoster>('Roster', { search: [{ field: 'Id', type: 'in', data: shiftIds }] })).records;
            for (const r of rosters) {
              const s = await mapShift(r, dir, false);
              warnings.push(`${mapped.employee} is still scheduled ${describeTimes(s.start, s.end)} at ${s.location} (shift ${r.Id}); approving leaves the shift in place.`);
            }
          }
        }
        const pending: Pending = { kind: 'leave_respond', id: l.Id, status: args.decision === 'approve' ? 1 : 2, ...(comment ? { comment } : {}), label: summary };
        return previewResult(ctx, `${args.decision}_leave`, summary, pending, { changes, warnings });
      },
    }),
  ];
}
