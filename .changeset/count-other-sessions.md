---
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
"@fleetfrog/protocol": patch
---

Usage keeps counting other sessions when the hub can't read one. The hub logs the session ID once while it keeps retrying. The dashboard warns when usage may be incomplete. Usage also shows the same machine and agent names as the rest of the dashboard.

The hub retries background database operations if PostgreSQL temporarily switches to read-only mode.
