# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [0.1.0] - 2026-12-20

### Added

- 10 read tools:
  - `deputy_locations_list`, `deputy_employees_search`
  - `deputy_shifts_search`, `deputy_shifts_open_list`
  - `deputy_staff_working_now`, `deputy_shift_candidates_find`
  - `deputy_timesheets_search`, `deputy_labour_summary` (scheduled vs actual hours and cost, labour % of sales)
  - `deputy_leave_search`, `deputy_availability_search`
- 7 preview tools and `deputy_changes_commit`. These appear only with `DEPUTY_ENABLE_WRITES=true`:
  - create, update and assign shifts
  - publish the roster, with a required notification choice
  - approve timesheets
  - answer leave
  - post memos
- stdio transport (default). Streamable HTTP with a bearer token, Host and Origin checks, and loopback binding.
- MCPB manifest, MCP Registry `server.json`, Dockerfile, and a Docker Compose guide.
- Contract mock of the Deputy API, in-process MCP tests, tool-surface snapshot, token budget, and an eval suite (24 tasks).
