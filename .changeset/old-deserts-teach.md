---
"@fleetfrog/agent": patch
---

Use much less processor time and disk while idle. The agent no longer rereads every Grok Build database every 15 seconds, and reads the branches that worktrees of one repository share once instead of once per worktree.
