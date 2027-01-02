# Repos

Open **Repos** before switching machines. **Local work** shows edits, commits to push, branches without an upstream and stashes. Repos remembers the last view you used. Press `/` to search the current view. Press Escape to clear the search, then again to close it.

**Local work** lists the newest work first. FleetFrog checks the modification times of paths Git reports without searching inside untracked folders. When edit times are unavailable, it uses the last commit. Stashes appear together under the newest stash's date. Older agents report undated stashes, which sort last.

On a phone, press and hold a row and choose **Open last session in folder**. To see session previews in the list, turn on **More details** in **View options**. This applies only to this browser at phone widths. Tap the row to open the checkout, then **Details** for the upstream branch, pull request title, last commit and folder path.

A parked branch isn't checked out in a folder. Stashes belong to the whole clone. The last session in a folder may have used a different branch. Check the scan times before relying on an offline machine's results.

If a checkout is unavailable, Repos keeps its last reading. Reconnect the drive or check that the agent can still read the folder. If you no longer use that checkout, an admin can open the checkout and choose **Forget checkout**. This removes the reading for everyone and leaves the files alone.

Choose **Grid** to find a clean copy or compare machines. When space is tight, focus or tap a machine heading for its full name. Choose a status mark for the branch and checkout details. In **View options**, hide machines you rarely use or move the ones you use most to the left. Projects share the grid's column order and show only the machines they use. New machines appear automatically. When signed in, choose **Sessions** in the toolbar to see the latest agent session for each repo on each machine, including linked worktrees. On a phone, look under **View options**.

| Symbol        | Meaning                                             |
| ------------- | --------------------------------------------------- |
| ✓             | Everything is committed and up to date              |
| ●             | Uncommitted changes                                 |
| ↑             | Commits to push                                     |
| ↓             | Commits to pull                                     |
| !             | Something needs attention, such as a merge conflict |
| Dotted circle | The repo isn't on this machine                      |

Choose a cell to open that repo on one machine. Choose a folder to see its changes, branches, stashes and pull requests. Choose **View options › Groups** to create or edit groups. Pinned repos stay at the top until you unpin them. Choose **●** or **↑↓** above the list to see only the repos with changes or commits to push or pull. On a smaller screen, those are under the filter button beside the search.

When GitHub confirms that two names belong to the same repo under the same owner, the grid shows one row. You can search for either name. Each copy keeps its own remote. If you pinned either name, the row stays pinned. If the names were in different groups, the current name decides the group.

Pinning, grouping or hiding the row applies to both names. A name you hid earlier stays separate until you unhide it.

Right-click a repo, group or machine for its actions, or hold it on a touchscreen. To move a repo to another group, drag its name there or choose **Move to group**. To pin it, drag it to the top. Drag a group's heading to change the order of your groups. On a touchscreen, hold the heading and choose **Move up** or **Move down**.

Choose **Hide** to leave a repo out of your **Local work** and **Grid** lists and their counts. Its files, pins and groups stay where they are. Search and **Clean up** still find it, and other people and agents still see it. To bring it back, filter the grid by **Hidden** and choose **Unhide**.

Choose **Summary** to check when each machine last scanned its repos and which copies need attention. On a wide screen, **Summary** opens beside the grid if all the machines fit. Show or hide it to remember your choice in this browser.

Press **Escape** to close a repo's menu. Use the arrow keys to move between cells and **Enter** to open one. **Home** jumps to the repo name and **End** to the last visible machine.

To select text in a repo name or group heading, hold **Alt** while you drag across it.

## Show pull requests from GitHub

**Pull requests** shows your pull requests and direct review requests, including those without a local branch. It starts with the most recently updated repo and sorts its pull requests newest first. Turn off **Group by repo** to compare updates across repos. A machine filter keeps requests without a local branch visible. Checks apply to the commit on GitHub. If the local commit differs, open the pull request to compare before relying on the checks.

If GitHub withholds checks on a private repo, FleetFrog can show **GitHub Actions** results for the same commit. Give the repo owner's [existing token](https://github.com/settings/personal-access-tokens) read access to **Actions** and save the change. You can keep the same token in FleetFrog. Your organisation may need to approve the change. FleetFrog needs access to **Contents** only to [import skills](skills.md#import-from-github) from a private repo.

Dismissing the setup reminder hides it for that owner in this browser. You can still edit the token from **Settings > GitHub**. If FleetFrog reads workflow results and later loses access, the reminder returns.

