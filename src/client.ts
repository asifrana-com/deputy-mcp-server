// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Deputy API client: base URL, bearer auth, the Resource API QUERY with paging,
 * the supervise endpoints used for writes, and the metrics endpoint for sales.
 * Docs: https://developer.deputy.com
 */

import type { DeputyConfig } from './config.js';
import { ToolError, type VendorAdvice } from './lib/errors.js';
import { HttpClient, type FetchLike } from './lib/http.js';
import type { Logger } from './lib/log.js';

/** One Resource API search clause. */
export interface SearchClause {
  field: string;
  type: 'eq' | 'ne' | 'gt' | 'lt' | 'ge' | 'le' | 'is' | 'is not' | 'in' | 'not in' | 'starts' | 'contains';
  data: unknown;
}

export interface QueryOptions {
  search?: SearchClause[];
  sort?: Record<string, 'asc' | 'desc'>;
  join?: string[];
}

/** Deputy's server-side cap on records per response. */
export const PAGE_SIZE = 500;

export interface QueryAllResult<T> {
  records: T[];
  /** True when more records existed than `maxRecords`. */
  capped: boolean;
}

// ----- Record shapes (only the fields this server uses) -----

export interface DpMeta {
  OperationalUnitInfo?: { Id?: number; OperationalUnitName?: string; Company?: number; CompanyName?: string };
  EmployeeInfo?: { Id?: number; DisplayName?: string };
}

export interface DeputyCompany {
  Id: number;
  Code?: string | null;
  Active?: boolean;
  ParentCompany?: number | null;
  CompanyName?: string;
  TradingName?: string | null;
  IsWorkplace?: boolean | number;
}

export interface DeputyArea {
  Id: number;
  Company: number;
  OperationalUnitName?: string;
  Active?: boolean;
}

export interface DeputyEmployee {
  Id: number;
  Company?: number;
  FirstName?: string;
  LastName?: string;
  DisplayName?: string;
  Active?: boolean;
  StartDate?: string | null;
  TerminationDate?: string | null;
  Role?: number;
  User?: number;
}

export interface DeputyRoster {
  Id: number;
  Date?: string;
  StartTime: number;
  EndTime: number;
  Mealbreak?: string | null;
  TotalTime?: number;
  Cost?: number | null;
  OperationalUnit?: number;
  Employee?: number;
  Comment?: string | null;
  Warning?: string | null;
  Published?: boolean;
  MatchedByTimesheet?: number | null;
  Open?: boolean;
  ApprovalRequired?: boolean;
  ConfirmStatus?: number;
  SwapStatus?: number;
  ConnectStatus?: number | null;
  StartTimeLocalized?: string;
  EndTimeLocalized?: string;
  _DPMetaData?: DpMeta;
}

export interface DeputyTimesheet {
  Id: number;
  Employee: number;
  Date?: string;
  StartTime: number;
  EndTime?: number | null;
  TotalTime?: number;
  Cost?: number | null;
  Roster?: number | null;
  EmployeeComment?: string | null;
  SupervisorComment?: string | null;
  Disputed?: boolean;
  TimeApproved?: boolean;
  Discarded?: boolean | null;
  OperationalUnit?: number;
  IsInProgress?: boolean;
  IsLeave?: boolean;
  PayRuleApproved?: boolean;
  Exported?: number | null;
  StartTimeLocalized?: string;
  EndTimeLocalized?: string | null;
  _DPMetaData?: DpMeta;
}

export interface DeputyLeave {
  Id: number;
  Employee: number;
  Company?: number;
  LeaveRule?: number | null;
  Start?: number;
  End?: number;
  DateStart?: string;
  DateEnd?: string;
  Status: number;
  Comment?: string | null;
  ApprovalComment?: string | null;
  TotalHours?: number | null;
  StartTimeLocalized?: string;
  EndTimeLocalized?: string;
}

export interface DeputyUnavailability {
  Id: number;
  Employee: number;
  Type?: number;
  StartTime: number;
  EndTime: number;
  Date?: string;
  Comment?: string | null;
  StartTimeLocalized?: string;
  EndTimeLocalized?: string;
}

export interface DeputyMetric {
  timestamp: string | number;
  employee?: number;
  area: number;
  type: string;
  value: number;
  state?: string;
  location?: number;
}

export const DEPUTY_ADVICE: VendorAdvice = {
  vendor: 'Deputy',
  byStatus: {
    400: 'Deputy refused the request. Read its message above, fix the input (ids, times, state of the record) and try again.',
    401: 'Deputy rejected the access token. Check DEPUTY_ACCESS_TOKEN: permanent tokens are shown once when created, OAuth access tokens expire after 24 hours, and the token only works on the install in DEPUTY_BASE_URL.',
    403: "The Deputy user behind the token isn't allowed to do this. Use a token created by a user with the System Administrator access level, or a manager of the locations involved.",
    404: "Deputy couldn't find that record. Check the id with the matching list or search tool; it may have been deleted or belong to another install.",
    409: 'Deputy reported a conflict with the current state of the record. Search for it again to see its current state.',
    412: "The record isn't in a state that allows this change (for example a discarded or already exported timesheet). Search for it again to see its current state.",
    429: 'Deputy is limiting the request rate. Wait a minute, then retry with a narrower date range or fewer locations.',
    '5xx': 'Deputy had a server problem. Try again in a few minutes; https://status.deputy.com shows outages.',
    default: 'Check the request and try again.',
  },
  network:
    'Check DEPUTY_BASE_URL (your install address, like https://yourbusiness.na.deputy.com) and the internet connection, then try again.',
  timeout: 'Try a narrower date range or fewer locations. You can also raise DEPUTY_TIMEOUT_MS.',
};

