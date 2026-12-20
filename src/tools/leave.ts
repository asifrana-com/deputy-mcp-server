// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyEmployee, DeputyLeave, DeputyRoster, DeputyUnavailability, SearchClause } from '../client.js';
import {
  cursorSchema,
  Directory,
  datePart,
  fromSchema,
  leaveSchema,
  leaveWindow,
  limitSchema,
  locationIdSchema,
  mapLeave,
  overlaps,
  resolveRange,
  resolveScope,
  toSchema,
  type LeaveOut,
  type Scope,
  type ToolContext,
} from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { capNotice, paginate, responseFormatSchema, untrustedText, untrustedTextSchema } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { addDays, offsetMinutes, offsetOfIso, unixToIso, unixToLocalDate } from '../lib/time.js';

const LEAVE_CODES: Record<string, number[]> = {
  pending: [0],
  approved: [1, 4, 5],
  declined: [2],
  cancelled: [3],
};
const CAP = 2000;

export function leaveTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_leave_search',
      hints: readHints('Search leave requests'),
      description: [
        'Lists leave requests (time off) that overlap a date range, with the employee, dates, hours and status. By default it shows pending requests, the ones waiting for a manager.',
        'Each pending or approved request lists overlapping_shift_ids: shifts the person is still scheduled for during the leave, which usually need a new person.',
        'The range defaults to the 7 days before today through 60 days after it, and can span up to 366 days. Answer a request with deputy_leave_respond_preview (when writes are enabled).',
      ].join(' '),
      input: z.strictObject({
        status: z
          .enum(['pending', 'approved', 'declined', 'cancelled', 'all'])
          .default('pending')
          .describe('Filter by status. Default "pending".'),
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: 7 days ago.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: 60 days from today.'),
        location_id: locationIdSchema,
        employee_id: z.number().int().positive().optional().describe("Only this employee's leave."),
        limit: limitSchema(25, 100),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        status: z.string(),
        leave: z.array(leaveSchema),
        total: z.number(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: -7, toOffset: 60 }, 366);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const search: SearchClause[] = [
          { field: 'DateStart', type: 'le', data: range.to },
          { field: 'DateEnd', type: 'ge', data: range.from },
        ];
        if (args.status !== 'all') search.push({ field: 'Status', type: 'in', data: LEAVE_CODES[args.status] });
        if (args.employee_id) search.push({ field: 'Employee', type: 'eq', data: args.employee_id });
        const { records, capped } = await ctx.client.queryAll<DeputyLeave>('Leave', { search, sort: { DateStart: 'asc' } }, CAP);
        await dir.loadEmployees(records.map((l) => l.Employee));
        // Leave carries a location on most installs; fall back to the employee's primary location.
        const withLocation = records.map((l) => (l.Company ? l : { ...l, Company: dir.employee(l.Employee)?.Company }));
        const inScope = withLocation.filter((l) => !scope.locationIds || (l.Company !== undefined && scope.locationIds.includes(l.Company)));

        const active = inScope.filter((l) => [0, 1, 4, 5].includes(l.Status));
        const overlapsByLeave = await overlappingShifts(ctx, dir, active);
        const detailed = args.response_format === 'detailed';
        const out: LeaveOut[] = [];
        for (const l of inScope) {
          const mapped = await mapLeave(l, dir, detailed);
          const shiftIds = overlapsByLeave.get(l.Id);
          if (shiftIds) mapped.overlapping_shift_ids = shiftIds;
          out.push(mapped);
        }
        out.sort((a, b) => (a.date_start ?? '').localeCompare(b.date_start ?? '') || a.id - b.id);
        const page = paginate(out, args.limit, args.cursor, 'narrow the dates, or filter by location_id or employee_id');
        return {
          scope: scope.label,
          from: range.from,
          to: range.to,
          status: args.status,
          leave: page.items,
          total: out.length,
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(capped ? { notice: capNotice(records.length, CAP, 'Narrow the dates') } : page.notice ? { notice: page.notice } : {}),
        };
      },
    }),

    defineTool({
      name: 'deputy_availability_search',
      hints: readHints('Search staff unavailability'),
      description: [
        'Lists times staff have marked themselves unavailable in Deputy (one-off or recurring), in a date range.',
        'Use it before building or changing shifts: "who can\'t work Friday evening?". The range defaults to today plus 6 days and can span up to 31 days. Approved leave is separate: see deputy_leave_search.',
        'To check one shift against availability, leave and other shifts at once, use deputy_shift_candidates_find.',
      ].join(' '),
      input: z.strictObject({
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: today.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: from + 6 days.'),
        location_id: locationIdSchema.describe(
          'Only staff whose primary location is this one (id from deputy_locations_list), or "all". Omitted: the default location if set, otherwise all.',
        ),
        employee_id: z.number().int().positive().optional().describe("Only this employee's unavailability."),
        limit: limitSchema(50, 200),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        unavailability: z.array(
          z.object({
            id: z.number(),
            employee_id: z.number(),
            employee: z.string().nullable(),
            date: z.string(),
            start: z.string(),
            end: z.string(),
            recurring: z.boolean(),
            untrusted_text: untrustedTextSchema,
          }),
        ),
        total: z.number(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: 0, toOffset: 6 }, 31);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const start = Date.parse(addDays(range.from, -1) + 'T00:00:00Z') / 1000;
        const end = Date.parse(addDays(range.to, 2) + 'T00:00:00Z') / 1000;
        const search: SearchClause[] = [
          { field: 'StartTime', type: 'lt', data: end },
          { field: 'EndTime', type: 'gt', data: start },
        ];
        if (args.employee_id) search.push({ field: 'Employee', type: 'eq', data: args.employee_id });
        const staff = await staffIds(ctx, dir, scope);
        if (staff) search.push({ field: 'Employee', type: 'in', data: staff.length ? staff : [-1] });
        const { records, capped } = await ctx.client.queryAll<DeputyUnavailability>(
          'EmployeeAvailability',
          { search, sort: { StartTime: 'asc' } },
          CAP,
        );
        await dir.loadEmployees(records.map((u) => u.Employee));
        const detailed = args.response_format === 'detailed';
        const fallback = (unix: number) => (ctx.config.timeZone ? offsetMinutes(ctx.config.timeZone, unix * 1000) : 0);
        const rows = records
          .map((u) => {
            const offset = offsetOfIso(u.StartTimeLocalized) ?? fallback(u.StartTime);
            const startIso = u.StartTimeLocalized ?? unixToIso(u.StartTime, offset);
            const endIso = u.EndTimeLocalized ?? unixToIso(u.EndTime, offset);
            const date = datePart(u.Date) ?? startIso.slice(0, 10);
            const endDate = unixToLocalDate(u.EndTime - 1, offsetOfIso(endIso) ?? offset);
            const text = detailed ? untrustedText({ comment: u.Comment }) : undefined;
            return {
              row: {
                id: u.Id,
                employee_id: u.Employee,
                employee: dir.employeeName(u.Employee),
                date,
                start: startIso,
                end: endIso,
                recurring: u.Type === 1,
                ...(text ? { untrusted_text: text } : {}),
              },
              keep: date <= range.to && endDate >= range.from,
            };
          })
          .filter((x) => x.keep)
          .map((x) => x.row);
        const page = paginate(rows, args.limit, args.cursor, 'narrow the dates, or filter by location_id or employee_id');
        return {
          scope: scope.label,
          from: range.from,
          to: range.to,
          unavailability: page.items,
          total: rows.length,
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(capped ? { notice: capNotice(records.length, CAP, 'Narrow the dates') } : page.notice ? { notice: page.notice } : {}),
        };
      },
    }),
  ];
}

