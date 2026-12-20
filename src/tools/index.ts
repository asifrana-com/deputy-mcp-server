// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import type { ToolContext } from '../domain.js';
import type { AnyToolDefinition } from '../lib/tool.js';
import { approvalTools } from './approvals.js';
import { commitTools } from './commit.js';
import { employeeTools } from './employees.js';
import { labourTools } from './labour.js';
import { leaveTools } from './leave.js';
import { locationTools } from './locations.js';
import { memoTools } from './memos.js';
import { rosterWriteTools } from './roster-writes.js';
import { shiftTools } from './shifts.js';
import { timesheetTools } from './timesheets.js';

/** Tools that only read. Always registered. */
export function readTools(ctx: ToolContext): AnyToolDefinition[] {
  return [
    ...locationTools(ctx),
    ...employeeTools(ctx),
    ...shiftTools(ctx),
    ...timesheetTools(ctx),
    ...labourTools(ctx),
    ...leaveTools(ctx),
  ];
}

/** Preview tools and the commit tool. Registered only when writes are enabled. */
export function writeTools(ctx: ToolContext): AnyToolDefinition[] {
  return [...rosterWriteTools(ctx), ...approvalTools(ctx), ...memoTools(ctx), ...commitTools(ctx)];
}

export function allTools(ctx: ToolContext): AnyToolDefinition[] {
  return ctx.config.writesEnabled ? [...readTools(ctx), ...writeTools(ctx)] : readTools(ctx);
}
