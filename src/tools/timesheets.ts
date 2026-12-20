// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyTimesheet, SearchClause } from '../client.js';
import {
  areaClause,
  cursorSchema,
  dateClauses,
  Directory,
  fromSchema,
  limitSchema,
  locationIdSchema,
  mapTimesheet,
  resolveRange,
  resolveScope,
  timesheetSchema,
  timesheetStatus,
  toSchema,
  type TimesheetOut,
  type ToolContext,
} from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { capNotice, paginate, responseFormatSchema, round2 } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';

const TIMESHEET_CAP = 3000;

export function timesheetTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_timesheets_search',
      hints: readHints('Search timesheets'),
      description: [
        'Lists timesheets (the hours people actually worked, from clocking in and out or entered by a manager) in a date range, with hours, cost, location, area, the shift they match and approval status.',
        'Status is in_progress (still clocked in), pending_approval, approved or discarded. "all" leaves out discarded timesheets.',
        'Use it for "which timesheets still need approving this week?" or "how many hours did Alex work?". The range defaults to the last 7 days including today and can span up to 31 days.',
        'Totals cover every matching timesheet, not just this page. Approve with deputy_timesheets_approve_preview (when writes are enabled).',
      ].join(' '),
      input: z.strictObject({
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: 6 days before to.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: today.'),
        location_id: locationIdSchema,
        employee_id: z.number().int().positive().optional().describe("Only this employee's timesheets."),
        status: z
          .enum(['all', 'pending_approval', 'approved', 'in_progress', 'discarded'])
          .default('all')
          .describe('Filter by status. Default "all" (everything except discarded).'),
        limit: limitSchema(50, 200),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        timesheets: z.array(timesheetSchema),
        totals: z.object({
          timesheets: z.number(),
          hours: z.number(),
          cost: z.number(),
          pending_approval: z.number(),
          in_progress: z.number(),
        }),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: -6, toOffset: 0 }, 31);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const search: SearchClause[] = [...dateClauses('Date', range), ...areaClause(scope)];
        if (args.employee_id) search.push({ field: 'Employee', type: 'eq', data: args.employee_id });
        if (args.status === 'in_progress') search.push({ field: 'IsInProgress', type: 'eq', data: true });
        if (args.status === 'approved') search.push({ field: 'TimeApproved', type: 'eq', data: true });
        if (args.status === 'pending_approval') search.push({ field: 'TimeApproved', type: 'eq', data: false });

        const { records, capped } = await ctx.client.queryAll<DeputyTimesheet>(
          'Timesheet',
          { search, sort: { StartTime: 'asc' } },
          TIMESHEET_CAP,
        );
        const wanted = records.filter((t) => {
          const s = timesheetStatus(t);
          return args.status === 'all' ? s !== 'discarded' : s === args.status;
        });
        await dir.loadEmployees(wanted.map((t) => t.Employee));
        const detailed = args.response_format === 'detailed';
        const out: TimesheetOut[] = [];
        for (const t of wanted) out.push(await mapTimesheet(t, dir, detailed));
        out.sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
        const page = paginate(out, args.limit, args.cursor, 'narrow the dates, or filter by location_id, employee_id or status');
        return {
          scope: scope.label,
          from: range.from,
          to: range.to,
          timesheets: page.items,
          totals: {
            timesheets: out.length,
            hours: round2(out.reduce((s, t) => s + t.hours, 0)),
            cost: round2(out.reduce((s, t) => s + (t.cost ?? 0), 0)),
            pending_approval: out.filter((t) => t.status === 'pending_approval').length,
            in_progress: out.filter((t) => t.status === 'in_progress').length,
          },
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(capped
            ? { notice: capNotice(records.length, TIMESHEET_CAP, 'Narrow the dates or pick a location') }
            : page.notice
              ? { notice: page.notice }
              : {}),
        };
      },
    }),
  ];
}
