# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Setup

```bash
npm ci
npm run check    # lint, types, tests, tool-surface, README table, token budget
```

Node 22 or newer. Tests run against an in-process mock of Deputy (`test/mock`) with invented data (`test/fixtures/world.ts`). You don't need a Deputy account. `npm run mock` serves the same mock on http://127.0.0.1:4010 for trying things by hand.

## Rules for changes

- **Tools are built around tasks, not endpoints.** Keep it between about 8 and 20 tools. Name them `deputy_<resource>_<action>`.
- Every tool needs a `title`, all four annotations, a strict input schema, an output schema, and both `structuredContent` and the same JSON as text. `test/read-tools.test.ts` checks this.
- Descriptions explain what the tool does, when to use it and its limits, as if to a new colleague. Don't tell the model how to behave, and don't promote anything.
- Anything that changes data in Deputy is a `*_preview` tool plus `deputy_changes_commit`. Nothing writes in a preview.
- Free text from Deputy goes under `untrusted_text`, cleaned with `cleanText`.
- Logs carry only the allow-listed fields in `src/lib/log.ts`.
- Fixtures, screenshots and examples use clearly invented names. Never real customer data.

If you change the tool surface on purpose, run `npm run surface` and `npm run readme:tools` and commit both files.

## Live testing

`npm run smoke` runs against a real install (a trial or sandbox, never production). It reads credentials from the environment. It commits changes only with `SMOKE_COMMIT=1`.

## Commits and releases

Use [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `docs:` …). release-please builds the changelog and releases from them.

By contributing you agree that your contributions are licensed under Apache-2.0, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
