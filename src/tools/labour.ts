// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyMetric, DeputyRoster, DeputyTimesheet } from '../client.js';
import {
  areaClause,
  dateClauses,
  datePart,
  Directory,
  fromSchema,
  locationIdSchema,
  resolveRange,
  resolveScope,
  toSchema,
  type ToolContext,
} from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { UpstreamError } from '../lib/errors.js';
import { round2 } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { addDays, offsetMinutes, offsetOfIso, unixToLocalDate } from '../lib/time.js';

const RECORD_CAP = 5000;

const rowSchema = z.object({
  location_id: z.number().nullable().optional(),
  location: z.string().nullable().optional(),
  date: z.string().optional(),
  scheduled_hours: z.number(),
  scheduled_cost: z.number(),
  actual_hours: z.number(),
  actual_cost: z.number(),
  sales: z.number().nullable(),
  labour_pct: z.number().nullable().describe('Actual labour cost as a percentage of sales.'),
  scheduled_labour_pct: z.number().nullable().describe('Scheduled labour cost as a percentage of sales.'),
  timesheets_pending: z.number(),
  in_progress: z.number(),
});
type Row = z.infer<typeof rowSchema>;

export function labourTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_labour_summary',
      hints: readHints('Summarise labour hours, cost and sales'),
      description: [
        'Compares scheduled labour (shifts) with actual labour (timesheets) in hours and cost, and, where Deputy holds sales data, shows labour cost as a percentage of sales.',
        'Group by location (default), by day, or by location and day. The range defaults to the last 7 days including today and can span up to 62 days.',
        'Costs are Deputy\'s own estimates from the pay rates set up in Deputy, in the business\'s currency. Actual figures include timesheets that are not yet approved and leave out discarded and leave timesheets; the counts of pending and in-progress timesheets show how settled the numbers are.',
        'Sales come from Deputy\'s metrics (a connected point-of-sale system or uploaded figures); if there are none, sales and percentages are null.',
      ].join(' '),
      input: z.strictObject({
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: 6 days before to.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: today.'),
        location_id: locationIdSchema,
        group_by: z.enum(['location', 'day', 'location_day']).default('location').describe('How to group the rows. Default "location".'),
        include_sales: z.boolean().default(true).describe('Look up sales from Deputy metrics. Default true.'),
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        group_by: z.string(),
        rows: z.array(rowSchema),
        totals: rowSchema,
        notes: z.array(z.string()),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: -6, toOffset: 0 }, 62);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const areas = await dir.loadAreas();
        const locations = await dir.loadLocations();
        const search = [...dateClauses('Date', range), ...areaClause(scope)];
        const [rosters, timesheets] = await Promise.all([
          ctx.client.queryAll<DeputyRoster>('Roster', { search }, RECORD_CAP),
          ctx.client.queryAll<DeputyTimesheet>('Timesheet', { search }, RECORD_CAP),
        ]);
        const notes: string[] = [];

        const locOfArea = (areaId: number | undefined, metaCompany?: number) =>
          (areaId ? areas.get(areaId)?.locationId : undefined) ?? metaCompany ?? null;
        for (const r of rosters.records) dir.learnOffset(locOfArea(r.OperationalUnit, r._DPMetaData?.OperationalUnitInfo?.Company) ?? undefined, r.StartTimeLocalized);
        for (const t of timesheets.records) dir.learnOffset(locOfArea(t.OperationalUnit, t._DPMetaData?.OperationalUnitInfo?.Company) ?? undefined, t.StartTimeLocalized);
        const offsetFor = (locId: number | null, unix: number): number =>
          (locId ? dir.offsets.get(locId) : undefined) ?? (ctx.config.timeZone ? offsetMinutes(ctx.config.timeZone, unix * 1000) : 0);

        const rows = new Map<string, Row>();
        const keyOf = (locId: number | null, date: string) =>
          args.group_by === 'location' ? `L${locId}` : args.group_by === 'day' ? `D${date}` : `L${locId}|D${date}`;
        const rowFor = (locId: number | null, date: string): Row => {
          const key = keyOf(locId, date);
          let row = rows.get(key);
          if (!row) {
            row = {
              ...(args.group_by !== 'day'
                ? { location_id: locId, location: locId ? (locations.get(locId)?.name ?? `Location ${locId}`) : null }
                : {}),
              ...(args.group_by !== 'location' ? { date } : {}),
              ...emptyRow(),
            };
            rows.set(key, row);
          }
          return row;
        };
        const inRange = (date: string) => date >= range.from && date <= range.to;

        for (const r of rosters.records) {
          const locId = locOfArea(r.OperationalUnit, r._DPMetaData?.OperationalUnitInfo?.Company);
          const date = datePart(r.Date) ?? unixToLocalDate(r.StartTime, offsetFor(locId, r.StartTime));
          if (!inRange(date)) continue;
          const row = rowFor(locId, date);
          row.scheduled_hours += r.TotalTime ?? (r.EndTime - r.StartTime) / 3600;
          row.scheduled_cost += typeof r.Cost === 'number' ? r.Cost : 0;
        }
        let pending = 0;
        let inProgress = 0;
        for (const t of timesheets.records) {
          if (t.Discarded || t.IsLeave) continue;
          const locId = locOfArea(t.OperationalUnit, t._DPMetaData?.OperationalUnitInfo?.Company);
          const date = datePart(t.Date) ?? unixToLocalDate(t.StartTime, offsetFor(locId, t.StartTime));
          if (!inRange(date)) continue;
          const row = rowFor(locId, date);
          row.actual_hours += t.TotalTime ?? 0;
          row.actual_cost += typeof t.Cost === 'number' ? t.Cost : 0;
          if (t.IsInProgress) {
            row.in_progress++;
            inProgress++;
          } else if (!t.TimeApproved) {
            row.timesheets_pending++;
            pending++;
          }
        }

        let salesFound = false;
        if (args.include_sales) {
          const areaIds = scope.areaIds ?? [...areas.keys()];
          // Pad by a day each side so every time zone's local days are covered, then bucket by local date.
          const start = Date.parse(addDays(range.from, -1) + 'T00:00:00Z') / 1000;
          const end = Date.parse(addDays(range.to, 2) + 'T00:00:00Z') / 1000;
          let metrics: DeputyMetric[] = [];
          try {
            metrics = await ctx.client.metrics(areaIds, ['Sales'], start, end);
          } catch (err) {
            // Sales are optional: a missing metrics permission or endpoint shouldn't sink the labour figures.
            if (!(err instanceof UpstreamError) || ![400, 403, 404].includes(err.status)) throw err;
            notes.push(`Sales could not be read (Deputy answered ${err.status}), so sales and percentages are null.`);
          }
          for (const m of metrics) {
            if (m.state && m.state.toUpperCase() !== 'ACTUAL') continue;
            if (m.type && m.type.toLowerCase() !== 'sales') continue;
            if (typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
            const locId = locOfArea(m.area, m.location);
            if (scope.locationIds && (locId === null || !scope.locationIds.includes(locId))) continue;
            const ts = metricTimestamp(m.timestamp);
            if (ts === undefined) continue;
            const offset = typeof m.timestamp === 'string' ? (offsetOfIso(m.timestamp) ?? offsetFor(locId, ts)) : offsetFor(locId, ts);
            const date = unixToLocalDate(ts, offset);
            if (!inRange(date)) continue;
            const row = rowFor(locId, date);
            row.sales = (row.sales ?? 0) + m.value;
            salesFound = true;
          }
          if (!salesFound && !notes.length) notes.push('Deputy has no sales figures for this range and scope, so sales and percentages are null.');
        }

        const list = [...rows.values()].map(finish);
        list.sort(
          (a, b) => (a.location ?? '').localeCompare(b.location ?? '') || (a.date ?? '').localeCompare(b.date ?? ''),
        );
        const totals = finish(
          list.reduce((acc, r) => {
            acc.scheduled_hours += r.scheduled_hours;
            acc.scheduled_cost += r.scheduled_cost;
            acc.actual_hours += r.actual_hours;
            acc.actual_cost += r.actual_cost;
            if (r.sales !== null) acc.sales = (acc.sales ?? 0) + r.sales;
            acc.timesheets_pending += r.timesheets_pending;
            acc.in_progress += r.in_progress;
            return acc;
          }, emptyRow()),
        );
        notes.unshift("Costs are Deputy's estimates from the pay rates set in Deputy, in the business's currency.");
        if (pending) notes.push(`${pending} timesheet(s) are not approved yet, so actual figures may still change.`);
        if (inProgress) notes.push(`${inProgress} timesheet(s) are still in progress; their hours so far may be incomplete.`);
        if (rosters.capped || timesheets.capped) notes.push(`Stopped after ${RECORD_CAP} records; narrow the dates or pick a location for complete totals.`);
        return { scope: scope.label, from: range.from, to: range.to, group_by: args.group_by, rows: list, totals, notes };
      },
    }),
  ];
}

function emptyRow(): Row {
  return {
    scheduled_hours: 0,
    scheduled_cost: 0,
    actual_hours: 0,
    actual_cost: 0,
    sales: null,
    labour_pct: null,
    scheduled_labour_pct: null,
    timesheets_pending: 0,
    in_progress: 0,
  };
}

function finish(r: Row): Row {
  const sales = r.sales === null ? null : round2(r.sales);
  return {
    ...r,
    scheduled_hours: round2(r.scheduled_hours),
    scheduled_cost: round2(r.scheduled_cost),
    actual_hours: round2(r.actual_hours),
    actual_cost: round2(r.actual_cost),
    sales,
    labour_pct: sales && sales > 0 ? round2((r.actual_cost / sales) * 100) : null,
    scheduled_labour_pct: sales && sales > 0 ? round2((r.scheduled_cost / sales) * 100) : null,
  };
}

/** Metric timestamps may be unix seconds, unix milliseconds or ISO strings. */
export function metricTimestamp(v: string | number): number | undefined {
  if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v;
  if (/^\d+$/.test(v)) return metricTimestamp(Number(v));
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? undefined : Math.floor(ms / 1000);
}
