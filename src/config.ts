// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Environment parsing and validation. Missing Deputy credentials don't stop the
 * server from starting (so hosts and directories can list its tools); tool
 * calls then return a clear setup error instead.
 */

import { z } from 'zod';
import { isValidTimeZone } from './lib/time.js';
import type { LogLevel } from './lib/log.js';

const bool = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => ['1', 'true', 'yes', 'on'].includes(v));

const envSchema = z.object({
  DEPUTY_BASE_URL: z.string().trim().optional(),
  DEPUTY_ACCESS_TOKEN: z.string().trim().optional(),
  DEPUTY_DEFAULT_LOCATION_ID: z.string().trim().optional(),
  DEPUTY_TIMEZONE: z.string().trim().optional(),
  DEPUTY_ENABLE_WRITES: bool.optional(),
  READ_ONLY: bool.optional(),
  DEPUTY_TIMEOUT_MS: z.string().trim().optional(),
  DEPUTY_MAX_RETRIES: z.string().trim().optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),
});

export interface DeputyConfig {
  /** Install origin, e.g. https://riverside.na.deputy.com (no trailing slash). Undefined when not configured. */
  baseUrl: string | undefined;
  accessToken: string | undefined;
  defaultLocationId: number | undefined;
  timeZone: string | undefined;
  /** Write tools are registered only when this is true. */
  writesEnabled: boolean;
  timeoutMs: number;
  maxRetries: number;
  logLevel: LogLevel;
  /** Problems found while parsing; reported by tools and logged at startup. */
  problems: string[];
}

/** Hosts a token may be sent to: any Deputy install, or a local mock. */
export function isAllowedBaseUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'https:' && (host === 'deputy.com' || host.endsWith('.deputy.com'))) return true;
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) && (url.protocol === 'http:' || url.protocol === 'https:');
}

export function normaliseBaseUrl(raw: string): string {
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  // People paste URLs with /api, /api/v1 or a page path; only the origin matters.
  return u.origin;
}

export interface CliOverrides {
  readOnly?: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cli: CliOverrides = {}): DeputyConfig {
  const parsed = envSchema.safeParse(env);
  const problems: string[] = [];
  const e = parsed.success ? parsed.data : ({} as z.infer<typeof envSchema>);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problems.push(`${issue.path.join('.')}: ${issue.message}`);
  }

  let baseUrl: string | undefined;
  if (e.DEPUTY_BASE_URL) {
    try {
      const normalised = normaliseBaseUrl(e.DEPUTY_BASE_URL);
      if (isAllowedBaseUrl(new URL(normalised))) baseUrl = normalised;
      else
        problems.push(
          'DEPUTY_BASE_URL must be your Deputy install address, like https://yourbusiness.na.deputy.com (only *.deputy.com, or localhost for testing).',
        );
    } catch {
      problems.push('DEPUTY_BASE_URL is not a valid URL. Use your install address, like https://yourbusiness.na.deputy.com.');
    }
  } else {
    problems.push('DEPUTY_BASE_URL is not set. Use your install address, like https://yourbusiness.na.deputy.com.');
  }

  const accessToken = e.DEPUTY_ACCESS_TOKEN || undefined;
  if (!accessToken) problems.push('DEPUTY_ACCESS_TOKEN is not set. Create a permanent token in Deputy (see the README).');

  let defaultLocationId: number | undefined;
  if (e.DEPUTY_DEFAULT_LOCATION_ID) {
    const n = Number(e.DEPUTY_DEFAULT_LOCATION_ID);
    if (Number.isInteger(n) && n > 0) defaultLocationId = n;
    else problems.push('DEPUTY_DEFAULT_LOCATION_ID must be a positive whole number (a location id from deputy_locations_list).');
  }

  let timeZone: string | undefined;
  if (e.DEPUTY_TIMEZONE) {
    if (isValidTimeZone(e.DEPUTY_TIMEZONE)) timeZone = e.DEPUTY_TIMEZONE;
    else problems.push(`DEPUTY_TIMEZONE "${e.DEPUTY_TIMEZONE}" is not an IANA time zone such as America/New_York.`);
  }

  const intIn = (raw: string | undefined, dflt: number, min: number, max: number, name: string) => {
    if (raw === undefined || raw === '') return dflt;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    problems.push(`${name} must be a whole number from ${min} to ${max}; using ${dflt}.`);
    return dflt;
  };

  const readOnly = cli.readOnly === true || e.READ_ONLY === true;
  return {
    baseUrl,
    accessToken,
    defaultLocationId,
    timeZone,
    writesEnabled: !readOnly && e.DEPUTY_ENABLE_WRITES === true,
    timeoutMs: intIn(e.DEPUTY_TIMEOUT_MS, 30_000, 1_000, 120_000, 'DEPUTY_TIMEOUT_MS'),
    maxRetries: intIn(e.DEPUTY_MAX_RETRIES, 3, 0, 6, 'DEPUTY_MAX_RETRIES'),
    logLevel: e.LOG_LEVEL ?? 'info',
    problems,
  };
}

/** Settings for the optional Streamable HTTP transport. */
export interface HttpConfig {
  host: string;
  port: number;
  token: string | undefined;
  allowedHosts: string[];
  allowedOrigins: string[];
}

export function loadHttpConfig(env: NodeJS.ProcessEnv = process.env, cli: { host?: string; port?: number } = {}): HttpConfig {
  const list = (v: string | undefined) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const port = cli.port ?? Number(env.MCP_HTTP_PORT ?? 3000);
  return {
    host: cli.host ?? env.MCP_HTTP_HOST ?? '127.0.0.1',
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000,
    token: env.MCP_HTTP_TOKEN?.trim() || undefined,
    allowedHosts: list(env.MCP_HTTP_ALLOWED_HOSTS),
    allowedOrigins: list(env.MCP_HTTP_ALLOWED_ORIGINS),
  };
}
