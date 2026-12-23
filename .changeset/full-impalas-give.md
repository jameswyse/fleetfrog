---
"@fleetfrog/hub": patch
---

Failed sign-ins behind a proxy that sends `X-Forwarded-For` count against the visitor's own address, so one person's failures no longer make everyone wait. Repeated failures keep the longest wait instead of starting again after it.
