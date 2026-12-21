---
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
---

Show Projects to signed-in owners without a build flag. The hub defaults to the cluster store. Deleting a project removes its names, paths and account IDs from the Domain log.

V1 trials must reset Projects. Restart memory trials. For cluster trials, take a stopped backup, follow the runner schema reset in docs/hosting.md when the upgrade reports an old log, then recreate projects and review client access.
