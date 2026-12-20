// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import type { DeputyEmployee, SearchClause } from '../client.js';
import {
  cursorSchema,
  datePart,
  Directory,
  employeeDisplayName,
  limitSchema,
  locationIdSchema,
  resolveScope,
  type ToolContext,
} from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { capNotice, cleanText, paginate, responseFormatSchema } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';

export function employeeTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_employees_search',
      hints: readHints('Search employees'),
      description: [
        'Finds staff by name and/or location and returns their employee ids, display names and primary location.',
        'Use it to turn a person\'s name into the employee_id that the shift, timesheet and leave tools take. The name match is "contains", case-insensitive, on the display name.',
        'Location filtering uses each employee\'s primary location only; people who also work at other locations appear under their primary one.',
        'Archived (terminated) employees are excluded unless include_inactive is true. Contact details are never returned.',
      ].join(' '),
      input: z.strictObject({
        name: z.string().trim().min(1).max(100).optional().describe('Part of the person\'s name, e.g. "sam" or "Example".'),
        location_id: locationIdSchema,
        include_inactive: z.boolean().default(false).describe('Include archived (terminated) employees.'),
        limit: limitSchema(25),
        cursor: cursorSchema,
        response_format: responseFormatSchema,
      }),
      output: z.object({
        scope: z.string(),
        employees: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            primary_location_id: z.number().nullable(),
            primary_location: z.string().nullable(),
            active: z.boolean(),
            first_name: z.string().optional(),
            last_name: z.string().optional(),
            start_date: z.string().nullable().optional(),
            termination_date: z.string().nullable().optional(),
          }),
        ),
        total: z.number(),
        next_cursor: z.string().optional(),
        notice: z.string().optional(),
      }),
      handler: async ({ name, location_id, include_inactive, limit, cursor, response_format }) => {
        const dir = new Directory(ctx.client);
        const scope = await resolveScope(ctx, dir, location_id);
        const search: SearchClause[] = [];
        if (!include_inactive) search.push({ field: 'Active', type: 'eq', data: true });
        if (scope.locationIds) search.push({ field: 'Company', type: 'in', data: scope.locationIds });
        if (name) search.push({ field: 'DisplayName', type: 'contains', data: name });
        const cap = 3000;
        const { records, capped } = await ctx.client.queryAll<DeputyEmployee>('Employee', { search, sort: { DisplayName: 'asc' } }, cap);
        const locations = await dir.loadLocations();
        const needle = name?.toLowerCase();
        const detailed = response_format === 'detailed';
        const all = records
          // Re-check the name locally: the API's "contains" may be case-sensitive.
          .filter((e) => !needle || employeeDisplayName(e).toLowerCase().includes(needle) || `${e.FirstName ?? ''} ${e.LastName ?? ''}`.toLowerCase().includes(needle))
          .map((e) => ({
            id: e.Id,
            name: employeeDisplayName(e),
            primary_location_id: e.Company ?? null,
            primary_location: e.Company ? (locations.get(e.Company)?.name ?? null) : null,
            active: e.Active !== false,
            ...(detailed
              ? {
                  first_name: cleanText(e.FirstName, 80),
                  last_name: cleanText(e.LastName, 80),
                  start_date: datePart(e.StartDate) ?? null,
                  termination_date: datePart(e.TerminationDate) ?? null,
                }
              : {}),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        const page = paginate(all, limit, cursor, 'add part of a name or a location_id');
        return {
          scope: scope.label,
          employees: page.items,
          total: page.total,
          ...(page.next_cursor ? { next_cursor: page.next_cursor } : {}),
          ...(capped ? { notice: capNotice(records.length, cap, 'Add a name or location_id') } : page.notice ? { notice: page.notice } : {}),
        };
      },
    }),
  ];
}
