---
"@fleetfrog/hub": patch
---

Upgrade without resetting Projects. An upgrade no longer refuses after you have stopped the hub because of how earlier versions saved projects. Backups save the Docker images before stopping the hub, so running out of space for them leaves it running.
