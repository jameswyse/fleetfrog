# Use the command line

`fleetfrog` runs on Linux and macOS. You can read your projects, sessions and Library on a computer without adding that computer to your fleet.

## Install and sign in

If you already run the [machine agent](fleet.md), you have the command line. Otherwise, download the installer. If your hub is on an older release, export `FLEETFROG_VERSION` with the version in the account menu before running `sh install.sh`. Leave out the pairing string to install without adding the computer to your fleet. On a Mac, this installs the FleetFrog app, which includes the command.

```sh
curl -fsSLO https://github.com/jameswyse/fleetfrog/releases/latest/download/install.sh
sh install.sh
fleetfrog login https://hub.example.com
```

Choose what to allow in the browser. Use HTTPS. For an HTTP hub away from this machine, add `--insecure` only if a service such as Tailscale encrypts the connection. On a machine without a browser, add `--no-browser`, open the link on another device and paste the one-use code back into the terminal where you started. Only do this for a sign-in you started yourself.

The CLI renews your access automatically. If you go 90 days without using it, run `fleetfrog logout` and sign in again. Update the CLI before starting a new sign-in.

When you sign in, the CLI sends this machine's hostname to the hub. The approval page and Settings > Clients show a name such as `FleetFrog CLI on mini`, even if you open the link on another device. If the machine is paired, the CLI sends a one-use value the hub can match to its machine ID at sign-in and each time it renews access. When the hub first identifies the machine, it fills in missing machine names on that client's saves, archives and problem reports since sign-in. You can still find those saves after you rename the machine.

When Codex or Claude Code runs the CLI, the CLI can recognise the app from `CODEX_THREAD_ID` or `CLAUDE_CODE_SESSION_ID`. It sends the app name to the hub and keeps the ID local. If it can't tell which app ran the command, it reports FleetFrog CLI.

`fleetfrog status` shows your client sign-in and the machine's pairing separately. Signing in lets you read the hub. Pairing lets the background agent report this machine. Each has its own private file. Run `fleetfrog logout` to revoke the saved sign-in on the hub. The agent keeps running.

## Find your work

Run `fleetfrog --help` for the groups. A group on its own lists what it holds, and a name after it opens that one, as in `fleetfrog projects Orchard`. Add `--help` to any group or command to see its arguments. Put `--` before a name that starts with a dash, as in `fleetfrog projects show -- --help`.

```sh
fleetfrog problems
fleetfrog machines show studio
fleetfrog repos local
fleetfrog repos pulls
fleetfrog projects find
fleetfrog sessions search 'calibration error'
fleetfrog library search 'bed drawing'
```

`fleetfrog problems` lists up to 20 open problems across projects. Name a project to include closed problems and see full descriptions and workarounds for open ones. Use `--limit` to see more.

Use `--status open`, `--status fixed` or `--status dismissed` (not worth fixing). Search project names, titles, descriptions and workarounds with `--search`. Sort by report count with `--sort most` or `--sort least`, or by the latest report with `--sort latest`.

The list includes the latest update on each problem. Use `--problem` to read every update on one problem. Post only information the next person or agent can act on. Skip progress logs. Use `problems report` if you hit the problem again.

```sh
fleetfrog problems update <problem-id> 'Try the fix in #41 on a fresh checkout.' --project <project>
fleetfrog problems <project> --problem <problem-id> --json
```

Use the `updateId` and `version` from that list to correct or delete your own update.

```sh
fleetfrog problems edit-update <update-id> 'Try #42 instead.' --project <project> --version 1
fleetfrog problems delete-update <update-id> --project <project> --version 2
```

To combine two open problems, run `fleetfrog problems merge <duplicate-id> <id-to-keep> --project <project>`. Use `fleetfrog problems <project> --json` to see the IDs.

`fleetfrog alerts` lists what [needs attention](alerts.md) across your fleet. Add `--past` for ended alerts. To see older ones, pass the returned `next` ID to `--before`. Use `--machines` or `--conditions` to filter both lists. It needs an admin's token that can change settings in all projects.

