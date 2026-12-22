---
"@fleetfrog/hub": patch
---

Refuse an upgrade when the project runner's base image is missing. Before, the upgrade started, failed and left the hub stopped until someone repaired the installation by hand.
