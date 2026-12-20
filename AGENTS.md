# AGENTS.md

Notes for AI coding agents working on this repository.

## What this is

An unofficial MCP server for Deputy, the workforce scheduling software. It's written in TypeScript on Node 22+, ESM, with `@modelcontextprotocol/server` v2 and Zod v4. It's read-only by default. Writes go through `*_preview` tools and `deputy_changes_commit`.

## Layout

- `src/index.ts`: the CLI. stdio by default; `--http` for Streamable HTTP.
- `src/http-server.ts`: the HTTP guard (bearer, Host, Origin, `/healthz`).
- `src/server.ts`: the server factory and the `instructions` primer.
- `src/config.ts`: environment parsing. Missing credentials don't stop startup.
- `src/client.ts`: the Deputy API client.
  - Resource API `QUERY` with paging
  - `supervise/*` writes
  - `/api/v2/metrics/raw` for sales
- `src/domain.ts`: location scope, date ranges, and mapping Deputy records to tool output.
- `src/tools/*.ts`: one file per area.
  - `pending.ts` holds the preview payloads.
  - `commit.ts` applies them.
- `src/lib/*.ts`: HTTP retries, errors, annotations, the preview store, formatting, time, logging, and tool registration.
- `test/`: unit tests, the contract mock (`test/mock/deputy-mock.ts`), the invented fixture world (`test/fixtures/world.ts`), and in-process MCP tests.
- `scripts/`: tool surface, README table, token cost, Inspector, smoke test, mock server, MCPB pack, social image.
- `evals/`: 24 manager tasks with hand-checked answers (`tasks.ts`) and a runner that uses the Anthropic API (`run.ts`). Each task has a scripted oracle; `test/evals.test.ts` grades the oracles, so a changed tool that breaks an answer key fails `npm test`.

## Commands

```bash
npm run check        # run before you finish: lint, types, tests, surface, README table, token budget
npm test
npm run surface      # after a deliberate tool change
npm run readme:tools # after a deliberate tool change
```

## Rules

- Keep to 8–20 task-shaped tools named `deputy_<resource>_<action>`. Don't add a generic "call any endpoint" tool.
- Every tool needs:
  - a title
  - all four annotations
  - `z.strictObject` input
  - an output schema
  - a description written for a new colleague, with no behavioural instructions and no promotion
- Never write to Deputy outside `deputy_changes_commit`.
- Free text from Deputy goes under `untrusted_text` via `cleanText`.
- Log only through `src/lib/log.ts`. Never log bodies, tokens or names. Nothing may write to stdout except the MCP transport.
- Use only invented data in fixtures and docs. Never contact Deputy or use real accounts in tests.
