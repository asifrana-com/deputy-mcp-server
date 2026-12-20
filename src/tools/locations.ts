// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import { Directory, type ToolContext } from '../domain.js';
import { readHints } from '../lib/annotations.js';
import { responseFormatSchema } from '../lib/format.js';
import { defineTool } from '../lib/tool.js';

export function locationTools(ctx: ToolContext) {
  return [
    defineTool({
      name: 'deputy_locations_list',
      hints: readHints('List locations and areas'),
      description: [
        'Lists the locations in the Deputy install with their areas, so you can turn names like "Riverside" or "the kitchen" into the ids other tools need.',
        'In Deputy a location is called a Company and an area (department) is an OperationalUnit; every shift and timesheet belongs to one area, and every area to one location.',
        'Use this first when a request mentions a place by name, or to see which location is the configured default. Archived locations and areas are left out unless include_archived is true.',
        'Non-workplace entries (is_workplace false) are groupings such as a head office or region; staff are not scheduled there.',
      ].join(' '),
      input: z.strictObject({
        include_archived: z.boolean().default(false).describe('Also list archived locations and areas.'),
        response_format: responseFormatSchema,
      }),
      output: z.object({
        locations: z.array(
          z.object({
            id: z.number(),
            name: z.string(),
            code: z.string().optional(),
            active: z.boolean(),
            is_workplace: z.boolean(),
            parent_id: z.number().optional(),
            is_default: z.boolean(),
            areas: z.array(z.object({ id: z.number(), name: z.string(), active: z.boolean().optional() })),
          }),
        ),
        default_location_id: z.number().nullable(),
        count: z.number(),
      }),
      handler: async ({ include_archived, response_format }) => {
        const dir = new Directory(ctx.client);
        const locations = await dir.loadLocations();
        const areas = await dir.loadAreas();
        const detailed = response_format === 'detailed';
        const list = [...locations.values()]
          .filter((l) => include_archived || l.active)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((l) => ({
            id: l.id,
            name: l.name,
            ...(l.code ? { code: l.code } : {}),
            active: l.active,
            is_workplace: l.isWorkplace,
            ...(detailed && l.parentId ? { parent_id: l.parentId } : {}),
            is_default: l.id === ctx.config.defaultLocationId,
            areas: [...areas.values()]
              .filter((a) => a.locationId === l.id && (include_archived || a.active))
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((a) => ({ id: a.id, name: a.name, ...(detailed ? { active: a.active } : {}) })),
          }));
        return { locations: list, default_location_id: ctx.config.defaultLocationId ?? null, count: list.length };
      },
    }),
  ];
}
