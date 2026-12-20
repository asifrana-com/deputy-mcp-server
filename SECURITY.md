# Security policy

## Reporting a vulnerability

Please report security problems privately. Don't open a public issue.

1. **Preferred:** use GitHub's private vulnerability reporting. Go to the **Security** tab → **Report a vulnerability**.
2. Or email **hola@asifrana.com** with "Security: deputy-mcp-server" in the subject.

Include the version, how you ran it (stdio or HTTP, which client), the steps to reproduce, and the impact. **Don't send real Deputy tokens or customer data.** The mock in `test/mock` can reproduce most issues.

You'll get a reply within 5 working days. Fixes for confirmed issues ship in a patch release, with credit if you'd like it.

## Supported versions

Only the latest 0.x release gets security fixes until 1.0.0.

## How the server protects your data

- Tokens come only from environment variables or the host's secret store (`sensitive` in the MCPB manifest, `isSecret` in the registry entry). They never appear in tool arguments, URLs, logs or error messages.
- `DEPUTY_BASE_URL` must be a `*.deputy.com` address (or `localhost` for testing), so a token can't be sent to another host.
- Read-only by default. Write tools appear only with `DEPUTY_ENABLE_WRITES=true`, and `READ_ONLY=true` / `--read-only` always wins. Every change is previewed. The commit needs a single-use token that expires after 10 minutes.
- Text from Deputy is returned under `untrusted_text`, with control, zero-width and bidi characters removed.
- HTTP mode needs a bearer token, validates `Host` and `Origin`, binds to `127.0.0.1` by default, and never forwards the client's token to Deputy.
- Logs (stderr, JSON) hold only the tool name, duration, outcome, HTTP status and route template.
- No telemetry: the only network destination is your Deputy install.

## Out of scope

Deputy's own security, and what the Deputy user behind a token is allowed to do in Deputy. Report Deputy issues to Deputy.
