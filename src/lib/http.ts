// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * fetch wrapper: per-request timeout, retries with exponential backoff and
 * jitter, and Retry-After support. Bodies are never logged.
 */

import { NetworkError, UpstreamError } from './errors.js';
import { cleanText } from './format.js';
import type { Logger } from './log.js';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HttpClientOptions {
  fetch?: FetchLike;
  timeoutMs: number;
  maxRetries: number;
  userAgent: string;
  logger: Logger;
  /** Longest wait honoured from a Retry-After header before giving up. */
  maxRetryAfterMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface HttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  /** Route template for logs, without ids or query values. */
  route: string;
  headers?: Record<string, string>;
  body?: unknown;
  /**
   * 'safe': retry on 429, 5xx (502/503/504), timeouts and network errors (reads).
   * 'rate-limit-only': retry only on 429, which means the request wasn't processed (writes).
   */
  retry: 'safe' | 'rate-limit-only';
}

const RETRYABLE_5XX = new Set([502, 503, 504]);

export class HttpClient {
  private readonly opts: Required<Omit<HttpClientOptions, 'fetch'>> & { fetch: FetchLike };

  constructor(opts: HttpClientOptions) {
    this.opts = {
      maxRetryAfterMs: 30_000,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      random: Math.random,
      ...opts,
      fetch: opts.fetch ?? ((input, init) => fetch(input, init)),
    };
  }

  /** Sends the request and returns parsed JSON (or null for an empty body). */
  async json<T = unknown>(req: HttpRequest): Promise<T> {
    const { maxRetries, logger } = this.opts;
    let attempt = 0;
    for (;;) {
      attempt++;
      let res: Response;
      try {
        res = await this.send(req);
      } catch (err) {
        const netErr = err instanceof NetworkError ? err : new NetworkError(String(err), false);
        if (req.retry === 'safe' && attempt <= maxRetries) {
          logger.debug({ msg: 'retrying after network error', route: req.route, attempt });
          await this.opts.sleep(this.backoff(attempt));
          continue;
        }
        throw netErr;
      }

      if (res.ok) {
        const text = await res.text();
        logger.debug({ msg: 'upstream ok', route: req.route, method: req.method, status: res.status, attempt });
        if (!text.trim()) return null as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          // Some vendor endpoints answer writes with plain text such as "OK".
          return { text: cleanText(text, 200) } as T;
        }
      }

      const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
      const retryable = res.status === 429 || (req.retry === 'safe' && RETRYABLE_5XX.has(res.status));
      if (retryable && attempt <= maxRetries) {
        const wait = retryAfterMs ?? this.backoff(attempt);
        if (wait <= this.opts.maxRetryAfterMs) {
          logger.info({ msg: 'retrying', route: req.route, status: res.status, attempt });
          await res.body?.cancel().catch(() => {});
          await this.opts.sleep(wait);
          continue;
        }
      }
      const body = await res.text().catch(() => '');
      logger.warn({ msg: 'upstream error', route: req.route, method: req.method, status: res.status, attempt });
      throw new UpstreamError(
        res.status,
        extractVendorMessage(body),
        retryAfterMs !== undefined ? Math.ceil(retryAfterMs / 1000) : undefined,
      );
    }
  }

  private async send(req: HttpRequest): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        'user-agent': this.opts.userAgent,
        ...req.headers,
      };
      let body: string | undefined;
      if (req.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(req.body);
      }
      return await this.opts.fetch(req.url, { method: req.method, headers, body, signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) throw new NetworkError(`Timed out after ${this.opts.timeoutMs} ms`, true);
      throw new NetworkError(err instanceof Error ? err.message : String(err), false);
    } finally {
      clearTimeout(timer);
    }
  }

  private backoff(attempt: number): number {
    const base = Math.min(8000, 500 * 2 ** (attempt - 1));
    return Math.round(base / 2 + this.opts.random() * (base / 2));
  }
}

/** Retry-After as seconds or an HTTP date. Returns milliseconds, or undefined. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.max(0, Math.round(Number(v) * 1000));
  const date = Date.parse(v);
  if (!Number.isNaN(date)) return Math.max(0, date - now);
  return undefined;
}

/** Pulls a short human message out of a JSON or text error body. */
export function extractVendorMessage(body: string): string | undefined {
  if (!body) return undefined;
  try {
    const j = JSON.parse(body) as unknown;
    const pick = (o: unknown): string | undefined => {
      if (!o || typeof o !== 'object') return typeof o === 'string' ? o : undefined;
      const r = o as Record<string, unknown>;
      for (const key of ['message', 'error_description', 'error', 'Message', 'errors']) {
        const v = r[key];
        if (typeof v === 'string' && v.trim()) return v;
        if (v && typeof v === 'object') {
          const inner = Array.isArray(v) ? pick(v[0]) : pick(v);
          if (inner) return inner;
        }
      }
      return undefined;
    };
    const m = pick(j);
    return m ? cleanText(m, 300) : undefined;
  } catch {
    // Not JSON: HTML error pages are useless to the model; short text is kept.
    if (/^\s*</.test(body)) return undefined;
    return cleanText(body, 300) || undefined;
  }
}
