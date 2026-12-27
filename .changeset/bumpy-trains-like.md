---
"@fleetfrog/agent": patch
"@fleetfrog/client-tools": patch
"@fleetfrog/web": patch
"@fleetfrog/protocol": patch
---

Fleet shows attached writable Mac drives and Linux LVM thin pools the agent can read. It counts shared space once and warns if the filesystem containing your home folder is nearly full, even when the pool has space.
