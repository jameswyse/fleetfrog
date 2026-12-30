---
"@fleetfrog/hub": major
"@fleetfrog/web": major
"@fleetfrog/agent": major
"@fleetfrog/client-tools": major
---

Remove decisions and results from projects. Updating the hub permanently deletes every decision and result you saved. Problems, Library items and sessions stay. To update the hub, first change its `image` in `compose.yaml` to `ghcr.io/jameswyse/fleetfrog-hub:2`. The Records tab, the buttons for recording a decision, and the ticks and decision marks in the Library are gone, along with the `projects-record` tool, `fleetfrog projects record`, `--earlier`, `--confirmed` and requests to confirm a result.
