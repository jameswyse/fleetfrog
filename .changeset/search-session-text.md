---
"@fleetfrog/cli": minor
---

`history-search` and its MCP tool ignore case, need at least three characters and return matches from the newest session first. They search messages, tool calls and tool results, and no longer match a session's working folder. The preview in `history-sessions` is now the session's title. Update the CLI with the hub, restart MCP servers, and start saved searches from the first page.
