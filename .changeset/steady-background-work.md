---
"@fleetfrog/hub": patch
---

If something unexpected goes wrong in the hub's background work, such as reading new sessions or counting usage, it logs the error and tries again. Before, that work stopped until the hub restarted.
