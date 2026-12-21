---
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Delete a user's projects through the project runner before removing their account so the runner erases private project data from its event log.

Erasure can finish after the account disappears. If a backup must exclude the projects, have the owner [confirm erasure for each project](https://github.com/jameswyse/fleetfrog/blob/v1/docs/hosting.md#back-up-both-applications) before deleting the account. Otherwise treat backups as potentially containing project data.
