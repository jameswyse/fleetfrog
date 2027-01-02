---
"@fleetfrog/hub": patch
---

Stop reading every session from the database every two seconds while nothing is waiting to be counted or described. An idle hub now does far less database work.
