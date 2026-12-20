// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * One way to register a tool: strict input schema, output schema,
 * structuredContent plus the same JSON as text, title and all four hints,
 * timing and outcome logging, and errors turned into isError results.
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { ToolHints } from './annotations.js';
import { describeError, errorResult, ToolError, type VendorAdvice } from './errors.js';
import { CursorError } from './format.js';
import type { Logger } from './log.js';

export interface ToolDefinition<I extends z.ZodObject, O extends z.ZodObject> {
  name: string;
  description: string;
  hints: ToolHints;
  input: I;
  output: O;
  handler: (args: z.output<I>) => Promise<z.input<O>>;
}

export interface RegisterContext {
  logger: Logger;
  advice: VendorAdvice;
}

/** Keeps the generic types when building a list of tools. */
export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(def: ToolDefinition<I, O>): ToolDefinition<I, O> {
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyToolDefinition = ToolDefinition<any, any>;

export function registerTools(server: McpServer, tools: AnyToolDefinition[], ctx: RegisterContext): void {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.hints.title,
        description: tool.description,
        inputSchema: tool.input,
        outputSchema: tool.output,
        annotations: { ...tool.hints },
      },
      // The SDK has already validated args against the input schema.
      async (args: unknown) => {
        const started = performance.now();
        try {
          const result = (await tool.handler(args)) as Record<string, unknown>;
          ctx.logger.info({ msg: 'tool call', tool: tool.name, outcome: 'ok', duration_ms: elapsed(started) });
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (err) {
          const e = err instanceof CursorError ? new ToolError(err.message, { field: 'cursor' }) : err;
          ctx.logger.info({
            msg: 'tool call',
            tool: tool.name,
            outcome: e instanceof ToolError ? 'rejected' : 'error',
            duration_ms: elapsed(started),
          });
          return errorResult(describeError(e, ctx.advice));
        }
      },
    );
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
