// Types for tools.mjs, so the TypeScript tests can import it.
export interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}
export function listBuiltTools(opts: { writes: boolean }): Promise<ListedTool[]>;
export function surfaceOf(tools: ListedTool[]): unknown[];
export function firstSentence(text: string | undefined): string;
export function toolsTable(tools: ListedTool[]): string;
export const TOOLS_START: string;
export const TOOLS_END: string;
export function replaceTable(readme: string, table: string): string;
export function tokenEstimate(tools: ListedTool[]): { per: { name: string; tokens: number }[]; total: number };
