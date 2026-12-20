// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyEmployee } from '../client.js';
import { Directory, type ToolContext } from '../domain.js';
import { previewHints } from '../lib/annotations.js';
import { ToolError } from '../lib/errors.js';
import { cleanText } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';
import { previewOutputSchema, previewResult, type Pending } from './pending.js';

const MAX_MEMO = 2000;

export function memoTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_memos_post_preview',
      hints: previewHints('Preview posting a memo'),
      description: [
        'Previews a memo (an announcement on the Deputy newsfeed) to everyone at one or more locations and returns a confirmation token; nothing is posted until deputy_changes_commit is called with the token.',
        'Staff see memos in the Deputy app and may get a notification. Set require_confirmation to ask each person to confirm they have read it.',
        'location_ids defaults to DEPUTY_DEFAULT_LOCATION_ID. The preview shows the cleaned text and roughly how many active staff are based at those locations.',
      ].join(' '),
      input: z.strictObject({
        message: z.string().min(1).max(MAX_MEMO).describe(`Memo text, up to ${MAX_MEMO} characters. Plain text; line breaks are kept.`),
        location_ids: z.array(z.number().int().positive()).min(1).max(50).optional().describe('Locations whose staff get the memo.'),
        require_confirmation: z.boolean().default(false).describe('Ask staff to confirm they have read it. Default false.'),
      }),
      output: previewOutputSchema,
      handler: async (args) => {
        const dir = new Directory(ctx.client);
        const ids = [...new Set(args.location_ids ?? (ctx.config.defaultLocationId ? [ctx.config.defaultLocationId] : []))];
        if (!ids.length) {
          throw new ToolError('Which locations should get the memo?', {
            field: 'location_ids',
            nextStep: 'Pass location_ids (see deputy_locations_list), or set DEPUTY_DEFAULT_LOCATION_ID.',
          });
        }
        const names: string[] = [];
        for (const id of ids) {
          const loc = await dir.requireLocation(id, 'location_ids');
          if (!loc.active) throw new ToolError(`${loc.name} is archived.`, { field: 'location_ids' });
          names.push(loc.name);
        }
        const text = cleanText(args.message, MAX_MEMO);
        if (!text) throw new ToolError('The memo is empty after removing hidden characters.', { field: 'message' });
        const staff = (
          await ctx.client.queryAll<DeputyEmployee>(
            'Employee',
            { search: [{ field: 'Company', type: 'in', data: ids }, { field: 'Active', type: 'eq', data: true }] },
            5000,
          )
        ).records.length;
        const summary = `Post a memo to ${names.join(', ')} (about ${staff} active staff based there)${args.require_confirmation ? ', asking each person to confirm' : ''}.`;
        const pending: Pending = {
          kind: 'memo_post',
          label: summary,
          body: {
            strContent: text,
            intCompany: ids[0],
            blnRequireConfirm: args.require_confirmation ? 1 : 0,
            arrAssignedCompanyIds: ids,
            arrAssignedUserIds: [],
          },
        };
        const warnings = text !== args.message.trim() ? ['Hidden or control characters were removed from the message.'] : [];
        return previewResult(ctx, 'post_memo', summary, pending, { changes: [summary, `Text: "${text}"`], warnings });
      },
    }),
  ];
}
