// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Deputy-specific helpers shared by the tools: location scope, date ranges,
 * name lookups and mapping Deputy records to the shapes the tools return.
 */

import { z } from 'zod';
import type {
  DeputyArea,
  DeputyClient,
  DeputyCompany,
  DeputyEmployee,
  DeputyLeave,
  DeputyRoster,
  DeputyTimesheet,
  SearchClause,
} from './client.js';
import type { DeputyConfig } from './config.js';
import { ToolError } from './lib/errors.js';
import { cleanText, round2, untrustedText, untrustedTextSchema } from './lib/format.js';
import type { PreviewStore } from './lib/preview.js';
import { addDays, dateSchema, daysInclusive, offsetOfIso, todayIn, unixToIso, unixToLocalDate } from './lib/time.js';

export interface ToolContext {
  client: DeputyClient;
  config: DeputyConfig;
  previews: PreviewStore;
  now: () => Date;
}

// ----- Shared input schemas -----

export const locationIdSchema = z
  .union([z.number().int().positive(), z.literal('all')])
  .optional()
  .describe(
    'Location id from deputy_locations_list, or "all". Omitted: the default location (DEPUTY_DEFAULT_LOCATION_ID) if one is set, otherwise all locations.',
  );

export const fromSchema = dateSchema.optional();
export const toSchema = dateSchema.optional();
export const limitSchema = (dflt: number, max = 100) =>
  z.number().int().min(1).max(max).default(dflt).describe(`Results per page (1-${max}, default ${dflt}).`);
export const cursorSchema = z.string().max(200).optional().describe('next_cursor from the previous page.');

// ----- Date ranges -----

export interface DateRange {
  from: string;
  to: string;
}

/**
 * Resolves an optional from/to pair. `defaults` are day offsets from today
 * (in DEPUTY_TIMEZONE, or UTC). Rejects reversed or over-long ranges.
 */
export function resolveRange(
  ctx: ToolContext,
  from: string | undefined,
  to: string | undefined,
  defaults: { fromOffset: number; toOffset: number },
  maxDays: number,
): DateRange {
  const today = todayIn(ctx.config.timeZone, ctx.now());
  const f = from ?? (to ? addDays(to, defaults.fromOffset - defaults.toOffset) : addDays(today, defaults.fromOffset));
  const t = to ?? addDays(f, defaults.toOffset - defaults.fromOffset);
  if (t < f) {
    throw new ToolError('"to" is before "from".', { field: 'to', validValues: `A date on or after ${f}` });
  }
  const days = daysInclusive(f, t);
  if (days > maxDays) {
    throw new ToolError(`The date range is ${days} days; this tool handles up to ${maxDays}.`, {
      field: 'to',
      nextStep: `Split the request into ranges of ${maxDays} days or fewer.`,
    });
  }
  return { from: f, to: t };
}

/** Resource API clauses for a Date field within a range. */
export function dateClauses(field: string, range: DateRange): SearchClause[] {
  return [
    { field, type: 'ge', data: range.from },
    { field, type: 'le', data: range.to },
  ];
}

/** The YYYY-MM-DD part of a Deputy date or ISO string. */
export function datePart(s: string | null | undefined): string | undefined {
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined;
}

// ----- Directory: names for ids, loaded once per tool call -----

export interface LocationInfo {
  id: number;
  name: string;
  code?: string;
  active: boolean;
  isWorkplace: boolean;
  parentId?: number;
}

export interface AreaInfo {
  id: number;
  name: string;
  locationId: number;
  active: boolean;
}

export class Directory {
  private locations?: Map<number, LocationInfo>;
  private areas?: Map<number, AreaInfo>;
  private readonly employees = new Map<number, DeputyEmployee>();
  /** UTC offset per location, learned from *Localized timestamps. */
  readonly offsets = new Map<number, number>();

  constructor(private readonly client: DeputyClient) {}

