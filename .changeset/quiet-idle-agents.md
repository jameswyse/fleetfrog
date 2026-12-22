---
"@fleetfrog/agent": patch
"@fleetfrog/web": patch
---

Use much less CPU while a dashboard connects or disconnects. Agents checked every session and plan limit again each time, and a page left open through a hub update kept reconnecting every two seconds. That page now waits for you to reload it.
