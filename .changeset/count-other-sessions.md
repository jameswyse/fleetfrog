---
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
"@fleetfrog/protocol": patch
---

Usage keeps counting other sessions when the hub can't read one. It retries the failed session on the next pass and logs its ID. Usage also shows the same machine and agent names as the rest of the dashboard.
