---
"@fleetfrog/agent": minor
"@fleetfrog/hub": minor
"@fleetfrog/web": minor
"@fleetfrog/protocol": minor
---

Check for updates from the account menu, **Settings › About**, `fleetfrog settings updates` or MCP. The daily check for new versions now asks fleetfrog.dev instead of GitHub. So that we can count how many hubs are in use, it sends the hub's version, roughly how old the hub is and whether it's the first check this week or month. It sends no ID, names or usage. To turn the daily check off, set `FLEETFROG_CHECK_FOR_RELEASES` to `false`. [What the check sends](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md#turn-off-the-check-for-new-versions) has the details.
