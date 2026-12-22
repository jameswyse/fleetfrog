---
"@fleetfrog/cli": patch
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
---

Update the CLI with the hub and restart MCP servers. Only the first page of `history-session` now includes session totals, so later pages open faster. As in `history-usage`, `input` excludes `cacheRead` and `cacheWrite`. These fields replace `cached`, and `reported` moves inside `usage`.
