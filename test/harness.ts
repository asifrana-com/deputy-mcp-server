// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Connects a real MCP client to the server in-process over the Streamable HTTP
 * handler (no sockets), with Deputy replaced by the contract mock.
 */

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/lib/log.js';
import { PreviewStore } from '../src/lib/preview.js';
import { createServer } from '../src/server.js';
import { NOW, TIME_ZONE, TOKEN } from './fixtures/world.js';
import { MockDeputy } from './mock/deputy-mock.js';

export interface Harness {
  client: Client;
  mock: MockDeputy;
  previews: PreviewStore;
  call: (name: string, args?: Record<string, unknown>) => Promise<CallResult>;
  close: () => Promise<void>;
}

export interface CallResult {
  isError: boolean;
  data: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  text: string;
}

export const BASE_ENV = {
  DEPUTY_BASE_URL: 'http://localhost:4010',
  DEPUTY_ACCESS_TOKEN: TOKEN,
  DEPUTY_TIMEZONE: TIME_ZONE,
};

export async function connect(opts: { env?: Record<string, string | undefined>; mock?: MockDeputy; now?: Date; readOnly?: boolean } = {}): Promise<Harness> {
  const mock = opts.mock ?? new MockDeputy();
  const env = { ...BASE_ENV, ...opts.env };
  const config = loadConfig(env as NodeJS.ProcessEnv, { readOnly: opts.readOnly });
  const previews = new PreviewStore();
  const now = opts.now ?? NOW;
  const handler = createMcpHandler(() =>
    createServer({ config, logger: silentLogger, previews, fetch: mock.fetch, now: () => now, sleep: async () => {} }),
  );
  const client = new Client({ name: 'deputy-tests', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<CallResult> => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text?: string }[]).find((c) => c.type === 'text')?.text ?? '';
    const data = (res.structuredContent as Record<string, unknown> | undefined) ?? (JSON.parse(text) as Record<string, unknown>);
    return { isError: res.isError === true, data, text };
  };
  return {
    client,
    mock,
    previews,
    call,
    close: async () => {
      await client.close();
      await handler.close();
    },
  };
}
