---
"@fleetfrog/agent": patch
---

Cleaning up a folder no longer fails with "A process is using this folder" when the only thing using it is FleetFrog measuring disk use. While a transfer is using the folder, the cleanup says so.
