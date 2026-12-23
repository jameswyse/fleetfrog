---
"@fleetfrog/hub": minor
---

Run the hub and PostgreSQL 18 from one Compose file. A code from the hub's container creates the first account, so nobody else on the network can claim a new hub. The `1` image tag gets every 1.x release. The hub saves a copy of the database before an upgrade changes it, and `fleetfrog-hub` has commands to back up, restore and undo an upgrade.
