// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import { DEPUTY_ADVICE, type DeputyRoster } from '../client.js';
import type { ToolContext } from '../domain.js';
import { commitHints } from '../lib/annotations.js';
import { describeError } from '../lib/errors.js';
import { defineTool } from '../lib/tool.js';
import { confirmationTokenSchema, type Pending } from './pending.js';

const resultSchema = z.object({
  target: z.string(),
  ok: z.boolean(),
  id: z.number().nullable().optional(),
  error: z.string().optional(),
  next_step: z.string().optional(),
});
type ItemResult = z.infer<typeof resultSchema>;

export function commitTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_changes_commit',
      hints: commitHints('Apply a previewed change'),
      description: [
        'Applies one change that a deputy_*_preview tool prepared, using its confirmation_token. This is the only tool that changes data in Deputy.',
        'The token holds the exact change shown in the preview, so nothing can be altered at this step. Tokens expire after 10 minutes and work once; a used or expired token is refused and nothing is applied.',
        'Changes with several records (publishing several locations, approving many timesheets) are applied one by one; the result reports each record, and status is "partial" if some failed.',
      ].join(' '),
      input: z.strictObject({
        confirmation_token: confirmationTokenSchema,
      }),
      output: z.object({
        action: z.string(),
        status: z.enum(['done', 'partial', 'failed']),
        summary: z.string(),
        results: z.array(resultSchema),
      }),
      handler: async (args) => {
        const change = ctx.previews.consume(args.confirmation_token);
        const pending = change.payload as Pending;
        const results = await apply(ctx, pending);
        const ok = results.filter((r) => r.ok).length;
        const status: 'done' | 'partial' | 'failed' = ok === results.length ? 'done' : ok === 0 ? 'failed' : 'partial';
        return { action: change.action, status, summary: change.summary, results };
      },
    }),
  ];
}

async function apply(ctx: ToolContext, p: Pending): Promise<ItemResult[]> {
  switch (p.kind) {
    case 'shift_save':
      return [
        await attempt(p.label, async () => {
          const res = await ctx.client.supervise<unknown>('POST', 'roster', p.body);
          if (p.mode !== 'create') return (p.body.intRosterId as number) ?? null;
          return idFrom(res) ?? (await findCreatedShift(ctx, p.locate));
        }),
      ];
    case 'roster_publish': {
      const out: ItemResult[] = [];
      for (const b of p.batches) {
        out.push(
          await attempt(`${b.label}: publish ${b.ids.length} shift(s)`, async () => {
            await ctx.client.supervise('POST', 'roster/publish', { intMode: p.intMode, blnAllLocationsMode: 0, intRosterArray: b.ids });
            return null;
          }),
        );
      }
      return out;
    }
    case 'timesheets_approve': {
      const out: ItemResult[] = [];
      for (const item of p.items) {
        out.push(
          await attempt(item.label, async () => {
            await ctx.client.supervise('POST', 'timesheet/approve', { intTimesheetId: item.id });
            return item.id;
          }),
        );
      }
      return out;
    }
    case 'leave_respond':
      return [
        await attempt(p.label, async () => {
          await ctx.client.updateResource('Leave', p.id, { Status: p.status, ...(p.comment ? { ApprovalComment: p.comment } : {}) });
          return p.id;
        }),
      ];
    case 'memo_post':
      return [
        await attempt(p.label, async () => {
          const res = await ctx.client.supervise<unknown>('PUT', 'memo', p.body);
          return idFrom(res);
        }),
      ];
  }
}

async function attempt(target: string, fn: () => Promise<number | null | undefined>): Promise<ItemResult> {
  try {
    const id = await fn();
    return { target, ok: true, ...(id !== undefined ? { id } : {}) };
  } catch (err) {
    const d = describeError(err, DEPUTY_ADVICE);
    return { target, ok: false, error: d.error, next_step: d.next_step };
  }
}

function idFrom(res: unknown): number | null {
  if (res && typeof res === 'object') {
    const id = (res as { Id?: unknown; id?: unknown }).Id ?? (res as { id?: unknown }).id;
    if (typeof id === 'number') return id;
  }
  return null;
}

/** Deputy's create-shift call may return no body; find the new shift by its exact times and area. */
async function findCreatedShift(ctx: ToolContext, locate: Extract<Pending, { kind: 'shift_save' }>['locate']): Promise<number | null> {
  if (!locate) return null;
  const found = await ctx.client.query<DeputyRoster>('Roster', {
    search: [
      { field: 'StartTime', type: 'eq', data: locate.start },
      { field: 'EndTime', type: 'eq', data: locate.end },
      { field: 'OperationalUnit', type: 'eq', data: locate.areaId },
      { field: 'Employee', type: 'eq', data: locate.employeeId },
    ],
    sort: { Id: 'desc' },
    max: 1,
  });
  return found[0]?.Id ?? null;
}
