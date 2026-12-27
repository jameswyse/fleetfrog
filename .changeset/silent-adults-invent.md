---
"@fleetfrog/agent": patch
---

Refuse to remove a worktree when stashing its changes would overwrite a file, such as an ignored one inside a folder that replaced a tracked file.
