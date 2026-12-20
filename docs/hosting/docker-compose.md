# Self-hosting with Docker Compose

Run one shared copy of the server for a team, over Streamable HTTP, on a machine you control.

> **Status:** this guide is written but hasn't been tested yet. The image hasn't been built on the release machine. Treat it as a draft until this note is removed.

## What HTTP mode does

- Serves MCP at `/mcp` and a health check at `/healthz`.
- Needs a bearer token. Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. Requests without it get `401`.
- Checks the `Host` header (DNS rebinding protection) and any browser `Origin`.
- Binds to `127.0.0.1` unless you set `MCP_HTTP_HOST`. Binding to any other address needs `MCP_HTTP_ALLOWED_HOSTS`.
- Calls Deputy with `DEPUTY_ACCESS_TOKEN` only. The client's bearer token is never passed on.

Everyone who has `MCP_HTTP_TOKEN` acts as the Deputy user behind `DEPUTY_ACCESS_TOKEN`. Share it only with people who should have that access, and leave writes off unless the team needs them.

## docker-compose.yml

```yaml
services:
  deputy-mcp:
    build: https://github.com/asifrana-com/deputy-mcp-server.git
    # or, from a clone of the repo: build: .
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"   # publish on loopback; put a TLS proxy in front for remote use
    environment:
      MCP_HTTP: "1"
      MCP_HTTP_HOST: "0.0.0.0"              # inside the container
      MCP_HTTP_PORT: "3000"
      MCP_HTTP_ALLOWED_HOSTS: "localhost,127.0.0.1,mcp.example.internal"
      MCP_HTTP_TOKEN: ${MCP_HTTP_TOKEN}     # long random string, e.g. `openssl rand -hex 32`
      DEPUTY_BASE_URL: ${DEPUTY_BASE_URL}
      DEPUTY_ACCESS_TOKEN: ${DEPUTY_ACCESS_TOKEN}
      DEPUTY_TIMEZONE: "America/New_York"
      DEPUTY_ENABLE_WRITES: "false"
```

Put the three secrets in a `.env` file next to `docker-compose.yml` (keep it out of git), then run:

```bash
docker compose up -d
curl http://127.0.0.1:3000/healthz        # {"status":"ok"}
```

## Connect a client

Claude Code:

```bash
claude mcp add --transport http deputy http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $MCP_HTTP_TOKEN"
```

Other clients: use the URL `http://<host>:3000/mcp` with the same `Authorization` header.

For access from other machines, put a reverse proxy with TLS (Caddy, nginx, Traefik) in front. Add its public host name to `MCP_HTTP_ALLOWED_HOSTS`. If browser-based clients connect, add their origins' host names to `MCP_HTTP_ALLOWED_ORIGINS`.

## Planned

Guides for Cloudflare Workers and Google Cloud Run are planned. They'll be added once they've been tested.
