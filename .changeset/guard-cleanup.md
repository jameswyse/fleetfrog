---
"@fleetfrog/agent": patch
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Cleanup identifies nested repositories and refuses to delete them. Moving or deleting a checkout leaves broken worktrees in place. Moves preserve relative Git links even when a parent folder is a symlink. The agent checks for changes to the stash list before dropping a stash.

Restore reports worktrees that may still point to an occupied checkout path. Removing a trashed worktree through Git no longer blocks restoring or emptying the rest of the checkout.
