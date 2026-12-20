// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type HttpConfig } from '../src/config.js';
import { httpListener, httpRefusal } from '../src/http-server.js';
import { silentLogger } from '../src/lib/log.js';
import { PreviewStore } from '../src/lib/preview.js';
import { createServer } from '../src/server.js';
import { BASE_ENV } from './harness.js';
import { MockDeputy } from './mock/deputy-mock.js';

const TOKEN = 'a-long-random-test-token-0123456789';

describe('HTTP transport', () => {
  let server: Server;
  let base: string;
  let mock: MockDeputy;
  let close: () => Promise<void>;

  beforeAll(async () => {
    mock = new MockDeputy();
    const config = loadConfig(BASE_ENV);
    const previews = new PreviewStore();
    const handler = createMcpHandler(() => createServer({ config, logger: silentLogger, previews, fetch: mock.fetch }));
    const http: HttpConfig = { host: '127.0.0.1', port: 0, token: TOKEN, allowedHosts: [], allowedOrigins: [] };
    server = createHttpServer(httpListener(http, toNodeHandler(handler), silentLogger));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = async () => {
      await new Promise((resolve) => server.close(resolve));
      await handler.close();
    };
  });
  afterAll(async () => close());

  it('answers the health check without auth', async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('refuses requests without the bearer token', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Bearer');
    const wrong = await fetch(`${base}/mcp`, { method: 'POST', body: '{}', headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
  });

  it('refuses foreign browser origins', async () => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      body: '{}',
      headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://evil.example', 'content-type': 'application/json' },
    });
    expect(res.status).toBe(403);
  });

  it('serves only /mcp', async () => {
    expect((await fetch(`${base}/other`)).status).toBe(404);
  });

  it('serves MCP with the token and never forwards it to Deputy', async () => {
    const client = new Client({ name: 'http-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
    const { tools } = await client.listTools();
    expect(tools.length).toBe(10);
    const r = await client.callTool({ name: 'deputy_locations_list', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(JSON.stringify(mock.requests)).not.toContain(TOKEN);
    await client.close();
  });

  it('will not start unsafely', () => {
    const ok: HttpConfig = { host: '127.0.0.1', port: 3000, token: TOKEN, allowedHosts: [], allowedOrigins: [] };
    expect(httpRefusal(ok)).toBeUndefined();
    expect(httpRefusal({ ...ok, token: undefined })).toContain('MCP_HTTP_TOKEN');
    expect(httpRefusal({ ...ok, token: 'short' })).toContain('too short');
    expect(httpRefusal({ ...ok, host: '0.0.0.0' })).toContain('MCP_HTTP_ALLOWED_HOSTS');
    expect(httpRefusal({ ...ok, host: '0.0.0.0', allowedHosts: ['deputy-mcp.internal'] })).toBeUndefined();
  });
});

describe('stdio transport', () => {
  it('starts without credentials, lists tools and keeps stdout clean', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/index.ts'],
      cwd: root,
      env: { PATH: process.env.PATH ?? '', LOG_LEVEL: 'debug' },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(10);
    const r = await client.callTool({ name: 'deputy_locations_list', arguments: {} });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain('not set up');
    await client.close();
  }, 30_000);
});