  async loadLocations(): Promise<Map<number, LocationInfo>> {
    if (this.locations) return this.locations;
    const [companies, areas] = await Promise.all([
      this.client.queryAll<DeputyCompany>('Company', { sort: { Id: 'asc' } }),
      this.client.queryAll<DeputyArea>('OperationalUnit', { sort: { Id: 'asc' } }),
    ]);
    this.locations = new Map(
      companies.records.map((c) => [
        c.Id,
        {
          id: c.Id,
          name: cleanText(c.CompanyName || c.TradingName || `Location ${c.Id}`, 120),
          ...(c.Code ? { code: cleanText(c.Code, 40) } : {}),
          active: c.Active !== false,
          isWorkplace: c.IsWorkplace === undefined ? true : Boolean(c.IsWorkplace),
          ...(c.ParentCompany ? { parentId: c.ParentCompany } : {}),
        },
      ]),
    );
    this.areas = new Map(
      areas.records.map((a) => [
        a.Id,
        { id: a.Id, name: cleanText(a.OperationalUnitName || `Area ${a.Id}`, 120), locationId: a.Company, active: a.Active !== false },
      ]),
    );
    return this.locations;
  }

  async loadAreas(): Promise<Map<number, AreaInfo>> {
    await this.loadLocations();
    return this.areas!;
  }

  async location(id: number): Promise<LocationInfo | undefined> {
    return (await this.loadLocations()).get(id);
  }

  async area(id: number): Promise<AreaInfo | undefined> {
    return (await this.loadAreas()).get(id);
  }

  /** Throws a helpful error when a location id doesn't exist. */
  async requireLocation(id: number, field = 'location_id'): Promise<LocationInfo> {
    const all = await this.loadLocations();
    const loc = all.get(id);
    if (!loc) {
      throw new ToolError(`There is no location with id ${id}.`, {
        field,
        validValues: listValues([...all.values()].filter((l) => l.active).map((l) => `${l.id} (${l.name})`)),
        nextStep: 'Use an id from deputy_locations_list.',
      });
    }
    return loc;
  }

  async requireArea(id: number, field = 'area_id'): Promise<AreaInfo> {
    const all = await this.loadAreas();
    const area = all.get(id);
    if (!area) {
      throw new ToolError(`There is no area with id ${id}.`, {
        field,
        validValues: listValues([...all.values()].filter((a) => a.active).map((a) => `${a.id} (${a.name})`)),
        nextStep: 'Use an area id from deputy_locations_list.',
      });
    }
    return area;
  }

  /** Area ids belonging to the given locations. */
  async areaIdsFor(locationIds: number[]): Promise<number[]> {
    const set = new Set(locationIds);
    return [...(await this.loadAreas()).values()].filter((a) => set.has(a.locationId)).map((a) => a.id);
  }

  /** Loads employees by id (one query for all unknown ids). */
  async loadEmployees(ids: Iterable<number>): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => id > 0 && !this.employees.has(id));
    for (let i = 0; i < missing.length; i += 400) {
      const chunk = missing.slice(i, i + 400);
      const { records } = await this.client.queryAll<DeputyEmployee>('Employee', {
        search: [{ field: 'Id', type: 'in', data: chunk }],
      });
      for (const e of records) this.employees.set(e.Id, e);
    }
  }

  rememberEmployees(list: DeputyEmployee[]): void {
    for (const e of list) this.employees.set(e.Id, e);
  }

  employee(id: number): DeputyEmployee | undefined {
    return this.employees.get(id);
  }

  employeeName(id: number | null | undefined, fallback?: string): string | null {
    if (!id) return null;
    const e = this.employees.get(id);
    if (e) return employeeDisplayName(e);
    return fallback ? cleanText(fallback, 120) : `Employee ${id}`;
  }

  async requireEmployee(id: number, field = 'employee_id'): Promise<DeputyEmployee> {
    await this.loadEmployees([id]);
    const e = this.employees.get(id);
    if (!e) {
      throw new ToolError(`There is no employee with id ${id}.`, {
        field,
        nextStep: 'Find the id with deputy_employees_search.',
      });
    }
    return e;
  }

  learnOffset(locationId: number | undefined, iso: string | null | undefined): void {
    if (!locationId || this.offsets.has(locationId)) return;
    const off = offsetOfIso(iso);
    if (off !== undefined) this.offsets.set(locationId, off);
  }
}

