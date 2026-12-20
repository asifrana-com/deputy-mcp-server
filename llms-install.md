# Installing the Deputy MCP server (instructions for AI coding assistants)

This guide is for assistants such as Cline that install MCP servers for a user.

## What you need from the user

1. **Deputy install URL.** It looks like `https://yourbusiness.na.deputy.com`. The region part varies (`na`, `au`, `uk`, `eu`).
2. **Deputy access token.** The user creates it in Deputy at `https://<install>/exec/devapp/oauth_clients`:
   - Choose **New OAuth Client**. Use any name and redirect URI `http://localhost`.
   - Choose **Save this OAuth Client**, then **Get an Access Token**.
   - The token is shown once. The user should paste it into the config themselves. Don't ask them to paste it into the chat.
3. Optional:
   - a default location id
   - an IANA time zone such as `America/New_York`
   - whether to allow changes (`DEPUTY_ENABLE_WRITES=true`; off by default)

## Requirements

Node.js 22 or newer (`node --version`).

## Config

Add this to the client's MCP settings (for Cline: `cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "deputy": {
      "command": "npx",
      "args": ["-y", "deputy-mcp-server"],
      "env": {
        "DEPUTY_BASE_URL": "https://yourbusiness.na.deputy.com",
        "DEPUTY_ACCESS_TOKEN": "<the user's token>"
      }
    }
  }
}
```

## Check it works

Call `deputy_locations_list`. It should list the user's locations and areas.

If it fails, the error explains why:

- **"The Deputy connection is not set up"**: a variable is missing or the URL isn't a `*.deputy.com` address.
- **HTTP 401**: the token is wrong or was created on another install.
- **HTTP 403**: the user's Deputy role can't see that data.

## Notes

- The server is read-only unless `DEPUTY_ENABLE_WRITES=true`. Even then, every change goes through a `*_preview` tool first. Only `deputy_changes_commit`, called with the preview's `confirmation_token`, changes anything in Deputy.
- No telemetry. The server only contacts the Deputy install URL.
