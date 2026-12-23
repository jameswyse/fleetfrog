---
"@fleetfrog/hub": major
"@fleetfrog/web": major
"@fleetfrog/agent": major
"@fleetfrog/site": major
"@fleetfrog/cli": major
"@fleetfrog/protocol": major
---

FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0.
