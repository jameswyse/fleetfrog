---
"@fleetfrog/agent": patch
---

Archive and unarchive checkouts when a repository folder or the Archive folder is a symbolic link, such as to another disk. They could lose their group folder, or stay listed as active so that they couldn't be unarchived.
