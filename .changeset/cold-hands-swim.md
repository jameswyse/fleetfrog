---
"@fleetfrog/hub": patch
---

Stop the database writing temporary files to disk each time a long session's tool calls are prepared or a much-copied session's threads are matched. A hub with long sessions now writes far less to its disk.
