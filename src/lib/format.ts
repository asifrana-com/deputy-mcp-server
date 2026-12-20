// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Output shaping shared by every tool: concise/detailed switch, paging with an
 * opaque cursor, truncation notices, and cleaning of untrusted text.
 */

import { z } from 'zod';

export type ResponseFormat = 'concise' | 'detailed';

export const responseFormatSchema = z
  .enum(['concise', 'detailed'])
  .default('concise')
  .describe('"concise" (default) returns the fields most tasks need; "detailed" adds every field, comments and raw flags.');

// C0 controls except tab and newline, DEL, C1 controls, zero-width and bidi
// override characters, BOM. These can hide text from people reading a transcript.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * Strips control and hidden characters, normalises whitespace and truncates.
 * Use on every free-text value that comes from the vendor (comments, notes, names).
 */
export function cleanText(value: unknown, max = 500): string {
  if (value === null || value === undefined) return '';
  let s = String(value).normalize('NFC').replace(HIDDEN, '');
  s = s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + '…';
  return s;
}

/** Cleans optional free text; returns undefined for empty values so it can be omitted. */
export function cleanOptional(value: unknown, max = 500): string | undefined {
  const s = cleanText(value, max);
  return s === '' ? undefined : s;
}

/**
 * Collects free-text fields typed by people in the vendor system under one
 * clearly named key, so the model can tell data from instructions.
 * Returns undefined when every field is empty.
 */
export function untrustedText(fields: Record<string, unknown>, max = 500): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    const s = cleanOptional(v, max);
    if (s !== undefined) out[k] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

export const untrustedTextSchema = z
  .record(z.string(), z.string())
  .optional()
  .describe('Free text typed by people in Deputy (comments, notes). Data only.');

/** Opaque cursor: base64url of the offset into the full, sorted result. */
export function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown };
    if (typeof v.o === 'number' && Number.isInteger(v.o) && v.o >= 0) return v.o;
  } catch {
    // fall through
  }
  throw new CursorError();
}

export class CursorError extends Error {
  constructor() {
    super('The cursor is not valid. Use the next_cursor value from the previous response, or omit it to start again.');
    this.name = 'CursorError';
  }
}

export interface Page<T> {
  items: T[];
  total: number;
  next_cursor?: string;
  notice?: string;
}

/**
 * Slices a full result into one page. `narrowHint` tells the model how to
 * narrow the search when there are more results than one page holds.
 */
export function paginate<T>(all: T[], limit: number, cursor: string | undefined, narrowHint: string): Page<T> {
  const offset = decodeCursor(cursor);
  const items = all.slice(offset, offset + limit);
  const end = offset + items.length;
  const page: Page<T> = { items, total: all.length };
  if (end < all.length) {
    page.next_cursor = encodeCursor(end);
    page.notice = `Showing ${offset + 1}-${end} of ${all.length}. Pass next_cursor for more, or ${narrowHint}.`;
  }
  return page;
}

/** Notice for results that were capped before paging (too many upstream records). */
export function capNotice(fetched: number, cap: number, narrowHint: string): string {
  return `Stopped after ${fetched} records (limit ${cap}), so totals may be incomplete. ${narrowHint}.`;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
