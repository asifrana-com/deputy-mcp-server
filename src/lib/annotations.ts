// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Every tool sets a title and all four behaviour hints explicitly.
 * Hosts use them to decide what to auto-approve and what to confirm.
 */

export interface ToolHints {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** Reads data from the vendor API. Changes nothing. */
export function readHints(title: string): ToolHints {
  return { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
}

/**
 * Builds a preview of a change and a confirmation token. Reads from the vendor
 * API but changes nothing there, so it is read-only from the host's point of view.
 */
export function previewHints(title: string): ToolHints {
  return { title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
}

/**
 * Commits a previewed change. It can notify people and isn't reversible from
 * here, so it is marked destructive and not idempotent (tokens are single-use).
 */
export function commitHints(title: string): ToolHints {
  return { title, readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
}
