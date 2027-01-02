---
"@fleetfrog/hub": minor
---

Alert when the database's indexes are out of date. PostgreSQL sorts text by rules from its operating system, and a newer image can change them under indexes that were built with the old ones. The alert links to the steps that rebuild them, and `compose.yaml` now names the PostgreSQL image's Debian release so new installs don't move to another by themselves.
