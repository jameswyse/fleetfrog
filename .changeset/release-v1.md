---
"@fleetfrog/hub": major
"@fleetfrog/web": major
"@fleetfrog/agent-rs": major
"@fleetfrog/site": major
---

Install FleetFrog on a dedicated single-node Docker Swarm with PostgreSQL 17. Use the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md) for a fresh installation. The hub image and agent downloads now follow the same release. Pair each machine with the signed agent for your hub version. The installer replaces only the binary. Restart the intended agent service after an upgrade.
