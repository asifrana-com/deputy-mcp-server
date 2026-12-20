// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * A contract mock of the parts of Deputy's API this server uses, built from
 * Deputy's public docs (developer.deputy.com). It serves the invented world in
 * test/fixtures/world.ts through a fetch-compatible function, so tests run the
 * real client code end to end without a network.
 */

import { buildWorld, localized, OFFSET, rosterRecord, TOKEN, type World } from '../fixtures/world.js';

type Rec = Record<string, unknown>;

interface Clause {
  field: string;
  type: string;
  data: unknown;
}

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

const RESOURCES: Record<string, keyof World> = {
  Company: 'companies',
  OperationalUnit: 'areas',
  Employee: 'employees',
  Roster: 'rosters',
  Timesheet: 'timesheets',
  Leave: 'leave',
  EmployeeAvailability: 'availability',
};

export class MockDeputy {
  world: World = buildWorld();
  readonly requests: RecordedRequest[] = [];
  private failures: { match: string; status: number; headers?: Record<string, string>; body?: unknown; times: number }[] = [];
  private nextRosterId = 3000;
  private nextMemoId = 1;
  token = TOKEN;

  /** Make the next `times` requests whose path contains `match` fail with `status`. */
  failNext(match: string, status: number, opts: { headers?: Record<string, string>; body?: unknown; times?: number } = {}): void {
    this.failures.push({ match, status, headers: opts.headers, body: opts.body, times: opts.times ?? 1 });
  }

  /** Count of recorded requests whose path contains `match` (and method, if given). */
  count(match: string, method?: string): number {
    return this.requests.filter((r) => r.path.includes(match) && (!method || r.method === method)).length;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    const body = rawBody ? (JSON.parse(rawBody) as unknown) : undefined;
    const path = url.pathname + url.search;
    this.requests.push({ method, path, body });

    const headers = new Headers(init?.headers);
    if (headers.get('authorization') !== `Bearer ${this.token}`) {
      return json(401, { error: { code: 401, message: 'Invalid or expired token' } });
    }
    const failure = this.failures.find((f) => path.includes(f.match) && f.times > 0);
    if (failure) {
      failure.times--;
      this.failures = this.failures.filter((f) => f.times > 0);
      return json(failure.status, failure.body ?? { error: { code: failure.status, message: `Injected ${failure.status}` } }, failure.headers);
    }
    try {
      return this.route(method, url, body);
    } catch (err) {
      return json(500, { error: { code: 500, message: (err as Error).message } });
    }
  };

  private route(method: string, url: URL, body: unknown): Response {
    const p = url.pathname;
    let m: RegExpExecArray | null;
    if (method === 'GET' && p === '/api/v1/me') {
      return json(200, { Login: 'manager@example.test', Name: 'Morgan Manager', UserId: 1, EmployeeId: 900, Company: 1 });
    }
    if (method === 'POST' && (m = /^\/api\/v1\/resource\/(\w+)\/QUERY$/.exec(p))) {
      return this.query(m[1]!, (body ?? {}) as Rec);
    }
    if (method === 'GET' && (m = /^\/api\/v1\/resource\/(\w+)\/(\d+)$/.exec(p))) {
      const rec = this.table(m[1]!)?.find((r) => r.Id === Number(m![2]));
      return rec ? json(200, rec) : json(404, { error: { code: 404, message: 'Record not found' } });
    }
    if (method === 'POST' && (m = /^\/api\/v1\/resource\/Leave\/(\d+)$/.exec(p))) {
      const rec = this.world.leave.find((r) => r.Id === Number(m![1]));
      if (!rec) return json(404, { error: { code: 404, message: 'Record not found' } });
      Object.assign(rec, body as Rec);
      return json(200, rec);
    }
    if (method === 'POST' && p === '/api/v1/supervise/roster') return this.saveRoster(body as Rec);
    if (method === 'POST' && p === '/api/v1/supervise/roster/publish') {
      const ids = ((body as Rec).intRosterArray as number[]) ?? [];
      const out = [];
      for (const id of ids) {
        const r = this.world.rosters.find((x) => x.Id === id);
        if (r) {
          r.Published = true;
          out.push(r);
        }
      }
      return json(200, out);
    }
    if (method === 'POST' && p === '/api/v1/supervise/timesheet/approve') {
      const t = this.world.timesheets.find((x) => x.Id === (body as Rec).intTimesheetId);
      if (!t) return json(404, { error: { code: 404, message: 'Timesheet not found' } });
      if (t.IsInProgress) return json(400, { error: { code: 400, message: 'Timesheet is still in progress' } });
      if (t.Discarded) return json(412, { error: { code: 412, message: 'Timesheet has been discarded' } });
      t.TimeApproved = true;
      return json(200, t);
    }
    if (method === 'PUT' && p === '/api/v1/supervise/memo') {
      const memo = { Id: this.nextMemoId++, ...(body as Rec) };
      this.world.memos.push(memo);
      return json(200, memo);
    }
    if (method === 'GET' && p === '/api/v2/metrics/raw') {
      const areas = (url.searchParams.get('areas') ?? '').split(',').map(Number);
      const types = (url.searchParams.get('types') ?? '').split(',');
      const start = Number(url.searchParams.get('start'));
      const end = Number(url.searchParams.get('end'));
      const data = this.world.metrics.filter(
        (x) => areas.includes(x.area as number) && types.includes(x.type as string) && (x.timestamp as number) >= start && (x.timestamp as number) < end,
      );
      return json(200, { success: true, data });
    }
    return json(404, { error: { code: 404, message: `No route for ${method} ${p}` } });
  }