export function employeeDisplayName(e: DeputyEmployee): string {
  return cleanText(e.DisplayName || [e.FirstName, e.LastName].filter(Boolean).join(' ') || `Employee ${e.Id}`, 120);
}

function listValues(values: string[]): string {
  if (values.length <= 25) return values.join(', ');
  return values.slice(0, 25).join(', ') + `, and ${values.length - 25} more`;
}

// ----- Location scope -----

export interface Scope {
  /** Null means every location. */
  locationIds: number[] | null;
  /** Area ids for the scoped locations (null for every location). */
  areaIds: number[] | null;
  label: string;
}

export async function resolveScope(
  ctx: ToolContext,
  dir: Directory,
  locationId: number | 'all' | undefined,
): Promise<Scope> {
  const id = locationId === undefined ? ctx.config.defaultLocationId : locationId === 'all' ? undefined : locationId;
  if (id === undefined) return { locationIds: null, areaIds: null, label: 'all locations' };
  const loc = await dir.requireLocation(id);
  const areaIds = await dir.areaIdsFor([id]);
  return { locationIds: [id], areaIds, label: loc.name };
}

/** Clauses restricting a resource to the scope's areas (or nothing for all locations). */
export function areaClause(scope: Scope, field = 'OperationalUnit'): SearchClause[] {
  if (!scope.areaIds) return [];
  // A location with no areas can't have shifts or timesheets; -1 matches nothing.
  return [{ field, type: 'in', data: scope.areaIds.length ? scope.areaIds : [-1] }];
}

// ----- Output shapes -----

export const shiftSchema = z.object({
  id: z.number(),
  date: z.string().nullable(),
  start: z.string(),
  end: z.string(),
  hours: z.number(),
  cost: z.number().nullable(),
  location_id: z.number().nullable(),
  location: z.string().nullable(),
  area_id: z.number().nullable(),
  area: z.string().nullable(),
  employee_id: z.number().nullable(),
  employee: z.string().nullable(),
  published: z.boolean(),
  open: z.boolean().describe('Offered to staff as an open shift.'),
  meal_break_minutes: z.number().optional(),
  confirm_status: z.string().optional(),
  swap_status: z.string().optional(),
  timesheet_id: z.number().nullable().optional(),
  untrusted_text: untrustedTextSchema,
});
export type ShiftOut = z.infer<typeof shiftSchema>;

const CONFIRM = ['not_required', 'required', 'confirmed', 'declined'];
const SWAP: Record<number, string> = { 0: 'none', 4: 'pending_approval', 5: 'approved', 6: 'cancelled', 7: 'declined' };