/** Ids of active staff whose primary location is in scope (null for all locations). */
async function staffIds(ctx: ToolContext, dir: Directory, scope: Scope): Promise<number[] | null> {
  if (!scope.locationIds) return null;
  const { records } = await ctx.client.queryAll<DeputyEmployee>(
    'Employee',
    { search: [{ field: 'Company', type: 'in', data: scope.locationIds }, { field: 'Active', type: 'eq', data: true }] },
    5000,
  );
  dir.rememberEmployees(records);
  return records.map((e) => e.Id);
}

/** For each leave request, the ids of that employee's shifts during it. */
export async function overlappingShifts(ctx: ToolContext, dir: Directory, leave: DeputyLeave[]): Promise<Map<number, number[]>> {
  const result = new Map<number, number[]>();
  if (!leave.length) return result;
  const windows = leave
    .map((l) => {
      const offset = (l.Company ? dir.offsets.get(l.Company) : undefined) ?? offsetOfIso(l.StartTimeLocalized) ?? (ctx.config.timeZone ? offsetMinutes(ctx.config.timeZone, Date.parse((datePart(l.DateStart) ?? '1970-01-01') + 'T12:00:00Z')) : 0);
      return { l, w: leaveWindow(l, offset) };
    })
    .filter((x): x is { l: DeputyLeave; w: { start: number; end: number } } => Boolean(x.w));
  if (!windows.length) return result;
  const minStart = Math.min(...windows.map((x) => x.w.start));
  const maxEnd = Math.max(...windows.map((x) => x.w.end));
  const employees = [...new Set(windows.map((x) => x.l.Employee))];
  const rosters: DeputyRoster[] = [];
  for (let i = 0; i < employees.length; i += 400) {
    const { records } = await ctx.client.queryAll<DeputyRoster>('Roster', {
      search: [
        { field: 'Employee', type: 'in', data: employees.slice(i, i + 400) },
        { field: 'StartTime', type: 'lt', data: maxEnd },
        { field: 'EndTime', type: 'gt', data: minStart },
      ],
      sort: { StartTime: 'asc' },
    });
    rosters.push(...records);
  }
  for (const { l, w } of windows) {
    result.set(
      l.Id,
      rosters.filter((r) => r.Employee === l.Employee && overlaps(r.StartTime, r.EndTime, w.start, w.end)).map((r) => r.Id),
    );
  }
  return result;
}
