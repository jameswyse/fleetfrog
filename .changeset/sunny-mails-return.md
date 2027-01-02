---
"@fleetfrog/hub": patch
---

Stop reading every session from the database every two seconds while a session's upload is unfinished. The hub now uses less CPU while idle.
