---
"@fleetfrog/agent": patch
---

Update the CLI to 1.3.0 when you update the hub. In CLI 1.2, `fleetfrog-cli plan-limits` can fail when the hub reports Antigravity. The new CLI can read sessions, plan limits and Library items from newer hubs even when it doesn't recognise an agent or file type.
