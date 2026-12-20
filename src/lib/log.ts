// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Structured logging to stderr. stdout is the MCP protocol channel in stdio mode,
 * so nothing here may ever write to it.
 *
 * Only metadata is logged: tool name, duration, outcome, HTTP status and attempt.
 * Never request or response bodies, tokens, or personal data.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/** Fields a log line may carry. Anything else is dropped. */
export interface LogFields {
  msg: string;
  tool?: string;
  duration_ms?: number;
  outcome?: 'ok' | 'error' | 'rejected';
  status?: number;
  attempt?: number;
  method?: string;
  /** A route template such as `/api/v1/resource/Roster/QUERY`, never a URL with values in it. */
  route?: string;
  transport?: string;
  port?: number;
  host?: string;
  writes?: boolean;
  reason?: string;
}

export interface Logger {
  debug(fields: LogFields): void;
  info(fields: LogFields): void;
  warn(fields: LogFields): void;
  error(fields: LogFields): void;
}

const ALLOWED = new Set<keyof LogFields>([
  'msg',
  'tool',
  'duration_ms',
  'outcome',
  'status',
  'attempt',
  'method',
  'route',
  'transport',
  'port',
  'host',
  'writes',
  'reason',
]);

export function createLogger(
  level: LogLevel = 'info',
  write: (line: string) => void = (line) => process.stderr.write(line + '\n'),
): Logger {
  const min = ORDER[level];
  const emit = (lvl: Exclude<LogLevel, 'silent'>, fields: LogFields) => {
    if (ORDER[lvl] < min) return;
    const out: Record<string, unknown> = { ts: new Date().toISOString(), level: lvl };
    for (const [k, v] of Object.entries(fields)) {
      if (ALLOWED.has(k as keyof LogFields) && v !== undefined) out[k] = v;
    }
    write(JSON.stringify(out));
  };
  return {
    debug: (f) => emit('debug', f),
    info: (f) => emit('info', f),
    warn: (f) => emit('warn', f),
    error: (f) => emit('error', f),
  };
}

export const silentLogger: Logger = createLogger('silent', () => {});