FleetFrog reads up to 100 workflow runs for each pull request's current commit. Pull requests on the same commit in a repo share one reading. FleetFrog uses the latest attempt for each workflow and event, so a passing pull request run can't hide a failed push. If older results could be missing, FleetFrog can show a failure or a running workflow, but won't report a pass. Actions results exclude checks from other apps and can't confirm a pull request is ready to merge. Open the pull request on GitHub to see all checks.

**Ready to merge** means GitHub last reported a clean merge with no outstanding required review. The session beside a machine is the latest one you can read in that folder. It can predate a branch switch.

If you're the only person on the hub and all working tokens belong to the same GitHub account, FleetFrog uses that account. Otherwise, enter your GitHub username on **Pull requests** or in **Settings › Profile**. FleetFrog looks up your account so it can still match your pull requests if you rename it. If GitHub needs a token to find you, FleetFrog can use a connection you added yourself. If GitHub can't find your managed account, save your connection again in **Settings › GitHub**.

Where the GitHub CLI is signed in, a machine finds the pull requests for the branches it has. When the hub has no GitHub connection, the list also includes open pull requests those machines find that have no local branch. When a machine scans several worktrees of the same repo together, they share one GitHub check. While FleetFrog is on screen, it checks repos that changed in the last hour more often than the rest. For checks, direct review requests and updates while all your machines are asleep, an admin can connect GitHub in **Settings › GitHub**.

