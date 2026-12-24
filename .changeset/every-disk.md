---
"@fleetfrog/web": minor
"@fleetfrog/hub": minor
"@fleetfrog/agent": minor
"@fleetfrog/cli": minor
---

A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`.
