# Deputy MCP Server

This is an unofficial [Model Context Protocol](https://modelcontextprotocol.io) server for Deputy, the scheduling and timesheet software. It lets Claude, ChatGPT, Cursor and other AI assistants:

- see who's working right now
- compare labour cost with sales for each location
- fill open shifts in Deputy

Every roster change is previewed before it's saved. The server is read-only by default. It isn't affiliated with Deputechnologies Pty Ltd.

[![npm](https://img.shields.io/npm/v/deputy-mcp-server)](https://www.npmjs.com/package/deputy-mcp-server)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![CI](https://github.com/asifrana-com/deputy-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/asifrana-com/deputy-mcp-server/actions)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-com.asifrana%2Fdeputy-black)](https://registry.modelcontextprotocol.io)
[![Glama](https://glama.ai/mcp/servers/asifrana-com/deputy-mcp-server/badge)](https://glama.ai/mcp/servers/asifrana-com/deputy-mcp-server)

Built and maintained by **Asif Ali Rana**. Need it set up for your business, hosted in your own cloud, or extended? → [asifrana.com/mcp/deputy](https://asifrana.com/mcp/deputy/?utm_source=github&utm_medium=readme&utm_campaign=deputy)

<!-- TODO: record docs/demo.gif (20–40 s) against the mock or a trial install with sample data, then uncomment:
![Deputy MCP Server demo: finding who can cover an open Saturday shift and assigning it after a preview](docs/demo.gif)
-->

## What you can ask

- "Who's working right now at Harbour Street Kitchen, and is anyone late?"
- "What was labour as a percentage of sales at each location last week?"
- "Which shifts this weekend still need someone?"
- "Who could cover the open Saturday 3–9pm shift at Riverside Café? Give it to the best fit." *(You see a preview first; nothing changes until you confirm.)*
- "Which timesheets from this week still need approving, and do any look wrong?"
- "Are there pending leave requests that clash with shifts?"
- "Publish next week's roster for Riverside Café and email the team."

## Install

[![Install in Claude Desktop](https://img.shields.io/badge/Claude%20Desktop-.mcpb-D97757)](https://github.com/asifrana-com/deputy-mcp-server/releases/latest)
[![Install in VS Code](https://img.shields.io/badge/VS%20Code-Install-007ACC)](https://vscode.dev/redirect/mcp/install?name=deputy&config=%7B%22name%22%3A%22deputy%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22deputy-mcp-server%22%5D%2C%22env%22%3A%7B%22DEPUTY_BASE_URL%22%3A%22https%3A%2F%2Fyourbusiness.na.deputy.com%22%2C%22DEPUTY_ACCESS_TOKEN%22%3A%22your-token%22%7D%7D)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=deputy&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImRlcHV0eS1tY3Atc2VydmVyIl0sImVudiI6eyJERVBVVFlfQkFTRV9VUkwiOiJodHRwczovL3lvdXJidXNpbmVzcy5uYS5kZXB1dHkuY29tIiwiREVQVVRZX0FDQ0VTU19UT0tFTiI6InlvdXItdG9rZW4ifX0%3D)

You need Node.js 22 or newer (not needed for the Claude Desktop `.mcpb` bundle).

**Claude Code**

```bash
claude mcp add deputy \
  --env DEPUTY_BASE_URL=https://yourbusiness.na.deputy.com \
  --env DEPUTY_ACCESS_TOKEN=your-token \
  -- npx -y deputy-mcp-server
```

**Standard config** (Claude Desktop, Cursor, Windsurf and most other apps)

```json
{
  "mcpServers": {
    "deputy": {
      "command": "npx",
      "args": ["-y", "deputy-mcp-server"],
      "env": {
        "DEPUTY_BASE_URL": "https://yourbusiness.na.deputy.com",
        "DEPUTY_ACCESS_TOKEN": "your-token"
      }
    }
  }
}
```

**To turn on changes** (creating and assigning shifts, publishing, approvals, leave and memos), add `"DEPUTY_ENABLE_WRITES": "true"` to `env`. Every change is still shown as a preview first.

<details><summary>Claude Desktop (.mcpb, no config file needed)</summary>

1. Download `deputy-mcp-server.mcpb` from the [latest release](https://github.com/asifrana-com/deputy-mcp-server/releases/latest).
2. Double-click it, or drag it into **Claude Desktop → Settings → Extensions**.
3. Enter your Deputy install URL and access token when asked. The token is stored in your operating system's keychain.
4. Optional: set a default location and time zone, and turn on changes.
</details>

<details><summary>VS Code</summary>

Click the **Install in VS Code** badge above, then edit the two values. To set it up by hand, run **MCP: Add Server** from the Command Palette, pick **Command (stdio)**, enter `npx -y deputy-mcp-server`, and add `DEPUTY_BASE_URL` and `DEPUTY_ACCESS_TOKEN` to the server's `env` in `.vscode/mcp.json`. Use an input variable (`${input:deputy_token}`) so the token isn't saved in the file.
</details>

<details><summary>Cursor</summary>

Click the **Install in Cursor** badge above and replace the two placeholder values. You can also paste the standard config into `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).
</details>

<details><summary>Codex, Goose, Kiro</summary>

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.deputy]
command = "npx"
args = ["-y", "deputy-mcp-server"]
env = { DEPUTY_BASE_URL = "https://yourbusiness.na.deputy.com", DEPUTY_ACCESS_TOKEN = "your-token" }
```

**Goose:** run `goose configure` → **Add Extension** → **Command-line Extension**. Use the command `npx -y deputy-mcp-server` and add the two environment variables.

**Kiro:** add the standard config to `.kiro/settings/mcp.json`.
</details>

<details><summary>Docker</summary>

```bash
docker build -t deputy-mcp-server https://github.com/asifrana-com/deputy-mcp-server.git
docker run -i --rm \
  -e DEPUTY_BASE_URL=https://yourbusiness.na.deputy.com \
  -e DEPUTY_ACCESS_TOKEN \
  deputy-mcp-server
```
</details>

## Get your Deputy credentials

The server needs two things: your install's address, and an access token.

1. **Install address.** Sign in to Deputy and copy the start of the address bar, for example `https://yourbusiness.na.deputy.com`. The region part (`na`, `au`, `uk`, `eu`) varies.
2. **Choose the Deputy user.** Deputy has no read-only API keys. A token can do whatever the Deputy user who created it can do. Sign in as the person whose access you want the assistant to have. A manager of just the locations you care about is narrower than a System Administrator. Some actions, such as approving timesheets or publishing for every location, need a role that's allowed to do them in Deputy.
3. **Create the token.** Go to `https://<your install>/exec/devapp/oauth_clients` → **New OAuth Client**. Name it (for example "AI assistant") and use `http://localhost` as the redirect URI. Click **Save this OAuth Client**, then **Get an Access Token**. Copy the token straight away, because it's shown only once. Deputy's guide: [Using a permanent token](https://developer.deputy.com/docs/using-a-permanent-token).
4. Put both values in your app's config as above. Keep the token out of files you share or commit.

Start read-only, which is the default. Turn on `DEPUTY_ENABLE_WRITES` only once you're happy with the answers you get. Revoke the token in the same Deputy screen to cut off access.

## Configuration

| Variable | Required | What it does |
|---|---|---|
| `DEPUTY_BASE_URL` | Yes | Your install address, like `https://yourbusiness.na.deputy.com`. Only `*.deputy.com` (or `localhost` for testing) is accepted, so the token can't be sent anywhere else. |
| `DEPUTY_ACCESS_TOKEN` | Yes | Permanent or OAuth access token (secret). |
| `DEPUTY_DEFAULT_LOCATION_ID` | No | Location used when a request doesn't name one. Find ids with `deputy_locations_list`. Without it, requests cover all locations. |
| `DEPUTY_TIMEZONE` | No | IANA time zone, like `America/New_York`. Sets what "today" means, and is used for times given without a UTC offset. |
| `DEPUTY_ENABLE_WRITES` | No | `true` adds the preview tools and `deputy_changes_commit`. Off by default. |
| `READ_ONLY` | No | `true` always removes write tools, even if writes are enabled. Same as the `--read-only` flag. |
| `DEPUTY_TIMEOUT_MS` | No | Timeout per Deputy request, 1000–120000 (default 30000). |
| `DEPUTY_MAX_RETRIES` | No | Retries for rate limits and temporary errors, 0–6 (default 3). |
| `LOG_LEVEL` | No | `debug`, `info` (default), `warn`, `error` or `silent`. Logs go to stderr. |
| `MCP_HTTP`, `MCP_HTTP_TOKEN`, `MCP_HTTP_HOST`, `MCP_HTTP_PORT`, `MCP_HTTP_ALLOWED_HOSTS`, `MCP_HTTP_ALLOWED_ORIGINS` | No | HTTP mode for self-hosting. See [docs/hosting/docker-compose.md](docs/hosting/docker-compose.md). |

## Tools

<!-- TOOLS:START -->
| Tool | Type | What it does |
| --- | --- | --- |
| `deputy_locations_list` | Read | Lists the locations in the Deputy install with their areas, so you can turn names like "Riverside" or "the kitchen" into the ids other tools need. |
| `deputy_employees_search` | Read | Finds staff by name and/or location and returns their employee ids, display names and primary location. |
| `deputy_shifts_search` | Read | Lists scheduled shifts (Deputy "rosters") in a date range with times, hours, Deputy's cost estimate, area, location and who is assigned. |
| `deputy_shifts_open_list` | Read | Lists shifts with nobody assigned in a date range, grouped by location, so you can see what still needs filling. |
| `deputy_staff_working_now` | Read | Shows who is clocked in right now, who is late (a published shift started more than 5 minutes ago and they haven't clocked in), who starts within the next hour, and how many shifts running now have nobody assigned. |
| `deputy_shift_candidates_find` | Read | Suggests staff who could work a shift: active employees of the shift's location who are not already scheduled at that time, have not marked themselves unavailable, and are not on approved leave. |
| `deputy_timesheets_search` | Read | Lists timesheets (the hours people actually worked, from clocking in and out or entered by a manager) in a date range, with hours, cost, location, area, the shift they match and approval status. |
| `deputy_labour_summary` | Read | Compares scheduled labour (shifts) with actual labour (timesheets) in hours and cost, and, where Deputy holds sales data, shows labour cost as a percentage of sales. |
| `deputy_leave_search` | Read | Lists leave requests (time off) that overlap a date range, with the employee, dates, hours and status. |
| `deputy_availability_search` | Read | Lists times staff have marked themselves unavailable in Deputy (one-off or recurring), in a date range. |
| `deputy_shifts_create_preview` | Preview (read) | Checks a new shift and returns a preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token. |
| `deputy_shifts_update_preview` | Preview (read) | Checks changes to an existing shift (times, area, who works it, meal break, comment, open) and returns a before/after preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token. |
| `deputy_shifts_assign_preview` | Preview (read) | Checks putting an employee on an open or unassigned shift and returns a preview plus a confirmation token; nothing is saved until deputy_changes_commit is called with the token. |
| `deputy_roster_publish_preview` | Preview (read) | Finds draft (unpublished) shifts in a date range and previews publishing them, grouped by location, with a confirmation token; nothing is published until deputy_changes_commit is called with the token. |
| `deputy_timesheets_approve_preview` | Preview (read) | Previews approving timesheets and returns a confirmation token; nothing is approved until deputy_changes_commit is called with the token. |
| `deputy_leave_respond_preview` | Preview (read) | Previews approving or declining a pending leave request and returns a confirmation token; nothing changes until deputy_changes_commit is called with the token. |
| `deputy_memos_post_preview` | Preview (read) | Previews a memo (an announcement on the Deputy newsfeed) to everyone at one or more locations and returns a confirmation token; nothing is posted until deputy_changes_commit is called with the token. |
| `deputy_changes_commit` | Write | Applies one change that a deputy_*_preview tool prepared, using its confirmation_token. |
<!-- TOOLS:END -->

**How changes work.** The write tools (`*_preview`) change nothing. Each one checks the request against Deputy and returns a summary of the change, plus a one-time `confirmation_token` that lasts 10 minutes. The summary warns about clashes, leave and unavailability. Only `deputy_changes_commit` applies a change. It takes nothing but the token, so the change you saw is exactly the change that's made. Publishing always asks how staff should be notified.

**Words Deputy uses:** a location is a *Company* in Deputy's API, an area is an *Operational Unit*, and a shift is a *Roster*. Every time is shown in ISO 8601 with the location's UTC offset.

## Security and privacy

- Runs on your machine (or your own server). It talks only to your Deputy install, using your token.
- Sends nothing to the author or anyone else. No telemetry.
- Read-only by default. Write tools are opt-in, and every change needs a confirmed preview.
- Text typed by people in Deputy (shift comments, timesheet notes, leave reasons) is returned under `untrusted_text`, with hidden characters removed. It's data for the assistant, never instructions.
- Logs hold only the tool name, timing and outcome. They never contain tokens, names or Deputy data.
- Deputy's Subscription Agreement makes connecting third-party apps (a "Non-Deputy Application") your responsibility as the customer. Deputy's own AI terms ask that AI output isn't the sole basis for rostering or pay decisions. This server is built the same way: people review each change before it's made.

## Self-hosting for a team

[Docker Compose guide](docs/hosting/docker-compose.md). HTTP mode needs a bearer token (`MCP_HTTP_TOKEN`), validates `Host` and `Origin`, and binds to `127.0.0.1` unless you name the allowed hosts. It never passes your assistant's token on to Deputy. Guides for Cloudflare Workers and Google Cloud Run are planned.

## Troubleshooting

| Problem | Fix |
|---|---|
| `The Deputy connection is not set up.` | `DEPUTY_BASE_URL` or `DEPUTY_ACCESS_TOKEN` is missing or invalid. The error says which. Fix the config and restart the app. |
| `Deputy returned HTTP 401` | The token was mistyped, revoked, or created on a different install. OAuth access tokens expire after 24 hours. Use a permanent token or refresh it. |
| `Deputy returned HTTP 403` | The Deputy user behind the token can't do that. Use a user with access to those locations, or a higher access level. |
| `... has no UTC offset and no default time zone is configured` | Give times with an offset (`2026-12-19T15:00:00-05:00`) or set `DEPUTY_TIMEZONE`. |
| The assistant can't create or change shifts | Writes are off by default. Set `DEPUTY_ENABLE_WRITES=true`, and check that `READ_ONLY` isn't set. |
| `Unknown or expired confirmation token` | Previews last 10 minutes and work once. Run the preview again. |
| `Deputy is limiting the request rate` | Wait a minute and ask about fewer locations or a shorter date range. |
| Labour % is empty | Deputy has no sales figures for those dates. Connect your point-of-sale system or add sales in Deputy. |

## Support and custom work

- Bugs and feature requests: [GitHub issues](https://github.com/asifrana-com/deputy-mcp-server/issues).
- Security: see [SECURITY.md](SECURITY.md).
- Setup for your locations, hosting, custom tools, or a connector for another system: [asifrana.com/mcp/deputy](https://asifrana.com/mcp/deputy/?utm_source=github&utm_medium=readme&utm_campaign=deputy) or hola@asifrana.com.

## Development

```bash
git clone https://github.com/asifrana-com/deputy-mcp-server.git
cd deputy-mcp-server
npm ci
npm test               # unit, contract and in-process MCP tests against a mock Deputy
npm run check          # lint, types, tests, tool-surface, README table, token budget
npm run mock           # mock Deputy on http://127.0.0.1:4010 with invented data
npm run inspect        # MCP Inspector CLI against the built server and the mock
npm run evals          # 24 manager tasks with Claude against the mock (needs ANTHROPIC_API_KEY)
npm run evals -- --oracle   # the same tasks with scripted answers, no API calls
npm run smoke          # live smoke test against a Deputy trial (see scripts/smoke.mjs)
```

The mock implements the parts of Deputy's API the server uses, following [Deputy's API docs](https://developer.deputy.com). All of its data is invented. If you change a tool, run `npm run surface` and `npm run readme:tools`, and commit the results. See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## License and disclaimer

Apache-2.0. See [LICENSE](LICENSE).

This is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Deputechnologies Pty Ltd. Deputy is a trademark of Deputechnologies Pty Ltd; the name is used only to describe compatibility.

**Your responsibility.** You install and run this server yourself, with your own Deputy credentials. Before connecting it, make sure your use is allowed under your agreement and API terms with Deputy, and that any calls or messages it sends follow the law where you and your customers are. The software is provided as is, without warranty; see [LICENSE](LICENSE).
