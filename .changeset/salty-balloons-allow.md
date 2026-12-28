---
"@fleetfrog/agent": patch
---

Clean up can remove worktrees and move main copies to Trash when they contain ignored files such as `.DS_Store` or `tsconfig.tsbuildinfo`. It also recognises `.pnpm` folders as rebuildable.
