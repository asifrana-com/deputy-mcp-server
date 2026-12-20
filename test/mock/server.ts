// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/** Serves the contract mock over real HTTP, for the Inspector, evals and trying things by hand. */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MockDeputy } from './deputy-mock.js';

export async function startMockServer(port = 0, mock = new MockDeputy()): Promise<{ server: Server; url: string; mock: MockDeputy }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
    const response = await mock.fetch(`http://localhost${req.url ?? '/'}`, { method: req.method, headers, body });
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, url, mock };
}
