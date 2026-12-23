---
"@fleetfrog/agent": patch
---

Keep local files that Git doesn't mention. Before a checkout or worktree is deleted, its list of ignored files now includes ones inside new folders and tracked files whose edits you told Git to hide. A file saved while a deletion is being checked stops the deletion. Pulls and branch switches stop instead of replacing an ignored file, stopping a pull lets Git finish writing files, and a stash that saved nothing says so.
