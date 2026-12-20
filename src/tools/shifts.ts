// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyEmployee, DeputyLeave, DeputyRoster, DeputyTimesheet, DeputyUnavailability, SearchClause } from '../client.js';
import {
  areaClause,
  cursorSchema,
  dateClauses,
  Directory,
  employeeDisplayName,
  fromSchema,
  leaveWindow,
  limitSchema,
  locationIdSchema,
  mapShift,
  overlaps,
  resolveRange,
  resolveScope,
  shiftSchema,
  toSchema,
  type ShiftOut,
  type ToolContext,
} from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { ToolError } from '../lib/errors.js';
import { capNotice, paginate, responseFormatSchema, round2 } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { addDays, formatOffset, offsetMinutes, toUnix, unixToIso, unixToLocalDate, weekStart } from '../lib/time.js';

const SHIFT_CAP = 3000;
const GRACE_MINUTES = 5;
const WEEKLY_HOURS_WARNING = 40;

export function shiftTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_shifts_search',
      hints: readHints('Search shifts'),
      description: [
        'Lists scheduled shifts (Deputy "rosters") in a date range with times, hours, Deputy\'s cost estimate, area, location and who is assigned.',
        'Use it for "who is working Saturday?", "show Sam\'s shifts next week" or "what\'s still in draft?". Filter by location_id, area_id, employee_id and status: published, draft (not yet published), open (offered to staff) or unassigned (no employee, open or not).',
        'Dates are local to each location (YYYY-MM-DD); the range defaults to today plus 6 days and can span up to 31 days.',
        'Totals cover every matching shift, not just the current page. For actual worked hours use deputy_timesheets_search; for cost against sales use deputy_labour_summary.',
      ].join(' '),
      input: z.strictObject({
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: today.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: from + 6 days.'),
        location_id: locationIdSchema,
        area_id: z.number().int().positive().optional().describe('Only shifts in this area.'),
        employee_id: z.number().int().positive().optional().describe('Only this employee\'s shifts.'),
        status: z
          .enum(['all', 'published', 'draft', 'open', 'unassigned'])
          .default('all')
          .describe('Filter by shift state. Default "all".'),
        limit: limitSchema(50, 200),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        shifts: z.array(shiftSchema),
        totals: z.object({ shifts: z.number(), hours: z.number(), cost: z.number(), unassigned: z.number() }),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: 0, toOffset: 6 }, 31);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const search: SearchClause[] = [...dateClauses('Date', range)];
        if (args.area_id) {
          const area = await dir.requireArea(args.area_id);
          if (scope.locationIds && !scope.locationIds.includes(area.locationId)) {
            throw new ToolError(`Area ${args.area_id} (${area.name}) is not in ${scope.label}.`, {
              field: 'area_id',
              nextStep: 'Pass location_id "all", or an area from that location (see deputy_locations_list).',
            });
          }
          search.push({ field: 'OperationalUnit', type: 'eq', data: args.area_id });
        } else {
          search.push(...areaClause(scope));
        }
        if (args.employee_id) search.push({ field: 'Employee', type: 'eq', data: args.employee_id });
        if (args.status === 'published') search.push({ field: 'Published', type: 'eq', data: true });
        if (args.status === 'draft') search.push({ field: 'Published', type: 'eq', data: false });
        if (args.status === 'open') search.push({ field: 'Open', type: 'eq', data: true });
        if (args.status === 'unassigned') search.push({ field: 'Employee', type: 'eq', data: 0 });

        const { records, capped } = await ctx.client.queryAll<DeputyRoster>('Roster', { search, sort: { StartTime: 'asc' } }, SHIFT_CAP);
        await dir.loadEmployees(records.filter((r) => r.Employee && !r._DPMetaData?.EmployeeInfo?.DisplayName).map((r) => r.Employee!));
        const detailed = args.response_format === 'detailed';
        const shifts: ShiftOut[] = [];
        for (const r of records) shifts.push(await mapShift(r, dir, detailed));
        shifts.sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
        const page = paginate(shifts, args.limit, args.cursor, 'narrow the dates, or filter by location_id, area_id, employee_id or status');
        return {
          scope: scope.label,
          from: range.from,
          to: range.to,
          shifts: page.items,
          totals: totalsOf(shifts),
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(capped ? { notice: capNotice(records.length, SHIFT_CAP, 'Narrow the dates or pick a location') } : page.notice ? { notice: page.notice } : {}),
        };
      },
    }),

    defineTool({
      name: 'deputy_shifts_open_list',
      hints: readHints('List shifts that still need someone'),
      description: [
        'Lists shifts with nobody assigned in a date range, grouped by location, so you can see what still needs filling.',
        'Each shift is either "open" (published and offered to staff, who can claim it in the Deputy app) or an unassigned draft that staff can\'t see yet.',
        'The range defaults to today plus 13 days (up to 31). To find who could take one, pass its id to deputy_shift_candidates_find; to fill it, use deputy_shifts_assign_preview (when writes are enabled).',
      ].join(' '),
      input: z.strictObject({
        from: fromSchema.describe('First date (YYYY-MM-DD). Default: today.'),
        to: toSchema.describe('Last date (YYYY-MM-DD), inclusive. Default: from + 13 days.'),
        location_id: locationIdSchema,
        limit: limitSchema(50, 200),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        from: z.string(),
        to: z.string(),
        by_location: z.array(
          z.object({
            location_id: z.number().nullable(),
            location: z.string().nullable(),
            open: z.number(),
            unassigned_draft: z.number(),
            hours: z.number(),
          }),
        ),
        shifts: z.array(shiftSchema),
        total: z.number(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const range = resolveRange(ctx, args.from, args.to, { fromOffset: 0, toOffset: 13 }, 31);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const search: SearchClause[] = [...dateClauses('Date', range), { field: 'Employee', type: 'eq', data: 0 }, ...areaClause(scope)];
        const { records, capped } = await ctx.client.queryAll<DeputyRoster>('Roster', { search, sort: { StartTime: 'asc' } }, SHIFT_CAP);
        const detailed = args.response_format === 'detailed';
        const shifts: ShiftOut[] = [];
        for (const r of records) shifts.push(await mapShift(r, dir, detailed));
        shifts.sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
        const groups = new Map<string, { location_id: number | null; location: string | null; open: number; unassigned_draft: number; hours: number }>();
        for (const s of shifts) {
          const key = String(s.location_id);
          const g = groups.get(key) ?? { location_id: s.location_id, location: s.location, open: 0, unassigned_draft: 0, hours: 0 };
          if (s.open && s.published) g.open++;
          else g.unassigned_draft++;
          g.hours = round2(g.hours + s.hours);
          groups.set(key, g);
        }
        const page = paginate(shifts, args.limit, args.cursor, 'narrow the dates or pick a location_id');
        const notice = capped ? capNotice(records.length, SHIFT_CAP, 'Narrow the dates') : page.notice;
        return {
          scope: scope.label,
          from: range.from,
          to: range.to,
          by_location: [...groups.values()].sort((a, b) => (a.location ?? '').localeCompare(b.location ?? '')),
          shifts: page.items,
          total: shifts.length,
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(notice ? { notice } : {}),
        };
      },
    }),

    defineTool({
      name: 'deputy_staff_working_now',
      hints: readHints("See who's working right now"),
      description: [
        'Shows who is clocked in right now, who is late (a published shift started more than 5 minutes ago and they haven\'t clocked in), who starts within the next hour, and how many shifts running now have nobody assigned.',
        'Clock-ins come from in-progress timesheets; anyone clocked in without a scheduled shift is flagged, and a clock-in older than 16 hours is flagged as a likely missed clock-out.',
        'Use it for "who\'s on right now at Harbour Street?" or "is anyone late?". For a whole day or week use deputy_shifts_search instead.',
      ].join(' '),
      input: z.strictObject({
        location_id: locationIdSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        as_of: z.string(),
        scope: z.string(),
        clocked_in: z.array(
          z.object({
            employee_id: z.number(),
            employee: z.string().nullable(),
            location: z.string().nullable(),
            area: z.string().nullable(),
            clocked_in_at: z.string(),
            hours_so_far: z.number(),
            scheduled: z.boolean(),
            shift_id: z.number().nullable(),
            scheduled_end: z.string().nullable(),
            flag: z.string().optional(),
            timesheet_id: z.number().optional(),
          }),
        ),
        late: z.array(
          z.object({
            employee_id: z.number(),
            employee: z.string().nullable(),
            location: z.string().nullable(),
            area: z.string().nullable(),
            shift_id: z.number(),
            scheduled_start: z.string(),
            minutes_late: z.number(),
          }),
        ),
        starting_soon: z.array(
          z.object({
            employee_id: z.number(),
            employee: z.string().nullable(),
            location: z.string().nullable(),
            area: z.string().nullable(),
            shift_id: z.number(),
            scheduled_start: z.string(),
          }),
        ),
        unfilled_now: z.number(),
        counts: z.object({ clocked_in: z.number(), late: z.number(), starting_soon: z.number() }),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const scope = await resolveScope(ctx, dir, args.location_id);
        const nowMs = ctx.now().getTime();
        const now = Math.floor(nowMs / 1000);
        const [timesheets, rosters] = await Promise.all([
          ctx.client.queryAll<DeputyTimesheet>('Timesheet', {
            search: [{ field: 'IsInProgress', type: 'eq', data: true }, ...areaClause(scope)],
          }),
          ctx.client.queryAll<DeputyRoster>('Roster', {
            search: [
              { field: 'StartTime', type: 'le', data: now + 3600 },
              { field: 'EndTime', type: 'gt', data: now },
              ...areaClause(scope),
            ],
            sort: { StartTime: 'asc' },
          }),
        ]);
        const ts = timesheets.records.filter((t) => !t.Discarded);
        await dir.loadEmployees([...ts.map((t) => t.Employee), ...rosters.records.map((r) => r.Employee ?? 0)]);
        const shifts = new Map<number, ShiftOut>();
        for (const r of rosters.records) shifts.set(r.Id, await mapShift(r, dir, false));
        const rosterById = new Map(rosters.records.map((r) => [r.Id, r]));
        const areas = await dir.loadAreas();
        const locations = await dir.loadLocations();
        const clockedInEmployees = new Set<number>();
        const detailed = args.response_format === 'detailed';

        const clockedIn = ts.map((t) => {
          clockedInEmployees.add(t.Employee);
          const current =
            (t.Roster ? rosterById.get(t.Roster) : undefined) ??
            rosters.records.find((r) => r.Employee === t.Employee && r.StartTime <= now + 3600 && r.EndTime > now);
          const area = t.OperationalUnit ? areas.get(t.OperationalUnit) : undefined;
          const loc = area ? locations.get(area.locationId) : undefined;
          if (loc) dir.learnOffset(loc.id, t.StartTimeLocalized);
          const hours = round2((now - t.StartTime) / 3600);
          return {
            employee_id: t.Employee,
            employee: dir.employeeName(t.Employee, t._DPMetaData?.EmployeeInfo?.DisplayName),
            location: loc?.name ?? null,
            area: area?.name ?? null,
            clocked_in_at: t.StartTimeLocalized ?? unixToIso(t.StartTime, loc ? (dir.offsets.get(loc.id) ?? 0) : 0),
            hours_so_far: hours,
            scheduled: Boolean(current),
            shift_id: current?.Id ?? null,
            scheduled_end: current ? (shifts.get(current.Id)?.end ?? null) : null,
            ...(hours > 16 ? { flag: 'Clocked in over 16 hours ago; probably missed a clock-out.' } : !current ? { flag: 'Clocked in without a scheduled shift.' } : {}),
            ...(detailed ? { timesheet_id: t.Id } : {}),
          };
        });

        const late = [];
        const startingSoon = [];
        let unfilledNow = 0;
        for (const r of rosters.records) {
          const s = shifts.get(r.Id)!;
          const assigned = r.Employee && r.Employee > 0;
          if (!assigned) {
            if (r.StartTime <= now) unfilledNow++;
            continue;
          }
          if (!r.Published) continue;
          if (r.StartTime <= now - GRACE_MINUTES * 60 && !clockedInEmployees.has(r.Employee!) && !r.MatchedByTimesheet) {
            late.push({
              employee_id: r.Employee!,
              employee: s.employee,
              location: s.location,
              area: s.area,
              shift_id: r.Id,
              scheduled_start: s.start,
              minutes_late: Math.floor((now - r.StartTime) / 60),
            });
          } else if (r.StartTime > now && !clockedInEmployees.has(r.Employee!)) {
            startingSoon.push({ employee_id: r.Employee!, employee: s.employee, location: s.location, area: s.area, shift_id: r.Id, scheduled_start: s.start });
          }
        }

        const offset = ctx.config.timeZone
          ? offsetMinutes(ctx.config.timeZone, nowMs)
          : scope.locationIds && dir.offsets.has(scope.locationIds[0]!)
            ? dir.offsets.get(scope.locationIds[0]!)!
            : 0;
        return {
          as_of: offset ? unixToIso(now, offset).slice(0, 19) + formatOffset(offset) : unixToIso(now, 0),
          scope: scope.label,
          clocked_in: clockedIn.sort((a, b) => (a.location ?? '').localeCompare(b.location ?? '') || a.clocked_in_at.localeCompare(b.clocked_in_at)),
          late,
          starting_soon: startingSoon,
          unfilled_now: unfilledNow,
          counts: { clocked_in: clockedIn.length, late: late.length, starting_soon: startingSoon.length },
        };
      },
    }),

    defineTool({
      name: 'deputy_shift_candidates_find',
      hints: readHints('Find who could take a shift'),
      description: [
        'Suggests staff who could work a shift: active employees of the shift\'s location who are not already scheduled at that time, have not marked themselves unavailable, and are not on approved leave.',
        'Candidates are sorted by fewest hours already scheduled that week (Monday to Sunday), with warnings for pending leave, going over 40 scheduled hours, or a back-to-back shift. People who were left out are counted by reason.',
        'Pass shift_id for an existing (usually open) shift, or start, end and location_id for a shift that doesn\'t exist yet. Set include_other_locations to also consider staff whose primary location is elsewhere.',
        'Deputy\'s own rules (training, pay conditions) are not checked here; Deputy applies them when the shift is saved.',
      ].join(' '),
      input: z.strictObject({
        shift_id: z.number().int().positive().optional().describe('Id of an existing shift (from deputy_shifts_open_list or deputy_shifts_search).'),
        start: z.string().max(40).optional().describe('Start, when there is no shift_id: ISO 8601 with offset, e.g. 2026-12-19T15:00:00-05:00.'),
        end: z.string().max(40).optional().describe('End, when there is no shift_id. Same format as start.'),
        location_id: z.number().int().positive().optional().describe('Location, when there is no shift_id. Default: DEPUTY_DEFAULT_LOCATION_ID.'),
        include_other_locations: z.boolean().default(false).describe('Also consider employees whose primary location is another one.'),
        limit: limitSchema(10, 50),
        response_format: responseFormatSchema,
      }),
      output: z.object({
        shift: z.object({
          id: z.number().nullable(),
          location_id: z.number(),
          location: z.string(),
          area: z.string().nullable(),
          start: z.string(),
          end: z.string(),
          hours: z.number(),
          assigned_to: z.string().nullable(),
        }),
        candidates: z.array(
          z.object({
            employee_id: z.number(),
            employee: z.string(),
            primary_location: z.string().nullable(),
            hours_this_week: z.number(),
            hours_with_shift: z.number(),
            warnings: z.array(z.string()),
          }),
        ),
        excluded: z.object({ already_working: z.number(), unavailable: z.number(), on_leave: z.number() }),
        excluded_people: z.array(z.object({ employee_id: z.number(), employee: z.string(), reason: z.string() })).optional(),
        considered: z.number(),
        notice: z.string().optional(),
      }),
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        let start: number;
        let end: number;
        let locationId: number;
        let shiftHours: number;
        let shift: ShiftOut | undefined;
        let currentEmployee: number | undefined;
        if (args.shift_id) {
          const found = await ctx.client.query<DeputyRoster>('Roster', { search: [{ field: 'Id', type: 'eq', data: args.shift_id }], max: 1 });
          const r = found[0];
          if (!r) throw new ToolError(`There is no shift with id ${args.shift_id}.`, { field: 'shift_id', nextStep: 'Find shifts with deputy_shifts_open_list or deputy_shifts_search.' });
          shift = await mapShift(r, dir, false);
          if (!shift.location_id) throw new ToolError(`Shift ${args.shift_id} has no area, so its location is unknown.`, { field: 'shift_id' });
          start = r.StartTime;
          end = r.EndTime;
          locationId = shift.location_id;
          shiftHours = shift.hours;
          currentEmployee = r.Employee && r.Employee > 0 ? r.Employee : undefined;
        } else {
          if (!args.start || !args.end) {
            throw new ToolError('Give either shift_id, or start and end (with location_id).', {
              field: 'shift_id',
              nextStep: 'Find a shift id with deputy_shifts_open_list, or pass start and end like 2026-12-19T15:00:00-05:00.',
            });
          }
          start = toUnix(args.start, 'start', ctx.config.timeZone);
          end = toUnix(args.end, 'end', ctx.config.timeZone);
          if (end <= start) throw new ToolError('"end" must be after "start".', { field: 'end' });
          const loc = args.location_id ?? ctx.config.defaultLocationId;
          if (!loc) {
            throw new ToolError('Which location is the shift at?', { field: 'location_id', nextStep: 'Pass location_id (see deputy_locations_list).' });
          }
          locationId = (await dir.requireLocation(loc)).id;
          shiftHours = round2((end - start) / 3600);
        }
        const location = await dir.requireLocation(locationId);
        const offset = dir.offsets.get(locationId) ?? (ctx.config.timeZone ? offsetMinutes(ctx.config.timeZone, start * 1000) : 0);
        const shiftDate = shift?.date ?? unixToLocalDate(start, offset);

        // Everyone who could be asked.
        const empSearch: SearchClause[] = [{ field: 'Active', type: 'eq', data: true }];
        if (!args.include_other_locations) empSearch.push({ field: 'Company', type: 'eq', data: locationId });
        const employees = (await ctx.client.queryAll<DeputyEmployee>('Employee', { search: empSearch }, 3000)).records.filter(
          (e) => e.Id !== currentEmployee,
        );
        dir.rememberEmployees(employees);
        const ids = employees.map((e) => e.Id);
        const weekFrom = weekStart(shiftDate);
        const weekTo = addDays(weekFrom, 6);

        const chunks = <T>(fn: (chunk: number[]) => Promise<T[]>) => inChunks(ids, fn);
        const [busyRosters, weekRosters, unavail, leave] = await Promise.all([
          chunks((c) =>
            ctx.client
              .queryAll<DeputyRoster>('Roster', {
                search: [
                  { field: 'StartTime', type: 'lt', data: end + 3600 },
                  { field: 'EndTime', type: 'gt', data: start - 3600 },
                  { field: 'Employee', type: 'in', data: c },
                ],
              })
              .then((r) => r.records),
          ),
          chunks((c) =>
            ctx.client
              .queryAll<DeputyRoster>('Roster', {
                search: [...dateClauses('Date', { from: weekFrom, to: weekTo }), { field: 'Employee', type: 'in', data: c }],
              })
              .then((r) => r.records),
          ),
          chunks((c) =>
            ctx.client
              .queryAll<DeputyUnavailability>('EmployeeAvailability', {
                search: [
                  { field: 'StartTime', type: 'lt', data: end },
                  { field: 'EndTime', type: 'gt', data: start },
                  { field: 'Employee', type: 'in', data: c },
                ],
              })
              .then((r) => r.records),
          ),
          chunks((c) =>
            ctx.client
              .queryAll<DeputyLeave>('Leave', {
                search: [
                  { field: 'Employee', type: 'in', data: c },
                  { field: 'Status', type: 'in', data: [0, 1, 4, 5] },
                  { field: 'DateStart', type: 'le', data: unixToLocalDate(end, offset) },
                  { field: 'DateEnd', type: 'ge', data: unixToLocalDate(start, offset) },
                ],
              })
              .then((r) => r.records),
          ),
        ]);

        const locations = await dir.loadLocations();
        const excludedPeople: { employee_id: number; employee: string; reason: string }[] = [];
        const counts = { already_working: 0, unavailable: 0, on_leave: 0 };
        const candidates = [];
        for (const e of employees) {
          const name = employeeDisplayName(e);
          const mine = busyRosters.filter((r) => r.Employee === e.Id && r.Id !== args.shift_id);
          const clash = mine.find((r) => overlaps(r.StartTime, r.EndTime, start, end));
          if (clash) {
            counts.already_working++;
            const s = await mapShift(clash, dir, false);
            excludedPeople.push({ employee_id: e.Id, employee: name, reason: `Already scheduled ${s.start.slice(11, 16)}-${s.end.slice(11, 16)} (${s.area ?? 'unknown area'}, shift ${clash.Id}).` });
            continue;
          }
          if (unavail.some((u) => u.Employee === e.Id && overlaps(u.StartTime, u.EndTime, start, end))) {
            counts.unavailable++;
            excludedPeople.push({ employee_id: e.Id, employee: name, reason: 'Marked unavailable at that time.' });
            continue;
          }
          const myLeave = leave.filter((l) => {
            const w = leaveWindow(l, offset);
            return l.Employee === e.Id && w && overlaps(w.start, w.end, start, end);
          });
          if (myLeave.some((l) => l.Status !== 0)) {
            counts.on_leave++;
            excludedPeople.push({ employee_id: e.Id, employee: name, reason: 'On approved leave.' });
            continue;
          }
          const warnings: string[] = [];
          if (myLeave.length) warnings.push(`Has a pending leave request covering this time (leave id ${myLeave[0]!.Id}).`);
          const weekHours = round2(
            weekRosters.filter((r) => r.Employee === e.Id && r.Id !== args.shift_id).reduce((sum, r) => sum + (r.TotalTime ?? (r.EndTime - r.StartTime) / 3600), 0),
          );
          const after = round2(weekHours + shiftHours);
          if (after > WEEKLY_HOURS_WARNING) warnings.push(`Would have ${after} scheduled hours this week (over ${WEEKLY_HOURS_WARNING}).`);
          if (mine.some((r) => Math.abs(r.EndTime - start) < 1800 || Math.abs(end - r.StartTime) < 1800)) {
            warnings.push('Back-to-back with another shift (less than 30 minutes between them).');
          }
          if (e.Company !== locationId) warnings.push(`Primary location is ${e.Company ? (locations.get(e.Company)?.name ?? `location ${e.Company}`) : 'not set'}.`);
          candidates.push({
            employee_id: e.Id,
            employee: name,
            primary_location: e.Company ? (locations.get(e.Company)?.name ?? null) : null,
            hours_this_week: weekHours,
            hours_with_shift: after,
            warnings,
          });
        }
        candidates.sort(
          (a, b) =>
            Number(b.primary_location === location.name) - Number(a.primary_location === location.name) ||
            a.hours_this_week - b.hours_this_week ||
            a.employee.localeCompare(b.employee),
        );
        const shown = candidates.slice(0, args.limit);
        const startIso = shift?.start ?? unixToIso(start, offset);
        const endIso = shift?.end ?? unixToIso(end, offset);
        return {
          shift: {
            id: shift?.id ?? null,
            location_id: locationId,
            location: location.name,
            area: shift?.area ?? null,
            start: startIso,
            end: endIso,
            hours: shiftHours,
            assigned_to: shift?.employee ?? null,
          },
          candidates: shown,
          excluded: counts,
          ...(args.response_format === 'detailed' ? { excluded_people: excludedPeople } : {}),
          considered: employees.length,
          ...(candidates.length > shown.length
            ? { notice: `Showing ${shown.length} of ${candidates.length} candidates. Raise limit to see more.` }
            : candidates.length === 0 && !args.include_other_locations
              ? { notice: 'Nobody at this location is free. Try include_other_locations: true.' }
              : {}),
        };
      },
    }),
  ];
}

function totalsOf(shifts: ShiftOut[]) {
  return {
    shifts: shifts.length,
    hours: round2(shifts.reduce((s, x) => s + x.hours, 0)),
    cost: round2(shifts.reduce((s, x) => s + (x.cost ?? 0), 0)),
    unassigned: shifts.filter((s) => s.employee_id === null).length,
  };
}

async function inChunks<T>(ids: number[], fn: (chunk: number[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 400) out.push(...(await fn(ids.slice(i, i + 400))));
  return out;
}
