---
"@fleetfrog/agent": patch
---

FleetFrog checks more before it deletes work for good. A commit or tag counts as safe only if a remote has it now, not when the machine last heard about it. Permanent deletion stops when a file outside a cache was saved after you reviewed the copy, and so does removing a worktree when an ignored file was. Stashing refuses, instead of losing the edit, when Git hides a change in a file with an unusual name.
