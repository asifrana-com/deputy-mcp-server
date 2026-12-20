// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared helpers for the tool-surface snapshot, the README tool table and the
 * token-cost report. They work on a tools/list result, so the scripts (built
 * server) and the tests (source) produce identical output.
 */

/** Lists the tools of the built server (dist/) in-process, with no Deputy calls. */
export async function listBuiltTools({ writes }) {
  const { createMcpHandler } = await import('@modelcontextprotocol/server');
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const { createServer } = await import('../../dist/server.js');
  const { loadConfig } = await import('../../dist/config.js');
  const { silentLogger } = await import('../../dist/lib/log.js');
  const { PreviewStore } = await import('../../dist/lib/preview.js');
  const config = loadConfig({ DEPUTY_ENABLE_WRITES: writes ? 'true' : 'false' });
  const previews = new PreviewStore();
  const handler = createMcpHandler(() => createServer({ config, logger: silentLogger, previews }));
  const client = new Client({ name: 'deputy-scripts', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://scripts.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
  );
  const { tools } = await client.listTools();
  await client.close();
  await handler.close();
  return tools;
}

/** The parts of each tool that clients and models depend on, in a stable order. */
export function surfaceOf(tools) {
  return tools.map((t) => ({
    name: t.name,
    title: t.title ?? t.annotations?.title ?? null,
    annotations: {
      readOnlyHint: t.annotations?.readOnlyHint,
      destructiveHint: t.annotations?.destructiveHint,
      idempotentHint: t.annotations?.idempotentHint,
      openWorldHint: t.annotations?.openWorldHint,
    },
    description: t.description,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
  }));
}

export function firstSentence(text) {
  const m = /^(.+?[.!?])(\s|$)/s.exec(text ?? '');
  return (m ? m[1] : (text ?? '')).replace(/\s+/g, ' ').trim();
}

/** Markdown table for the README, between the TOOLS markers. */
export function toolsTable(tools) {
  const rows = tools.map((t) => {
    const kind = t.annotations?.readOnlyHint === false ? 'Write' : t.name.endsWith('_preview') ? 'Preview (read)' : 'Read';
    return `| \`${t.name}\` | ${kind} | ${firstSentence(t.description).replace(/\|/g, '\\|')} |`;
  });
  return ['| Tool | Type | What it does |', '| --- | --- | --- |', ...rows].join('\n');
}

export const TOOLS_START = '<!-- TOOLS:START -->';
export const TOOLS_END = '<!-- TOOLS:END -->';

export function replaceTable(readme, table) {
  const start = readme.indexOf(TOOLS_START);
  const end = readme.indexOf(TOOLS_END);
  if (start < 0 || end < start) throw new Error('README.md has no TOOLS:START / TOOLS:END markers.');
  return `${readme.slice(0, start + TOOLS_START.length)}\n${table}\n${readme.slice(end)}`;
}

/** About 4 characters per token for what a client sends the model: name, title, description, input schema. */
export function tokenEstimate(tools) {
  const per = tools.map((t) => ({
    name: t.name,
    tokens: Math.ceil(JSON.stringify({ name: t.name, title: t.title, description: t.description, input_schema: t.inputSchema }).length / 4),
  }));
  return { per, total: per.reduce((n, p) => n + p.tokens, 0) };
}
