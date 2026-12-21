---
"@fleetfrog/hub": patch
---

Upgrade without resetting Projects. An upgrade no longer refuses after you have stopped the hub because of how earlier versions saved projects. A backup checks for free space before it stops anything. If it fails later, it removes the incomplete files and starts the hub again.
