---
"@fleetfrog/hub": minor
"@fleetfrog/protocol": minor
"@fleetfrog/web": minor
---

Stream project changes to open dashboards and remove the refresh interval setting. Projects and History now use Effect RPC over HTTP. Update the dashboard, CLI and MCP server with the hub. Scripts that called the old routes need to use the new RPC operations.
