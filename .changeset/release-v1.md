---
"@fleetfrog/hub": major
"@fleetfrog/web": major
"@fleetfrog/agent": major
"@fleetfrog/site": major
---

Install FleetFrog with a Docker Compose file that runs the hub and PostgreSQL 18. Version 1 starts with a new database, so follow the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md) for a fresh installation. The hub image and agent downloads now follow the same release. Pair each machine with the signed agent for your hub version. The installer replaces only the binary. Restart the intended agent service after an upgrade.
