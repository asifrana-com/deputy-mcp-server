// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Preview → confirmation token → commit.
 *
 * A preview tool validates a change, shows exactly what will happen and stores
 * the exact request it would send under a random token. The commit tool takes
 * only that token, so the arguments can't drift between preview and commit.
 * Tokens are short-lived and single-use.
 *
 * The store lives in process memory. In stdio mode that's one process per
 * client. In HTTP mode it is shared by all requests to the same process; run a
 * single replica (or sticky sessions) if you scale out.
 */

import { randomBytes } from 'node:crypto';
import { ToolError } from './errors.js';

export interface PendingChange<P = unknown> {
  action: string;
  summary: string;
  payload: P;
  createdAt: number;
  expiresAt: number;
}

export interface PreviewStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export class PreviewStore {
  private readonly entries = new Map<string, PendingChange>();
  private readonly used = new Map<string, number>();
  readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: PreviewStoreOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 10 * 60 * 1000;
    this.maxEntries = opts.maxEntries ?? 500;
    this.now = opts.now ?? Date.now;
  }

  /** Stores a pending change and returns its single-use token. */
  create<P>(action: string, summary: string, payload: P): { token: string; expiresAt: string } {
    this.sweep();
    if (this.entries.size >= this.maxEntries) {
      // Drop the oldest pending change rather than grow without bound.
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    const token = 'cnf_' + randomBytes(18).toString('base64url');
    const createdAt = this.now();
    const expiresAt = createdAt + this.ttlMs;
    this.entries.set(token, { action, summary, payload, createdAt, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Returns the pending change and burns the token. Throws a ToolError if it can't be used. */
  consume(token: string): PendingChange {
    this.sweep();
    if (this.used.has(token)) {
      throw new ToolError('This confirmation token was already used, so the change was not applied again.', {
        field: 'confirmation_token',
        nextStep: 'Check the result of the earlier commit. To make another change, run the preview tool again.',
      });
    }
    const entry = this.entries.get(token);
    if (!entry) {
      throw new ToolError('Unknown or expired confirmation token.', {
        field: 'confirmation_token',
        validValues: `A token returned by a preview tool in the last ${Math.round(this.ttlMs / 60000)} minutes, used once.`,
        nextStep: 'Run the preview tool again and commit with the new token.',
      });
    }
    this.entries.delete(token);
    this.used.set(token, entry.expiresAt);
    if (entry.expiresAt <= this.now()) {
      throw new ToolError('This confirmation token has expired.', {
        field: 'confirmation_token',
        nextStep: 'Run the preview tool again; data may have changed since the preview.',
      });
    }
    return entry;
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.entries) if (v.expiresAt <= t) this.entries.delete(k);
    // Remember used tokens a little longer than they could have lived.
    for (const [k, exp] of this.used) if (exp + this.ttlMs <= t) this.used.delete(k);
  }
}
