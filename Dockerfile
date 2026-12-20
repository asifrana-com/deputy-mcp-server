# syntax=docker/dockerfile:1
# Not yet built or tested: Docker wasn't available where this was written. Build with
#   docker build -t deputy-mcp-server .
# stdio:  docker run -i --rm -e DEPUTY_BASE_URL -e DEPUTY_ACCESS_TOKEN deputy-mcp-server
# HTTP:   docker run --rm -p 3000:3000 -e MCP_HTTP=1 -e MCP_HTTP_HOST=0.0.0.0 \
#           -e MCP_HTTP_ALLOWED_HOSTS=localhost -e MCP_HTTP_TOKEN -e DEPUTY_BASE_URL -e DEPUTY_ACCESS_TOKEN deputy-mcp-server

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY scripts/postbuild.mjs scripts/postbuild.mjs
COPY src src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-alpine
LABEL io.modelcontextprotocol.server.name="com.asifrana/deputy" \
      org.opencontainers.image.source="https://github.com/asifrana-com/deputy-mcp-server" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.description="Unofficial MCP server for Deputy. Read-only by default."
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD [ "sh", "-c", "[ -z \"$MCP_HTTP\" ] || wget -qO- http://127.0.0.1:${MCP_HTTP_PORT:-3000}/healthz >/dev/null" ]
ENTRYPOINT ["node", "dist/index.js"]
