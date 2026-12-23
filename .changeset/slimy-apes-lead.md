---
"@fleetfrog/hub": minor
---

Store Library files in their own Docker volume, or in a folder such as a mounted NAS. The hub checks each file as it arrives, keeps every version, and holds deleted items in the trash for 30 days. Upgrades never remove the files. The hub backup leaves them out, so back them up separately.
