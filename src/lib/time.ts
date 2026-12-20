// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/** Date and time helpers. Dates are `YYYY-MM-DD`; instants are ISO 8601 with an offset. */

import { z } from 'zod';
import { ToolError } from './errors.js';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDate(s: string): boolean {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
}

export const dateSchema = z
  .string()
  .regex(DATE_RE, 'Use YYYY-MM-DD')
  .refine(isValidDate, 'Not a real calendar date');

/** Adds whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Number of days from `from` to `to` inclusive. */
export function daysInclusive(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000) + 1;
}

/** All dates from `from` to `to` inclusive. */
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Monday of the ISO week containing `date`. */
export function weekStart(date: string): string {
  const dow = new Date(date + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Today's date in a time zone (IANA name), or in UTC when none is given. */
export function todayIn(timeZone: string | undefined, now: Date): string {
  return localParts(now.getTime(), timeZone ?? 'UTC').date;
}

function localParts(ms: number, timeZone: string): { date: string; time: string } {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
}

/** UTC offset of a time zone at an instant, in minutes (e.g. -300 for UTC-5). */
export function offsetMinutes(timeZone: string, ms: number): number {
  const { date, time } = localParts(ms, timeZone);
  const asUtc = Date.parse(`${date}T${time}Z`);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** Parses "+11:00", "-05:00", "Z" into minutes. */
export function parseOffset(s: string): number | undefined {
  if (s === 'Z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(s);
  if (!m) return undefined;
  const v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

/** The UTC offset at the end of an ISO 8601 timestamp, in minutes. */
export function offsetOfIso(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const m = /(Z|[+-]\d{2}:?\d{2})$/.exec(iso);
  return m ? parseOffset(m[1]!) : undefined;
}

/** Formats unix seconds as ISO 8601 with the given offset (minutes). */
export function unixToIso(unix: number, offsetMin = 0): string {
  const local = new Date((unix + offsetMin * 60) * 1000).toISOString().slice(0, 19);
  return local + (offsetMin === 0 ? 'Z' : formatOffset(offsetMin));
}

/** The local date (YYYY-MM-DD) of unix seconds at an offset. */
export function unixToLocalDate(unix: number, offsetMin = 0): string {
  return new Date((unix + offsetMin * 60) * 1000).toISOString().slice(0, 10);
}

const LOCAL_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const WITH_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Converts a user-supplied date-time into unix seconds.
 * Accepts ISO 8601 with an offset, or a local "YYYY-MM-DDTHH:mm" when a
 * fallback time zone is configured.
 */
export function toUnix(input: string, field: string, fallbackTimeZone: string | undefined): number {
  const s = input.trim();
  if (WITH_OFFSET_RE.test(s)) {
    const ms = Date.parse(s);
    if (!Number.isNaN(ms) && isValidDate(s.slice(0, 10))) return Math.floor(ms / 1000);
  }
  const m = LOCAL_RE.exec(s);
  if (m && isValidDate(m[1]!)) {
    if (!fallbackTimeZone) {
      throw new ToolError(`"${field}" has no UTC offset and no default time zone is configured.`, {
        field,
        validValues: 'ISO 8601 with an offset, e.g. 2026-12-19T15:00:00-05:00',
        nextStep:
          'Add the location\'s UTC offset (shift times from the search tools show it), or set DEPUTY_TIMEZONE (e.g. "America/New_York").',
      });
    }
    const [h, mi, se] = [Number(m[2]), Number(m[3]), Number(m[4] ?? 0)];
    if (h > 23 || mi > 59 || se > 59) {
      throw new ToolError(`"${field}" has an invalid time.`, { field, validValues: 'HH:mm between 00:00 and 23:59' });
    }
    return zonedToUnix(m[1]!, h, mi, se, fallbackTimeZone);
  }
  throw new ToolError(`"${field}" is not a date-time Deputy can use.`, {
    field,
    validValues: 'ISO 8601 with an offset, e.g. 2026-12-19T15:00:00-05:00 (or 2026-12-19T15:00 when DEPUTY_TIMEZONE is set)',
  });
}

/** Wall-clock time in a time zone → unix seconds (handles DST by re-checking the offset). */
export function zonedToUnix(date: string, h: number, mi: number, se: number, timeZone: string): number {
  const naive = Date.parse(`${date}T00:00:00Z`) / 1000 + h * 3600 + mi * 60 + se;
  const guess = naive - offsetMinutes(timeZone, naive * 1000) * 60;
  return naive - offsetMinutes(timeZone, guess * 1000) * 60;
}
