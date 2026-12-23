---
"@fleetfrog/agent": minor
"@fleetfrog/hub": minor
"@fleetfrog/protocol": minor
"@fleetfrog/web": minor
"@fleetfrog/cli": minor
---

Search DeepSeek Harness sessions and see their reported usage alongside Codex and Claude Code. Collection starts automatically on each machine. You can turn it off in Settings under Sessions. FleetFrog uses Fireworks list prices to estimate the cost of DeepSeek V4.1 Flash 1214.

In the CLI and MCP, `history-usage` returns `null` for `total` when no session reported usage. When `history-session` returns `usage.reported` as `false`, it omits token counts.
