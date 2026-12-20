// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * The guard in front of the Streamable HTTP transport: health check, a single
 * /mcp path, Host and Origin validation (DNS rebinding), and a bearer token
 * compared in constant time. The client's token is never sent on to Deputy.
 */

import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostHeaderValidation, localhostHostValidation, localhostOriginValidation, originValidation } from '@modelcontextprotocol/node';
import type { HttpConfig } from './config.js';
import type { Logger } from './lib/log.js';
import { SERVER_NAME } from './version.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Reasons not to start the HTTP transport, or undefined when it is safe to. */
export function httpRefusal(http: HttpConfig): string | undefined {
  if (!http.token) {
    return 'HTTP mode needs MCP_HTTP_TOKEN: a long random string that clients send as "Authorization: Bearer <token>".';
  }
  if (http.token.length < 24) return 'MCP_HTTP_TOKEN is too short; use at least 24 random characters.';
  if (!LOOPBACK.has(http.host) && !http.allowedHosts.length) {
    return `Binding to ${http.host} exposes the server beyond this machine. Set MCP_HTTP_ALLOWED_HOSTS to the host names clients use (DNS rebinding protection).`;
  }
  return undefined;
}

type NodeHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

/** Health check, path check, Host and Origin validation and bearer auth in front of the MCP handler. */
export function httpListener(http: HttpConfig, mcp: NodeHandler, logger: Logger): NodeHandler {
  const validateHost = http.allowedHosts.length ? hostHeaderValidation(http.allowedHosts) : localhostHostValidation();
  const validateOrigin = http.allowedOrigins.length ? originValidation(http.allowedOrigins) : localhostOriginValidation();
  const expected = Buffer.from(`Bearer ${http.token ?? ''}`);
  return async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/healthz' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    if (path !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"Not found. The MCP endpoint is /mcp."}');
      return;
    }
    if (!validateHost(req, res)) return;
    if (!validateOrigin(req, res)) return;
    const given = Buffer.from(req.headers.authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      logger.info({ msg: 'http request rejected', status: 401, reason: 'bad or missing bearer token' });
      res
        .writeHead(401, { 'content-type': 'application/json', 'www-authenticate': `Bearer realm="${SERVER_NAME}"` })
        .end('{"error":"Missing or invalid bearer token."}');
      return;
    }
    // The client's bearer token stops here: Deputy calls use DEPUTY_ACCESS_TOKEN only.
    delete req.headers.authorization;
    await mcp(req, res);
  };
}
