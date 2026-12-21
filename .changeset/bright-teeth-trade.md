---
"@fleetfrog/hub": patch
---

Upgrade without resetting Projects. An upgrade no longer refuses after you have stopped the hub because of how earlier versions saved projects. If a backup fails, such as when the disk is full, it removes the incomplete files and starts the hub again.