/** Meal break minutes from Deputy's "Mealbreak" time-of-day string (e.g. "...T00:30:00+10:00"). */
export function mealBreakMinutes(v: string | null | undefined): number {
  if (!v) return 0;
  const m = /T(\d{2}):(\d{2})/.exec(v) ?? /^(\d{2}):(\d{2})/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

export async function mapShift(r: DeputyRoster, dir: Directory, detailed: boolean): Promise<ShiftOut> {
  const areas = await dir.loadAreas();
  const locations = await dir.loadLocations();
  const meta = r._DPMetaData?.OperationalUnitInfo;
  const areaId = r.OperationalUnit ?? meta?.Id ?? null;
  const area = areaId ? areas.get(areaId) : undefined;
  const locationId = area?.locationId ?? meta?.Company ?? null;
  dir.learnOffset(locationId ?? undefined, r.StartTimeLocalized);
  const offset = locationId ? dir.offsets.get(locationId) : undefined;
  const employeeId = r.Employee && r.Employee > 0 ? r.Employee : null;
  const out: ShiftOut = {
    id: r.Id,
    date: datePart(r.Date) ?? (r.StartTime ? unixToLocalDate(r.StartTime, offset ?? 0) : null),
    start: r.StartTimeLocalized ?? unixToIso(r.StartTime, offset ?? 0),
    end: r.EndTimeLocalized ?? unixToIso(r.EndTime, offset ?? 0),
    hours: round2(r.TotalTime ?? (r.EndTime - r.StartTime) / 3600),
    cost: typeof r.Cost === 'number' ? round2(r.Cost) : null,
    location_id: locationId,
    location: (locationId ? locations.get(locationId)?.name : undefined) ?? (meta?.CompanyName ? cleanText(meta.CompanyName, 120) : null),
    area_id: areaId,
    area: area?.name ?? (meta?.OperationalUnitName ? cleanText(meta.OperationalUnitName, 120) : null),
    employee_id: employeeId,
    employee: dir.employeeName(employeeId, r._DPMetaData?.EmployeeInfo?.DisplayName),
    published: Boolean(r.Published),
    open: Boolean(r.Open),
  };
  if (detailed) {
    out.meal_break_minutes = mealBreakMinutes(r.Mealbreak);
    out.confirm_status = CONFIRM[r.ConfirmStatus ?? 0] ?? String(r.ConfirmStatus);
    out.swap_status = SWAP[r.SwapStatus ?? 0] ?? String(r.SwapStatus);
    out.timesheet_id = r.MatchedByTimesheet || null;
    const text = untrustedText({ comment: r.Comment, warning: r.Warning });
    if (text) out.untrusted_text = text;
  }
  return out;
}

export const timesheetSchema = z.object({
  id: z.number(),
  date: z.string().nullable(),
  start: z.string(),
  end: z.string().nullable(),
  hours: z.number(),
  cost: z.number().nullable(),
  employee_id: z.number(),
  employee: z.string().nullable(),
  location_id: z.number().nullable(),
  location: z.string().nullable(),
  area_id: z.number().nullable(),
  area: z.string().nullable(),
  status: z.enum(['in_progress', 'pending_approval', 'approved', 'discarded']),
  pay_approved: z.boolean(),
  exported: z.boolean(),
  shift_id: z.number().nullable(),
  disputed: z.boolean().optional(),
  is_leave: z.boolean().optional(),
  untrusted_text: untrustedTextSchema,
});
export type TimesheetOut = z.infer<typeof timesheetSchema>;

export function timesheetStatus(t: DeputyTimesheet): TimesheetOut['status'] {
  if (t.Discarded) return 'discarded';
  if (t.IsInProgress) return 'in_progress';
  return t.TimeApproved ? 'approved' : 'pending_approval';
}

export async function mapTimesheet(t: DeputyTimesheet, dir: Directory, detailed: boolean): Promise<TimesheetOut> {
  const areas = await dir.loadAreas();
  const locations = await dir.loadLocations();
  const meta = t._DPMetaData?.OperationalUnitInfo;
  const areaId = t.OperationalUnit ?? meta?.Id ?? null;
  const area = areaId ? areas.get(areaId) : undefined;
  const locationId = area?.locationId ?? meta?.Company ?? null;
  dir.learnOffset(locationId ?? undefined, t.StartTimeLocalized);
  const offset = (locationId ? dir.offsets.get(locationId) : undefined) ?? 0;
  const out: TimesheetOut = {
    id: t.Id,
    date: datePart(t.Date) ?? unixToLocalDate(t.StartTime, offset),
    start: t.StartTimeLocalized ?? unixToIso(t.StartTime, offset),
    end: t.IsInProgress || !t.EndTime ? null : (t.EndTimeLocalized ?? unixToIso(t.EndTime, offset)),
    hours: round2(t.TotalTime ?? 0),
    cost: typeof t.Cost === 'number' ? round2(t.Cost) : null,
    employee_id: t.Employee,
    employee: dir.employeeName(t.Employee, t._DPMetaData?.EmployeeInfo?.DisplayName),
    location_id: locationId,
    location: (locationId ? locations.get(locationId)?.name : undefined) ?? (meta?.CompanyName ? cleanText(meta.CompanyName, 120) : null),
    area_id: areaId,
    area: area?.name ?? (meta?.OperationalUnitName ? cleanText(meta.OperationalUnitName, 120) : null),
    status: timesheetStatus(t),
    pay_approved: Boolean(t.PayRuleApproved),
    exported: Boolean(t.Exported),
    shift_id: t.Roster || null,
  };
  if (detailed) {
    out.disputed = Boolean(t.Disputed);
    out.is_leave = Boolean(t.IsLeave);
    const text = untrustedText({ employee_comment: t.EmployeeComment, supervisor_comment: t.SupervisorComment });
    if (text) out.untrusted_text = text;
  }
  return out;
}

export const LEAVE_STATUS: Record<number, string> = {
  0: 'pending',
  1: 'approved',
  2: 'declined',
  3: 'cancelled',
  4: 'date_approved',
  5: 'pay_approved',
};

export const leaveSchema = z.object({
  id: z.number(),
  employee_id: z.number(),
  employee: z.string().nullable(),
  location_id: z.number().nullable(),
  location: z.string().nullable(),
  start: z.string().nullable(),
  end: z.string().nullable(),
  date_start: z.string().nullable(),
  date_end: z.string().nullable(),
  hours: z.number().nullable(),
  status: z.string(),
  leave_type_id: z.number().nullable(),
  overlapping_shift_ids: z.array(z.number()).optional(),
  untrusted_text: untrustedTextSchema,
});
export type LeaveOut = z.infer<typeof leaveSchema>;

export async function mapLeave(l: DeputyLeave, dir: Directory, detailed: boolean): Promise<LeaveOut> {
  const locations = await dir.loadLocations();
  const offset = (l.Company ? dir.offsets.get(l.Company) : undefined) ?? offsetOfIso(l.StartTimeLocalized) ?? 0;
  const out: LeaveOut = {
    id: l.Id,
    employee_id: l.Employee,
    employee: dir.employeeName(l.Employee),
    location_id: l.Company ?? null,
    location: l.Company ? (locations.get(l.Company)?.name ?? null) : null,
    start: l.StartTimeLocalized ?? (l.Start ? unixToIso(l.Start, offset) : null),
    end: l.EndTimeLocalized ?? (l.End ? unixToIso(l.End, offset) : null),
    date_start: datePart(l.DateStart) ?? null,
    date_end: datePart(l.DateEnd) ?? null,
    hours: typeof l.TotalHours === 'number' ? round2(l.TotalHours) : null,
    status: LEAVE_STATUS[l.Status] ?? String(l.Status),
    leave_type_id: l.LeaveRule ?? null,
  };
  if (detailed) {
    const text = untrustedText({ comment: l.Comment, approval_comment: l.ApprovalComment });
    if (text) out.untrusted_text = text;
  }
  return out;
}

/** Unix window covering a leave request (falls back to whole local dates). */
export function leaveWindow(l: DeputyLeave, offsetMin: number): { start: number; end: number } | undefined {
  if (l.Start && l.End) return { start: l.Start, end: l.End };
  const ds = datePart(l.DateStart);
  const de = datePart(l.DateEnd) ?? ds;
  if (!ds || !de) return undefined;
  const start = Date.parse(ds + 'T00:00:00Z') / 1000 - offsetMin * 60;
  const end = Date.parse(addDays(de, 1) + 'T00:00:00Z') / 1000 - offsetMin * 60;
  return { start, end };
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** "Sat 19 Dec 15:00–21:00" from ISO timestamps with offsets (local wall time). */
export function describeTimes(startIso: string, endIso: string): string {
  const s = startIso.slice(0, 16);
  const e = endIso.slice(0, 16);
  const d = new Date(s.slice(0, 10) + 'T00:00:00Z');
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const endDay = e.slice(0, 10) !== s.slice(0, 10) ? ' (next day)' : '';
  return `${day} ${s.slice(11, 16)}–${e.slice(11, 16)}${endDay}`;
}
