---
"@fleetfrog/agent-rs": patch
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Clean up moves each finished worktree's branch to the Trash when it removes the folder. You can close the dialog while it runs. FleetFrog keeps worktrees with new commits and refuses to remove the last checkout it can find for recovery.
