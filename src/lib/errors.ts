// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Errors that reach the model as `isError: true` tool results with a cause,
 * the field at fault, valid values and a next step. Never a bare "Bad Request".
 */

import { cleanText } from './format.js';

export interface ToolErrorDetails {
  /** The input field at fault, if any. */
  field?: string;
  /** Valid values or format for that field. */
  validValues?: string;
  /** What to do next, in plain English. */
  nextStep?: string;
  /** Defaults to "input". "configuration" when the server itself isn't set up. */
  cause?: 'input' | 'configuration';
}

/** A problem the caller can fix: bad input, missing config, a record in the wrong state. */
export class ToolError extends Error {
  readonly details: ToolErrorDetails;
  constructor(message: string, details: ToolErrorDetails = {}) {
    super(message);
    this.name = 'ToolError';
    this.details = details;
  }
}

/** A non-2xx response from the vendor API (after retries). */
export class UpstreamError extends Error {
  readonly status: number;
  /** Short, cleaned message from the vendor's error body, if it sent one. */
  readonly vendorMessage: string | undefined;
  readonly retryAfterSeconds: number | undefined;
  constructor(status: number, vendorMessage: string | undefined, retryAfterSeconds?: number) {
    super(`HTTP ${status}${vendorMessage ? `: ${vendorMessage}` : ''}`);
    this.name = 'UpstreamError';
    this.status = status;
    this.vendorMessage = vendorMessage;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The request never got an HTTP response: DNS, TLS, connection reset or timeout. */
export class NetworkError extends Error {
  readonly timedOut: boolean;
  constructor(message: string, timedOut: boolean) {
    super(message);
    this.name = 'NetworkError';
    this.timedOut = timedOut;
  }
}

export interface VendorAdvice {
  vendor: string;
  /** Plain-English recovery advice per HTTP status (or 'default'). */
  byStatus: Partial<Record<number | 'default' | '5xx', string>>;
  network: string;
  timeout: string;
}

export interface ErrorPayload {
  error: string;
  cause: string;
  field?: string;
  valid_values?: string;
  next_step: string;
  http_status?: number;
}

/** Turns any thrown value into the structured error body sent to the model. */
export function describeError(err: unknown, advice: VendorAdvice): ErrorPayload {
  if (err instanceof ToolError) {
    return {
      error: err.message,
      cause: err.details.cause ?? 'input',
      ...(err.details.field ? { field: err.details.field } : {}),
      ...(err.details.validValues ? { valid_values: err.details.validValues } : {}),
      next_step: err.details.nextStep ?? 'Correct the input and try again.',
    };
  }
  if (err instanceof UpstreamError) {
    const s = err.status;
    let next =
      advice.byStatus[s] ?? (s >= 500 ? advice.byStatus['5xx'] : undefined) ?? advice.byStatus.default ?? 'Try again.';
    if (s === 429 && err.retryAfterSeconds !== undefined) {
      next = `${next} ${advice.vendor} asked to wait ${err.retryAfterSeconds} seconds.`;
    }
    return {
      error: `${advice.vendor} returned HTTP ${s}${err.vendorMessage ? `: ${err.vendorMessage}` : ''}`,
      cause: s === 401 || s === 403 ? 'auth' : s === 429 ? 'rate_limit' : s >= 500 ? 'vendor_server' : 'vendor_rejected',
      http_status: s,
      next_step: next,
    };
  }
  if (err instanceof NetworkError) {
    return {
      error: err.timedOut ? `${advice.vendor} did not answer in time.` : `Could not reach ${advice.vendor}.`,
      cause: err.timedOut ? 'timeout' : 'network',
      next_step: err.timedOut ? advice.timeout : advice.network,
    };
  }
  const message = err instanceof Error ? cleanText(err.message, 300) : 'Unknown error';
  return {
    error: `Unexpected error: ${message}`,
    cause: 'internal',
    next_step: 'Try again. If it keeps happening, report it with the steps that caused it (no credentials).',
  };
}

/** Builds an MCP `isError` tool result from an error payload. */
export function errorResult(payload: ErrorPayload) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}
