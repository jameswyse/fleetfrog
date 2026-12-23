---
"@fleetfrog/agent": patch
---

Keep local files that Git doesn't mention. Before a checkout or worktree is deleted, its list of ignored files now includes ones inside new folders and tracked files whose edits you told Git to hide. A new file saved during the deletion stops it. Checking a checkout fails when a remote's tags can't be read, instead of reporting that no tags would be lost.

Pulls and branch switches stop instead of replacing an ignored file. Stash, Discard and a switch that stashes or discards changes stop when Git is set to ignore changes to a file, because a stash would lose them. A stash that saved nothing says so.

Stopping a pull lets Git finish writing files. Stopping the agent's service on Linux does too, once you run `fleetfrog service install` again.
