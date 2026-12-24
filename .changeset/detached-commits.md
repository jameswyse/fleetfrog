---
"@fleetfrog/agent": patch
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
---

Repos and the `repos` tool no longer call a copy clean when a detached HEAD holds commits that no branch, tag or remote has. They count as commits to push. Machines report them once their agent updates.