Use `fleetfrog settings tracing` to check [hub tracing](hosting.md#send-traces-to-an-opentelemetry-receiver). To start it, run `fleetfrog settings set tracing enabled=true`. Use `enabled=false` to stop. The token needs an administrator's **All projects** and **Allow changing settings** permissions.

Run `fleetfrog usage actions` for the last 30 days of [GitHub Actions runner costs](usage.md#github-actions). To choose the dates, add `--from 2026-12-01 --to 2026-12-07`. Both UTC days count. The client needs an admin's **All projects** and **Allow changing settings** permissions.

Run `fleetfrog machines` for total CPU cores, memory and disk space across the machines you can see. Use `fleetfrog machines list --machine studio --json` to see how much one machine contributes. To exclude a guest whose host already counts, run `fleetfrog settings set machines --target studio include-in-fleet-stats=false`. This changes the totals for everyone.

Use `fleetfrog machines show <name>` to find the computer's hostname and its configured SSH name.

Use a full name or an ID. Capitals don't matter. If a name matches several entries, choose an ID from the matches. From a checkout, try `fleetfrog repos show` or `fleetfrog projects show` without a name. A project lookup checks the current folder, then its Git remote. Run `fleetfrog repos local` before switching machines to see where unpushed branches and other unfinished work are still held. Use `fleetfrog repos local --repo orchard --machine studio` to check one machine and see where FleetFrog last saw unfinished work if it finds none there. When a machine name could be ambiguous, FleetFrog includes its ID.

Use `fleetfrog ssh <machine>` to connect by label, hostname, SSH name or ID. FleetFrog uses your OpenSSH config and falls back to the reported hostname when the machine has no SSH name.

## Sessions and Insights

`fleetfrog sessions list --order active --active-from 2026-06-01` finds sessions active since that day. Use `--from` to filter by start date instead. Pass comma-separated IDs to `--projects` or `--machines`, or agent names to `--agents`. Use `--projects null` for unassigned sessions and `--started-by null` for top-level sessions. Add `--counts` for totals before project, machine, agent, parent and speaker filters. Counts may be unavailable during a search or when a filtered search matches individual words. With `--project` and `--text`, add `--last-command` to preview the last successful shell command for a matching prompt. Leave out `--said-by` and `--started-by` for this lookup.

Run `fleetfrog sessions outline <session>` to find prompts, saves, copies and the source of a fork. Add `--view files` for edits or `--view totals` for time and cost by prompt and child session.

Use `fleetfrog insights --section overview` to compare the last 30 days with the previous 30. Choose `tools` or `turns` for more detail, or `skills` for skill loads and sizes.

`fleetfrog limits refresh` asks online machines for new readings. Check `fleetfrog limits` afterwards. Both need session access across all projects.

## Find Docker containers

After signing in, an admin can open **Settings > Clients**, edit the CLI's access and allow Docker with **All projects**. [Allow Docker on each machine](fleet.md#see-docker-containers) too.

```sh
fleetfrog containers list --compose-project photos
fleetfrog containers list --kind images --status unused
```

Run `fleetfrog containers list --status update` to see which containers have a newer image. To check again, run `fleetfrog containers check-updates <machine-id>` and list the containers once the check finishes. Requesting a check needs control on the machine and in the CLI's client access.

Run `fleetfrog containers update --machine <machine-id> --container <container-id>` to pull an image and request approval to replace one running Compose service. To request recovery after a failed update, add `--restore` and choose the previous container's ID. Both requests need container control and a new approval each time.

To read logs or start, stop or restart containers, allow control on the machine and in the CLI's client access. Use the full ID from `fleetfrog containers list --json` for one container. For a Compose project, use its name and the machine ID. Restart leaves stopped containers alone.

The CLI returns the last 100 log lines by default. Use `--lines` to request up to 500, or `--since` to read after an ISO 8601 timestamp.

```sh
fleetfrog containers logs --machine <machine-id> --container <container-id> --lines 200 --since 2026-01-02T03:04:05Z
fleetfrog containers control start --machine <machine-id> --container <container-id>
fleetfrog containers control restart --machine <machine-id> --compose-project photos
```

To request deletion, enable clean-up separately on the machine and for the client. Use full IDs from `fleetfrog containers list --json`. Share the approval link with the person who gave the client access. Each volume needs a separate request because deleting it permanently erases its data.

Check `fleetfrog actions list requests` for the result. If any deletions are unconfirmed, check Docker on the machine before trying again.

```sh
fleetfrog containers cleanup --machine <machine-id> --kind images --ids <image-id>,<image-id>
fleetfrog containers cleanup --machine <machine-id> --kind volumes --ids <volume-name>
```

## Send files

After you [set up file transfers](fleet.md#send-files-between-machines), send from this machine's first allowed folder to another machine's first receiving folder.

```sh
fleetfrog files send build.zip --to silk
```

Use Git for repo code and the Inbox for temporary files such as screenshots, test data and packaged builds. Keep lasting work in the repo or Library. Folder transfers include hidden and ignored files and skip `.git`, recognised build folders and links.

For more than about 1,000 files, send a `.tar.gz` from an allowed folder such as the Inbox. Leave `.git` and build folders such as `node_modules` out of the archive yourself and delete the temporary archive on the sender after delivery.

Paths are relative to the selected folder on the sending machine. Use `--machine` to send from another machine, `--folder` to choose its source folder and `--destination` to choose the receiving folder. Use `files list` to see the allowed paths.

```sh
fleetfrog files list dax
fleetfrog files list silk --receive
fleetfrog files review release notes.pdf --machine dax --to silk
fleetfrog files confirm <id>
fleetfrog files status <id>
fleetfrog files cancel <id>
```

Use the ID returned by the previous command. Check **Left out** for excluded paths and reasons. If files would be replaced, open the approval link in FleetFrog. A client can't approve replacements.

## Make changes

```sh
fleetfrog projects create Orchard
fleetfrog library save drawing.pdf --project Orchard --note 'Draw the north bed'
fleetfrog library download drawing.pdf ./drawings
fleetfrog settings list scanning
fleetfrog settings set scanning github-seconds=1800
fleetfrog settings list github
fleetfrog settings set github owner=orchard
fleetfrog settings list backups
fleetfrog settings set backups run-now=true
```

With **Allow changing settings**, use `fleetfrog settings account`, `fleetfrog settings clients` or `fleetfrog settings preferences` to see your own settings. For example, `fleetfrog settings set account change=true` asks you to change your password in the dashboard. Never type a password or token into a command.

`fleetfrog settings about` shows the hub's version and how many machines it has, as **Settings › About** does. For admins it adds when the hub was first installed, how many people use it, and the PostgreSQL version and size of its database. Admins can check for a new version with `fleetfrog settings updates`.

Admins can use `fleetfrog settings users`, `fleetfrog settings sign-in` and `fleetfrog settings pairing` with a client that has access to all projects. For example, run `fleetfrog settings set users display-name=Ivy email=ivy@example.com set-password=true`, then open the link to set Ivy's password. To pair a new machine, give both choices explicitly, such as `fleetfrog settings set pairing purpose=null 'features={"repositories":true,"sessions":false}'`. Use `machines` with the machine ID to reconnect it or change session collection.

Run `fleetfrog settings problem --target <problem-id>` to see how to edit a problem, separate a duplicate or request approval to dismiss or reopen it. Use `fleetfrog settings project-groups` for project groups and icons, and `fleetfrog settings move-session --target <session-id>` to see how to request a move.

Use `fleetfrog settings machine-groups` for Fleet groups. Find icons by name or category with `fleetfrog settings icons --target postgres`, `fleetfrog settings icons --target databases` or `fleetfrog settings icons --target storage`. For either kind of group or a project, set `icon` to a symbol such as `tree-pine`, a logo such as `logo:docker`, a device such as `device:mac-mini` or a 64×64 PNG data URL. Omit it to keep the current icon or use `null` to reset it. For a machine, use `SetMachineIcon` with a tagged choice such as `{"_tag":"Logo","name":"docker"}`.

Admins can use `settings list` and `settings set` with `github`, `tailscale`, `sandboxes` and `backups`. The client needs **All projects** and **Allow changing settings**. Connecting, replacing or disconnecting a provider and all backup actions return a [link for approval](mcp.md#approve-a-request), even with `--yes`. Open it to enter credentials or view a backup key. Keep keys out of commands and chat. Check the outcome with `fleetfrog actions list requests`.

Use `fleetfrog settings list backups --target folder` to check the [drive mounted at /backups](backups.md#mounted-folder). Use `fleetfrog settings set backups run-folder=true` for the folder or `run-now=true` for the bucket. Check each destination for a new successful backup.

Run `fleetfrog settings list sandboxes` to see [cloud sandboxes](fleet.md#see-cloud-sandboxes) without opening Fleet. Add `--json` for the full readings. The hub refreshes missing or old readings within each provider's polling limits. If a refresh fails, check when the hub last read the list before relying on it. Fly.io costs are estimates. A missing cost means the provider did not report one.

To [restore a backup](backups.md#restore), use the hub host. Run `fleetfrog settings list machines --target <machine-id> --json` to see an agent's permissions. On a machine that [allows dashboard management](fleet.md#choose-what-the-hub-can-do), admins can request a change with `ChangeAgent`. Turning a permission on or off needs a person's approval.

When you change settings, check the proposed values before confirming. Starting to empty the Trash automatically, or doing it sooner, returns a link where you [review and approve it](mcp.md#approve-a-request). In scripts, pass the revision you read with `--revision` or use `--yes` to apply the change to the current settings. For a project edit, pass the revision you read if you need to detect intervening changes.

To put services first on a project, run `fleetfrog projects order-services <project> <link-id>,<link-id>`. Use the service link IDs from `fleetfrog projects show <project> --json`. Other services keep their relative order.

If you lose a reply, check the hub before retrying. For a project change, reuse the command ID and revision it printed with the error. Scripts, pipes and `--json` print them on standard error before every change.

## Work with Library files

Use `fleetfrog library search --scope folders` to choose a folder. Pass its ID with `--in` or save to a project with `--project`. Use `--create` only when you want a new folder. Saving a directory skips hidden entries and symbolic links.

```sh
fleetfrog library search drawing
fleetfrog library show "$id" --only history
fleetfrog library save drawing.pdf --id "$id" --version 1 --note 'Move the gate'
fleetfrog library comment "$id" add --text 'Check the gate width'
fleetfrog library show "$id" --only comments
fleetfrog library save site/ --project Orchard --create 'Garden tour' --note 'Add the tour'
```

Use the version you read. If someone has saved a newer version, check their changes first. To update a website kept together, use `--in` with its folder ID and `--version` with the folder version. FleetFrog updates matching paths and keeps files you leave out. Pass the IDs of files to move to the Trash with `--remove`. If a save stops partway through, repeat it with the same files and options and the printed `--save` ID.

With `--in` and `--version`, give one local file or directory and its destination inside the saved folder. For a file, `--path` includes the filename. For a directory, `--path` says where its contents go. Use `.` for the root of the saved folder. The receipt lists the paths written.

These examples update one page, the pages directory and the whole website respectively. Use the current folder version for each save.

```sh
fleetfrog library save site/pages/index.html --in "$id" --version 1 --path pages/index.html --note 'Update the garden map'
fleetfrog library save site/pages/ --in "$id" --version 2 --path pages --note 'Add the rose beds'
fleetfrog library save site/ --in "$id" --version 3 --path . --note 'Update the whole tour'
```

Use `--opens-to pages/map.html` to choose a start page when saving a website. To change it later, use a `settings` step with the folder ID as `id` and the file ID as `opensTo`. Each version keeps its own start page.

Downloading leaves matching files in place and refuses to replace other files. To find which version a file came from, run `fleetfrog library search --file drawing.pdf`.

### Tidy a folder

Use IDs from search results. Preview the whole change, check the destinations, then repeat without `--preview`. For example, to move a file and pin it in its new folder, replace `FILE_ID` and `FOLDER_ID` below.

```sh
fleetfrog library organize --preview --steps '[{"action":"move","id":"FILE_ID","in":"FOLDER_ID"},{"action":"pin","id":"FILE_ID","pinned":true}]'
```

To create a folder in the same batch, start with a `create` step. Give it a new UUID as `id`, a `name` and its parent's ID as `in`. Use that new ID in later steps.

To undo a batch, pass the change ID to `fleetfrog library organize --undo`. If that would move anything into another project, the whole batch stays as it is. Check the suggested destinations and preview only the moves you want. Moving a folder includes its contents. For items in the Trash, replace `move` with `restore` in the suggested command. For archived items, use `unarchive`. Check who would gain access before applying the change.

Use `archive` for work that's out of date and `unarchive` to bring it back. Use `trash` to move a file, folder or version to the Trash for 30 days. Find it with `fleetfrog library search --scope trash` and use `restore` to bring it back. For a single version, include its `version` in the step. Use `restoreVersion` to make an earlier version current. After 30 days, FleetFrog automatically erases items in the Trash but keeps files that other folder versions still use.

For a file, a folder kept together or a version, you can request approval to skip the Trash or erase it early. To erase any other folder early, open the Library Trash in the dashboard and delete it there. Permanently deleting a file removes it from other saved versions too. Deleting a folder for good does the same for all its files.

You can delete comments written through this client directly. Deleting another client's comment or a person's comment needs approval.

`fleetfrog library storage --missing` shows your storage allowance and lists known missing files. Admins with settings access can add `--all` for hub totals. The file list still covers only your Library.

## Work with skills

```sh
fleetfrog skills
fleetfrog skills show prune
fleetfrog skills show prune --path scripts/cut.sh
fleetfrog skills write prune ./SKILL.md --checksum <checksum>
fleetfrog skills write prune ./cut.sh --path scripts/cut.sh --executable --checksum <checksum>
fleetfrog skills remove prune --path scripts/cut.sh --checksum <checksum>
fleetfrog skills discard prune --checksum <checksum>
fleetfrog skills publish
```

`fleetfrog skills` lists your [skills and instruction files](skills.md) with what the draft changes. `show` prints one file and the item's checksum. Pass that checksum to `write`, `remove` and `discard`, so a change made elsewhere since you read it isn't overwritten. Leave it out only to start a new skill.

These commands change the draft, and need [**Allow editing the skills draft**](mcp.md#choose-what-a-client-can-do). `publish` prints a link where you review and approve the draft. Add `--names prune,graft` to ask for only those changes.

## Review repo and machine actions

With **All projects** and **Allow repo and machine actions**, run `fleetfrog actions` to see the areas you can use. To fetch updates, list the repos and check which copies will change. The terminal asks before starting the fetch.

```sh
fleetfrog actions list fetch
fleetfrog actions list fetch --target "$key"
fleetfrog actions run fetch --target "$key"
fleetfrog actions list batch --target "$batch"
```

Use the batch ID from the fetch to check progress or run `fleetfrog actions run cancel --target "$batch"`. If the batch skipped a copy because it changed, list the targets again before retrying. For a new scan, run `fleetfrog actions run rescan --target studio`.

For `pull`, use a repo name or key, a machine name or ID, or `all`. It only fast-forwards and skips copies with changes to tracked files or commits to push.

For a [shared archive](repos.md#share-an-archive-across-machines), inspect the main copy first. Use its inspection ID to review the files and the destination machine's ID to list saved copies. You can add `path=/full/path/to/new-folder` when restoring.

```sh
fleetfrog actions list share-archive --target "$inspection"
fleetfrog actions run share-archive --target "$inspection"
fleetfrog actions list restore-archive --target "$machine"
fleetfrog actions run restore-archive --target "$machine" id="$archive"
```

To permanently delete saved copies, choose a machine with the share mounted. Give one saved copy ID or separate several with commas. Each request needs approval and skips the Trash.

```sh
fleetfrog actions list delete-archive --target "$machine"
fleetfrog actions run delete-archive --target "$machine" ids="$first,$second"
```

For `clone`, use a repo name, key or `all` to copy from an existing remote. For a GitHub repo you haven't cloned yet, run `fleetfrog actions list clone --target github:owner/repo`. Choose a new folder inside a listed repository folder on each machine. Use the same target when you run the action.

For `switch` and `stash`, give a repo name or key and choose one checkout. Switch only offers local branches. Add `stash-changes=true` to stash tracked changes before switching. Git also stashes and replaces the untracked files marked for replacement. Other untracked files stay in place. If switching fails after Git saves the stash, look under **Stashes** in the repo panel or run `git stash list` in that copy. Look for `Stashed from FleetFrog before switching`. The separate `stash` action includes untracked files. If the machine reports a different branch, commit or set of files to stash, review the checkout again.

Run `fleetfrog actions list activity` for the audit log. For example, add `--kinds Git,Machines --limit 20` for the latest 20 Git and machine entries. For older entries, pass the returned `next` value to `--before` with the same filters. You can also give an ISO timestamp to include entries up to that time. See [client permissions](mcp.md) for who can see the full log.

`actions run` changes nothing by itself for `discard`, `library-item`, `delete-copy`, `delete-archive`, `clear-build-files`, `empty-trash`, `remove-machine` and `sync-to-t3-code`. Each returns a link where you [review and approve the request](mcp.md#approve-a-request), and the `requests` area shows what you decided.

With permission to edit projects, you can also request permanent deletion of your own data. Use the ID of the project, problem, session or Library item. A session also needs permission to read sessions. Follow the link to review the request, even if you passed `--yes`.

```sh
fleetfrog actions run delete-project --target "$project"
fleetfrog actions run delete-record --target "$problem"
fleetfrog actions run delete-session --target "$session"
fleetfrog actions run library-version --target "$item" version=2
```

Admins can also look after machines:

```sh
fleetfrog actions run inspect --target orchard machine-id=studio path=/Users/sam/Projects/orchard
fleetfrog actions run disk-use --target studio change=Start
fleetfrog actions list clear-build-files --target studio
fleetfrog actions run clear-build-files --target studio 'paths=["/Users/sam/Projects/orchard"]'
fleetfrog actions run update-agent --target all
fleetfrog actions run folders --target studio change=Add 'path=~/Work'
fleetfrog actions run archive --target orchard
fleetfrog actions run trash --target "$inspection"
fleetfrog actions run delete-copy --target "$inspection"
fleetfrog actions run remove-worktree --target "$inspection"
fleetfrog actions list delete-branches --target orchard
fleetfrog actions list drop-stashes --target orchard
fleetfrog actions list restore --target studio
fleetfrog actions run empty-trash --target studio
fleetfrog actions run remove-machine --target studio
fleetfrog actions list sync-to-t3-code
fleetfrog actions run sync-to-t3-code
```

- `inspect` finds what only that copy holds, such as unpushed commits, stashes and ignored files. It waits for the machine and prints the counts with an `inspectionId`. For names and sizes, run `fleetfrog actions list inspection-files --target "$inspection"` within 30 minutes. The machine must allow cleanup.
- `disk-use` measures what fills a machine's main disk and lists other large files and folders. Use `change=Copies` to measure just the repo folders and read the result in `disk-use-copies`. Run `fleetfrog actions list disk-use --target studio` for the result.
- `disk-use-copies` lists working copies by size. **Private** estimates how much belongs to the copy alone, excluding shared files. Snapshots can keep that space in use after deletion.
- `clear-build-files` keeps the code. Measure the disk first, then list the build folders. Pass the paths of the copies or worktrees in `paths`. One approval covers the whole selection and permanently deletes everything in those build folders. You may need to reinstall dependencies or rebuild.
- `update-agent` takes a machine name or ID, or `all` for older agents. Name a machine to retry a failed update. Each agent restarts. Machines with repo actions queued or running are skipped, and the result says why.
- `folders` changes where FleetFrog looks for repos. Use `change=Create` with the path of a missing folder already on the list or the configured Archive folder. Removing a folder deletes no files. If a scan changes which copies only one folder covers, list the folders again before changing them. The result lists the copies FleetFrog stops tracking until you add the folder again.
- `archive` moves whole copies to the machine's Archive folder, and `unarchive` moves them back. The list shows unpushed branches and stashes. Run `inspect` first to see ignored files too. When one copy is ready, give its repo or machine as `--target`. To pick from several, pass the choices from the list, such as `'copies=[{"machineId":"…","path":"/Users/sam/Projects/orchard"}]'`. To set the folder, run `fleetfrog settings set machines --target studio 'archive-folder=~/Archive'`.
- `trash` moves the copy you inspected to the Trash with everything in it. To delete its caches for good at the same time, add `remove-caches=true`. Update the machine's agent first. The whole action waits for your approval. If the copy has changed since, nothing moves and you inspect it again. The Trash uses disk space until it's emptied. `restore` puts back copies, branches and stashes. When one item is ready, give its repo or machine as `--target`. To pick from several, pass `items` from the list.
- `delete-copy` asks to delete the copy you inspected for good, skipping the Trash. Remove its linked worktrees first.
- `empty-trash` asks to delete everything in the Trash for a repo, a machine or `all`. To choose items, pass them from the list, such as `'items=[{"machineId":"…","item":{"_tag":"Checkout","id":"…"}}]'`.
- `remove-worktree` deletes the folder of the linked worktree you inspected, caches included. Its branch stays in the repo. The machine's agent must be at least as new as the hub. If it has changes, ignored files other than caches, or a lock, you approve it first. Its changes go to a new stash, or to the Trash with `changes=Discard`. It refuses while a rebase, merge or other Git operation is in progress.
- `delete-branches` and `drop-stashes` move local branches and stashes to the Trash. The list shows which branches hold commits that are only on that machine. Pass the ones you want from the list, such as `'branches=[{"machineId":"…","path":"/Users/sam/Projects/orchard","name":"old-gate","sha":"…"}]'`. A stash takes only `machineId`, `path` and `sha`.
- `forget` takes an unavailable copy off the list. No files are deleted, and it comes back if a scan finds it again.
- `remove-machine` asks to remove a machine from FleetFrog. Its files and sessions stay.
- `sync-to-t3-code` asks to [sync your projects to T3 Code](projects.md#sync-your-projects-to-t3-code). List it first to see each change. A line marked `not included` stays as it is.

If Git has lost track of a linked worktree, run `git worktree repair <path-to-worktree>` from the checkout that owns it, then retry the action.

Use `fleetfrog actions run pull --target orchard machine-id=studio` to pull the clean working trees for one repo on one machine. Review the same selection with `fleetfrog actions list pull --target orchard machine-id=studio`. If you save its revision for a script, pass it to the run command with `--revision` and use the same repo and machine.

Use `fleetfrog actions list fast-forward --target orchard` to find parked branches that are behind their recorded upstream. Pass the machine, path and branch to `fleetfrog actions run fast-forward --target orchard machine-id=studio path=/Users/sam/Projects/orchard branch=orchard-fix`. The same action is available through `actions-list` and `actions-run`.

## Scripts

The terminal shows text and tables that fit its width. Set `NO_COLOR` to leave out colour. Redirect or pipe a command result to get JSON, or request it with `--json`. Help and version output stay in plain text. Errors go to standard error. Exit code 2 means the arguments were invalid. Other failures return 1. Check the exit code before using a result. Keep retry IDs from standard error and reuse them with the same input if you lose a receipt.

```sh
fleetfrog projects list | jq '.projects[] | .name'
fleetfrog sessions show "$session" --limit 1 >event.json
```

For a script or a client limited to selected projects, [create a token](mcp.md#use-a-token-instead). Supply `FLEETFROG_HUB_URL` and `FLEETFROG_TOKEN` together through the script's environment. They take precedence over your saved sign-in. Keep tokens out of commands and shell history. Scripts send the token to the supplied address. Use HTTPS or an encrypted network to prevent others from reading it.

## Local MCP clients

For a client that needs a local process, use the full path to `fleetfrog` as the executable and `["mcp"]` as its arguments. Run `command -v fleetfrog` to find the path. The process uses your client sign-in or the two environment variables above. Clients that support HTTP can [connect to the hub directly](mcp.md).