export interface DeputyClientOptions {
  config: DeputyConfig;
  logger: Logger;
  fetch?: FetchLike;
  userAgent: string;
  sleep?: (ms: number) => Promise<void>;
}

export class DeputyClient {
  private readonly http: HttpClient;
  private readonly config: DeputyConfig;

  constructor(opts: DeputyClientOptions) {
    this.config = opts.config;
    this.http = new HttpClient({
      fetch: opts.fetch,
      timeoutMs: opts.config.timeoutMs,
      maxRetries: opts.config.maxRetries,
      userAgent: opts.userAgent,
      logger: opts.logger,
      sleep: opts.sleep,
    });
  }

  private ready(): { base: string; token: string } {
    const { baseUrl, accessToken, problems } = this.config;
    if (!baseUrl || !accessToken) {
      throw new ToolError('The Deputy connection is not set up.', {
        cause: 'configuration',
        nextStep: `${problems.join(' ')} Then restart the MCP server.`.trim(),
      });
    }
    return { base: baseUrl, token: accessToken };
  }

  private async call<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    route: string,
    body: unknown,
    retry: 'safe' | 'rate-limit-only',
  ): Promise<T> {
    const { base, token } = this.ready();
    return this.http.json<T>({
      method,
      url: base + path,
      route,
      headers: { authorization: `Bearer ${token}` },
      body,
      retry,
    });
  }

  /** One page of a Resource API search. */
  async query<T>(resource: string, opts: QueryOptions & { start?: number; max?: number } = {}): Promise<T[]> {
    const body: Record<string, unknown> = { start: opts.start ?? 0, max: opts.max ?? PAGE_SIZE };
    if (opts.search?.length) body.search = Object.fromEntries(opts.search.map((c, i) => [`s${i + 1}`, c]));
    if (opts.sort) body.sort = opts.sort;
    if (opts.join?.length) body.join = opts.join;
    const res = await this.call<unknown>('POST', `/api/v1/resource/${resource}/QUERY`, `/api/v1/resource/${resource}/QUERY`, body, 'safe');
    return Array.isArray(res) ? (res as T[]) : [];
  }

  /** Pages through a Resource API search, up to `maxRecords`. */
  async queryAll<T>(resource: string, opts: QueryOptions, maxRecords = 2000): Promise<QueryAllResult<T>> {
    const records: T[] = [];
    let start = 0;
    for (;;) {
      const page = await this.query<T>(resource, { ...opts, start, max: PAGE_SIZE });
      records.push(...page);
      if (page.length < PAGE_SIZE) return { records, capped: false };
      start += PAGE_SIZE;
      if (records.length >= maxRecords) return { records: records.slice(0, maxRecords), capped: true };
    }
  }

  /** GET /api/v1/resource/{resource}/{id}. */
  async getResource<T>(resource: string, id: number): Promise<T> {
    return this.call<T>('GET', `/api/v1/resource/${resource}/${id}`, `/api/v1/resource/${resource}/{id}`, undefined, 'safe');
  }

  /** POST /api/v1/resource/{resource}/{id}: updates the listed fields of one record. */
  async updateResource<T>(resource: string, id: number, fields: Record<string, unknown>): Promise<T> {
    return this.call<T>('POST', `/api/v1/resource/${resource}/${id}`, `/api/v1/resource/${resource}/{id}`, fields, 'rate-limit-only');
  }

  /** Supervise (management) endpoints, used for writes. */
  async supervise<T>(method: 'POST' | 'PUT', path: string, body: unknown): Promise<T> {
    return this.call<T>(method, `/api/v1/supervise/${path}`, `/api/v1/supervise/${path}`, body, 'rate-limit-only');
  }

  /** GET /api/v2/metrics/raw: sales and other metrics per area. Times are unix seconds. */
  async metrics(areaIds: number[], types: string[], start: number, end: number): Promise<DeputyMetric[]> {
    if (!areaIds.length) return [];
    const q = new URLSearchParams({
      areas: areaIds.join(','),
      types: types.join(','),
      start: String(start),
      end: String(end),
    });
    const res = await this.call<{ success?: boolean; data?: DeputyMetric[] } | DeputyMetric[] | null>(
      'GET',
      `/api/v2/metrics/raw?${q.toString()}`,
      '/api/v2/metrics/raw',
      undefined,
      'safe',
    );
    if (Array.isArray(res)) return res;
    return res?.data ?? [];
  }

  /** GET /api/v1/me: who the token belongs to. Used by the smoke test. */
  async me(): Promise<Record<string, unknown>> {
    return this.call('GET', '/api/v1/me', '/api/v1/me', undefined, 'safe');
  }
}