  private table(resource: string): Rec[] | undefined {
    const key = RESOURCES[resource];
    return key ? (this.world[key] as Rec[]) : undefined;
  }

  private query(resource: string, body: Rec): Response {
    const rows = this.table(resource);
    if (!rows) return json(400, { error: { code: 400, message: `Unknown resource ${resource}` } });
    const clauses = Object.values((body.search ?? {}) as Record<string, Clause>);
    for (const c of clauses) {
      if (!c || typeof c.field !== 'string' || typeof c.type !== 'string') {
        return json(400, { error: { code: 400, message: 'Malformed search clause' } });
      }
    }
    let out = rows.filter((r) => clauses.every((c) => matches(r[c.field], c)));
    const sort = (body.sort ?? {}) as Record<string, 'asc' | 'desc'>;
    for (const [field, dir] of Object.entries(sort).reverse()) {
      out = [...out].sort((a, b) => compare(a[field], b[field]) * (dir === 'desc' ? -1 : 1));
    }
    const start = Number(body.start ?? 0);
    const max = Math.min(Number(body.max ?? 500), 500);
    return json(200, structuredClone(out.slice(start, start + max)));
  }

  private saveRoster(b: Rec): Response {
    const start = Number(b.intStartTimestamp);
    const end = Number(b.intEndTimestamp);
    if (!start || !end || end <= start) return json(400, { error: { code: 400, message: 'Invalid start or end time' } });
    const area = this.world.areas.find((a) => a.Id === b.intOpunitId);
    if (!area) return json(400, { error: { code: 400, message: 'Invalid operational unit' } });
    const employee = Number(b.intRosterEmployee ?? 0);
    if (employee && !this.world.employees.some((e) => e.Id === employee)) return json(400, { error: { code: 400, message: 'Invalid employee' } });
    const fields = {
      start,
      end,
      area: area.Id as number,
      employee,
      breakMin: Number(b.intMealbreakMinute ?? 0),
      published: Boolean(b.blnPublish),
      open: Boolean(b.blnOpen),
      comment: String(b.strComment ?? ''),
    };
    if (b.intRosterId) {
      const i = this.world.rosters.findIndex((r) => r.Id === b.intRosterId);
      if (i < 0) return json(404, { error: { code: 404, message: 'Roster not found' } });
      const updated = rosterRecord(this.world, { id: b.intRosterId as number, ...fields });
      updated.MatchedByTimesheet = this.world.rosters[i]!.MatchedByTimesheet;
      this.world.rosters[i] = updated;
      return json(200, updated);
    }
    this.world.rosters.push(rosterRecord(this.world, { id: this.nextRosterId++, ...fields }));
    // Deputy documents an empty response body for a new shift.
    return new Response(null, { status: 200 });
  }
}

function matches(value: unknown, c: Clause): boolean {
  const data = c.data;
  const v = normalise(value, data);
  switch (c.type) {
    case 'eq':
      return v === normalise(data, data) || (data === 0 && (value === null || value === undefined));
    case 'ne':
      return v !== normalise(data, data);
    case 'gt':
      return compare(v, data) > 0;
    case 'lt':
      return compare(v, data) < 0;
    case 'ge':
      return compare(v, data) >= 0;
    case 'le':
      return compare(v, data) <= 0;
    case 'in':
      return Array.isArray(data) && data.some((d) => normalise(value, d) === d);
    case 'not in':
      return Array.isArray(data) && !data.some((d) => normalise(value, d) === d);
    case 'contains':
      return typeof value === 'string' && value.toLowerCase().includes(String(data).toLowerCase());
    case 'starts':
      return typeof value === 'string' && value.toLowerCase().startsWith(String(data).toLowerCase());
    case 'is':
      return value === null || value === undefined;
    case 'is not':
      return value !== null && value !== undefined;
    default:
      throw new Error(`Unsupported search type ${c.type}`);
  }
}

/** Deputy compares Date fields by calendar date when given YYYY-MM-DD, and booleans as booleans. */
function normalise(value: unknown, against: unknown): unknown {
  if (typeof value === 'string' && typeof against === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(against)) return value.slice(0, 10);
  if (typeof against === 'boolean') return Boolean(value);
  return value;
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b)) a = a.slice(0, 10);
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  return (a as number | string) < (b as number | string) ? -1 : 1;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export { OFFSET, localized };
