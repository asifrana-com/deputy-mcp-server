#!/usr/bin/env node
// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * Command-line entry: stdio by default, Streamable HTTP with --http.
 * stdout belongs to the MCP protocol in stdio mode; everything else goes to stderr.
 */

import { createServer as createHttpServer } from 'node:http';
import { parseArgs } from 'node:util';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { loadConfig, loadHttpConfig } from './config.js';
import { httpListener, httpRefusal } from './http-server.js';
import { createLogger } from './lib/log.js';
import { PreviewStore } from './lib/preview.js';
import { createServer } from './server.js';
import { SERVER_NAME, VERSION } from './version.js';

const HELP = `${SERVER_NAME} ${VERSION}
Unofficial MCP server for Deputy. Read-only unless DEPUTY_ENABLE_WRITES=true.

Usage: deputy-mcp-server [options]

Options:
  --http             Serve Streamable HTTP instead of stdio (also MCP_HTTP=1).
  --host <host>      HTTP bind address (default 127.0.0.1, or MCP_HTTP_HOST).
  --port <port>      HTTP port (default 3000, or MCP_HTTP_PORT).
  --read-only        Never register write tools, whatever DEPUTY_ENABLE_WRITES says.
  --version          Print the version.
  --help             Print this help.

Environment:
  DEPUTY_BASE_URL             Your install, e.g. https://yourbusiness.na.deputy.com
  DEPUTY_ACCESS_TOKEN         Permanent or OAuth access token (secret)
  DEPUTY_DEFAULT_LOCATION_ID  Location used when a tool call names none
  DEPUTY_TIMEZONE             IANA zone for times given without an offset
  DEPUTY_ENABLE_WRITES        true to add the preview and commit tools
  READ_ONLY                   true to force read-only (wins over everything)
  MCP_HTTP_TOKEN              Bearer token clients must send in HTTP mode (required)
  MCP_HTTP_ALLOWED_HOSTS      Host names allowed when binding beyond localhost
  MCP_HTTP_ALLOWED_ORIGINS    Browser origins (host names) allowed to call the server
  LOG_LEVEL                   debug | info | warn | error | silent (default info)

Docs: https://asifrana.com/mcp/deputy/
`;

async function main(): Promise<void> {
  let values: { http?: boolean; host?: string; port?: string; 'read-only'?: boolean; version?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      options: {
        http: { type: 'boolean' },
        host: { type: 'string' },
        port: { type: 'string' },
        'read-only': { type: 'boolean' },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }));
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n\n${HELP}`);
    process.exit(2);
  }
  if (values.help) {
    process.stderr.write(HELP);
    return;
  }
  if (values.version) {
    process.stderr.write(`${VERSION}\n`);
    return;
  }

  const config = loadConfig(process.env, { readOnly: values['read-only'] });
  const logger = createLogger(config.logLevel);
  for (const problem of config.problems) logger.warn({ msg: 'configuration', reason: problem });
  const previews = new PreviewStore();
  const factory = () => createServer({ config, logger, previews });
  const useHttp = values.http === true || process.env.MCP_HTTP === '1' || process.env.MCP_HTTP === 'true';

  if (!useHttp) {
    const handle = serveStdio(factory, { onerror: (e) => logger.error({ msg: 'stdio error', reason: e.name }) });
    logger.info({ msg: 'started', transport: 'stdio', writes: config.writesEnabled });
    const stop = () => {
      void handle.close().finally(() => process.exit(0));
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    process.stdin.once('end', stop);
    return;
  }

  const port = values.port !== undefined ? Number(values.port) : undefined;
  const http = loadHttpConfig(process.env, { host: values.host, port });
  const refusal = httpRefusal(http);
  if (refusal) {
    process.stderr.write(`${refusal}\n`);
    process.exit(2);
  }
  const handler = createMcpHandler(factory, {
    onerror: (e) => logger.warn({ msg: 'http handler error', reason: e.name }),
    logger: { warn: () => logger.warn({ msg: 'sdk warning' }) },
  });
  const server = createHttpServer(httpListener(http, toNodeHandler(handler), logger));
  server.listen(http.port, http.host, () => {
    logger.info({ msg: 'started', transport: 'http', host: http.host, port: http.port, writes: config.writesEnabled });
  });
  const stop = () => {
    server.close();
    void handler.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((err: unknown) => {
  process.stderr.write(`${SERVER_NAME} failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