It needs a [fine-grained token](https://github.com/settings/personal-access-tokens/new?name=FleetFrog&expires_in=366&pull_requests=read) with read access to pull requests. Start with one for your own account. GitHub tokens cover one owner each, so every organisation with private repos needs its own. **Settings › GitHub** then lists the owners it can't read yet, with a link that creates the right token for each. An organisation may have to approve its token before it works. Admins get an [alert](alerts.md) 14 days before a token expires.

After a rename under the same owner, FleetFrog follows GitHub's redirect. Run the command from **Settings › GitHub** in each listed folder before someone reuses the old name. If a repo changes owners, FleetFrog stops showing its pull requests. On **Pull requests**, expand the notice, check the new owner on GitHub and paste the clone URL. Run the command in each clone to update `origin`. After FleetFrog scans the repo again, open each linked project, choose **Edit repo** and select the new GitHub path.

If you don't want to connect an owner, ignore it there and the hub stops checking its repos.

To see running jobs in [Fleet](fleet.md#see-cloud-sandboxes), add read access to **Actions**. Billing access is separate.

To see GitHub Actions costs by repo in [Usage](usage.md#github-actions), give the token read access to **Plan** for a personal account or **Organization permissions** › **Administration** if you're an organisation owner. Organisation access also covers other settings. You can leave billing access off and still see pull requests. If you add billing access later, allow five minutes before checking Usage again.

You can't create a token for an organisation that you aren't a member of, or one that doesn't allow them. Machines signed in to the GitHub CLI still find the pull requests for their branches there.

Everyone who can see a repo in FleetFrog can see the pull requests FleetFrog reads, even if they can't open the repo on GitHub. The hub reads up to 20 outstanding requests and the latest approval or request for changes from up to 20 reviewers per pull request. A team counts as one request. Asking someone again moves them to awaiting review. For a partial list, open the pull request on GitHub to see everyone. On public repos with limited access, the hub shows the token owner's pull requests. The Pull requests view also includes yours and your direct reviews when GitHub returns them.

Use `fleetfrog repos pulls` or call the `repos-pulls` tool to read the list, including reviewers, comment counts, merge status, changed lines and local copies. Session details require history access. Pages start at 0. To list the most discussed pull requests across repos, use `fleetfrog repos pulls --sort comments --direction desc --group-by-repo false`. In MCP, set `sort` to `comments`, `direction` to `desc` and `groupByRepo` to `false`.

## Fetch, pull and clone

If GitHub has new commits that the machine hasn't fetched, choose **Fetch** to update the commit counts without changing your files.

In a machine's working trees, use **Pull working trees** to review a pull for every copy of the repo on that machine. The review lists paths that would be skipped and why.

Use the menu on a repo, a group or the whole page to fetch or pull several at once. Everyone who can sign in can do this.

- **Pull** only fast-forwards. It skips copies with changes to tracked files, commits to push or no upstream branch. **Pull working trees** also skips copies with untracked files.
- **Clone** puts a repo onto a machine that doesn't have it, inside one of that machine's [repository folders](fleet.md#choose-where-it-looks-for-repos).

To start with a repo that no machine has yet, choose **Fleet actions › Clone from GitHub** in the grid. Enter `owner/repo` or paste the repo's HTTPS URL, then choose the machines and folders. Each machine needs Git access to that repo over HTTPS.

Git uses the sign-in that's already on the machine. If it would need to ask for a password, the action fails instead. FleetFrog turns Git hooks off. Only scan repos you trust, because Git can still run programs named in their configuration.

You can also switch branches and stash changes on the repo page. In **Other branches**, choose **Fast-forward** to update a parked branch from its locally recorded upstream. Fetch first to refresh the upstream.

## Clean up

In **Repos → Clean up**, choose the machines to measure. You can start choosing folders as soon as one machine finishes. Each machine has up to an hour to finish its scan. These measurements last until you leave the page. They don't replace the daily figures on the Disk tab.

To change which machines you measure, go back to **Measure**. This clears the folder selections and stops any scans still running.

Choose **Package caches** to measure the pnpm store and Go build cache for the account running each agent. The sizes describe the folders. Shared files and disk snapshots can keep taking up space after cleanup.

- **pnpm** runs `pnpm store prune`. It can remove unused packages and tools, cached downloads and registry data. Keep the store if you rely on offline installs or packages you can no longer download. After moving a project, run `pnpm install` there to register its links again. FleetFrog checks known projects, but links in untracked subfolders or outside the scan can break.
- **Go** runs `go clean -cache`. The next build recompiles packages. Downloaded modules stay on the machine. If the cache folder holds a `log.txt` that Go didn't write, move it first.

Finish installs and builds before cleaning up. If a cache changes or its machine reconnects, measure again. Pruning needs a v11 store and pnpm 12.x from 12.29.0 onwards.

**Finished** means no local edits, conflicts or Git operations in progress and either a merged branch or no file changes for seven days. The filter shows both worktrees and main copies. You can select finished worktrees in one go. Tick any main copies individually.

Searches and filters keep your selections. Review every path before confirming, including folders the filters hid. FleetFrog deletes worktrees permanently and keeps their branches. Main copies go to Trash and still take up space until you empty it.

Removing a worktree also deletes its ignored files, such as `.env`. The review shows the total and up to three names. Move any you need somewhere safe first. If these files change after review, FleetFrog keeps the worktree. For a main copy, move ignored files before removal. Ignored caches such as `.DS_Store`, `*.tsbuildinfo` and `.pnpm/` can go with the folder.

To keep the code, clear build files instead. This permanently deletes everything in the listed folders, including any files you saved there. You may need to reinstall dependencies or rebuild.

Each machine checks again before it removes anything and skips busy or changed folders. If you lose the connection, check the audit log for results. Rescan a machine to include new or changed folders. When the agent can identify shared files, it excludes them from the estimated saving. On a Mac, Time Machine snapshots can hold space until they expire.

On Linux, if Clean up says `/var/lib/snapd/hostfs` is mounted, close any running Snap apps and try again.

To review merged worktrees for removal, filter **Local work** by **Merged worktrees**. On a phone, open the worktree and choose **Remove worktree** from its actions menu.

Admins can also discard changes, delete branches, stashes and worktrees, and remove whole copies.

When you confirm a discard, the agent checks the branch, commit and list of changes again. If they differ, review the files again. If the agent reports only part of the list, the dashboard still checks the repo, branch and commit. An approval request needs the complete list. The file check compares names and Git status, so it can miss further edits to a file already marked as changed. Discarding an untracked folder includes new files added inside it since the scan. If Git leaves changes in a submodule or nested repo, check that folder separately. You can still restore what Git saved from the Trash.

Finish or abort a paused Git operation before removing a worktree. If only that worktree holds a commit, you can restore it from Trash as a branch named `detached-` followed by the short commit ID.

Before it removes a copy, FleetFrog checks for work that exists only on that machine and shows you what it found. Most things you delete go to the trash on that machine, where you can restore them. To see it, open **Grid**, then **Trash** in the toolbar or under **View options**. **Trash** in the account menu also shows what you deleted from the Library. Nothing leaves that trash until you empty it, unless you turn on **Empty the repos trash** in **Settings › Automation**. The 7, 30 or 90 days start when the hub first sees the checkout in the trash. Once that time is up, FleetFrog permanently deletes it when the machine is available, including any work that exists nowhere else. If the agent stops while emptying the trash, empty it again to finish.

A clone made with `git clone --shared` or `--reference` can borrow Git history from another copy on the same machine. It breaks when that copy moves, such as to the trash or an archive, and works again if you put the copy back. Before you archive a copy, move it to the trash or delete it, FleetFrog names the clones it knows about. To keep them working, do this before the copy moves. Finish any merge, rebase, cherry-pick or revert in them, then run `git repack -a` in every one. Once every repack succeeds, delete their `.git/objects/info/alternates` files.

FleetFrog won't permanently delete a folder while a drive or network share is mounted inside it. Unmount it, then try again.

To keep a copy on the same disk but hide it, move it to the machine's **Archive folder**. To move it back, open **Grid**, then **Archive** in the toolbar or under **View options**, and choose **Unarchive** in its menu.

If a repository folder or the Archive folder is a symbolic link, FleetFrog shows the destination using the path the link points to. It keeps the subfolders under that path.

To protect a branch from **Tidy branches**, add its name in **Settings › Cleanup**.

## Share an archive across machines

Use a private shared folder outside your repo folders. Anyone with access can read the Git history, local files and secrets saved there. Only give write access to machines you trust. Keep a separate backup of the share and back up the hub, which holds the catalogue and checksums.

1. On the share, create a plain text file named `.fleetfrog-archive` containing one UUID. You can generate it with `uuidgen`. Keep that file with the archive and save the UUID separately. A replacement share needs the same UUID.
2. On each machine, mount the same folder at `~/FleetFrog Archive` for the user running the agent. You can also make that path a symbolic link to the mount. Use a stable mount path that reconnects after a restart. Each agent needs access to files created by the others. Use the same private SMB account or map the users to one identity on NFS. Enable synchronous writes on the server and disable client caching where the mount allows it.
3. Enable file locking across all machines that use the share. FleetFrog needs it to stop one machine deleting a saved copy while another restores it or empties Trash.
4. Restart the agent and turn on **Clean up repos** on each machine. The hub needs no mount. On a Mac, set up the first mount at that Mac. The first time the agent uses the share, macOS asks you to allow access to network folders.

Choose **Archive** on a main copy and review what will be saved. Restored files keep their original modification times to the second. FleetFrog leaves out recognised generated folders such as `node_modules` when the repo ignores them. It keeps other ignored files, including local settings and databases. Remove linked worktrees first. For repos with submodules, use a local archive or keep a standalone copy.

The share needs room for the files and a separate Git bundle. For every 1 GB you keep, allow about 3 GB of free space on the original disk to save the archive and 2 GB on the destination disk to restore it. FleetFrog reads both files back and checks them, then moves the entire original to Trash on its own disk. You only recover that space when you empty Trash. Even automatic cleanup checks the archive again before deleting the original. If the share is offline or damaged, the copy stays in Trash.

To restore, open **Archive** and choose **Restore** in the saved copy's menu. Choose a machine with the share mounted and pick a new folder directly inside one of its repo folders. A path starting with `~/` uses the home folder on the destination machine. Try a restore on another machine before emptying Trash. Existing folders are never replaced. If the destination can't hold two names that differ only by case, restore on a case-sensitive disk.

To delete saved copies, open **Archive**, then select them or choose **Delete permanently** in a copy's menu. Choose a machine with the share mounted, an up-to-date agent and **Clean up repos** turned on. Deletion skips the Trash. FleetFrog compares the recorded checksums of the saved files, including Git history. Even a different file timestamp can prevent a match. A checkout on another machine may lack your local changes. If a deletion stops partway through, select the copy again to finish it. Snapshots on the server can keep using space until they expire.

If the original is still in Trash, FleetFrog keeps it there when the saved copy is missing. To delete that original too, restore it from Trash, move it back to Trash, then empty Trash.

If you lose the share after emptying Trash, recover it from backup. The hub has no copy of the files. Each completed folder on the share has an `archive.json` record, a `files.tar` containing the working files and Git directory, and a `history.bundle` for Git recovery. A folder without the record is incomplete. If an agent stopped during a save, check these folders and hidden `.fleetfrog-<uuid>` staging folders next to the original before removing them.

## See what happened

When an action finishes, its result appears in the corner. **See details** shows what Git said. **Settings › Audit log** keeps every action for a year, with who started it. Only admins see the actions that only admins can start.

## Change how often it checks

While the dashboard is on screen, a saved file, commit or new branch shows within about 10 seconds. The agent searches for new clones less often when a search takes longer. A machine with many copies can take longer to show changes in the ones that have been quiet.

Admins can change how often machines check for changes in **Settings › Scanning**. While someone has the dashboard open or reads pull requests through the mobile API, the hub usually checks GitHub every two minutes in batches of up to 60 repos. Otherwise it checks every hour. The hub shares GitHub's request allowance with other tools that use the same account. When less than a fifth remains, the hub slows down to the interval in **Settings › Scanning**. If GitHub asks it to wait longer, the hub waits until then.

After a restart the hub reads the repos again, so a large collection can take several rounds. If GitHub stops answering, the hub keeps the last readings and tries again. If it misses the same repo three times in a row, it warns you in **Settings › GitHub**. To check now, choose **Rescan** on a machine's page.

If a repo is missing, make sure it's inside one of the machine's repository folders.
