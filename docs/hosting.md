# Install and recover FleetFrog v1 on one private host

Use a fresh, dedicated Linux machine and a private, single-node Docker Swarm. Leave the [0.x installation](../compose.yaml), its SQLite files and the released agent alone. To try the stack without using real data, run the [disposable recovery drill](design/projects-cluster.md).

## Prepare the manager

Start from a clean checkout of the version you plan to run. Use Docker 29 with Buildx, Bash, GNU coreutils, OpenSSL, `flock` and the pinned pnpm. The manager must already exist, use a dedicated Unix socket and have no workloads, secrets or volumes. Never initialise Swarm on a shared host.

Use an administrator-only machine. Local processes can see Docker command arguments during deployment. Anyone with Docker access can read service credentials. Alchemy 2.0.0-beta.88 can include them in errors too. The [host script](../tools/hosting/host.sh) disables telemetry before launching Alchemy, discards console output and redirects both log directories to `/dev/null`. Keep tracing off, use the script for all deployments and protect the installation directory and backups on encrypted storage.

Set `SOURCE` to the manager's `unix://` endpoint and `PRIVATE` to a private absolute directory outside Git. Put the owner's email, display name and a unique password in a mode 600 JSON file at `$PRIVATE/owner.json`, using the keys `email`, `displayName` and `password`. Use 1 to 80 characters for the name and 8 to 256 for the password. Keep the password in your password manager.

```sh
set -eu
umask 077
unset DOCKER_CONTEXT BUILDX_BUILDER
export ALCHEMY_TELEMETRY_DISABLED=1
export DOCKER_HOST="${SOURCE:?Select the dedicated manager}"
export FLEETFROG_STATE="${PRIVATE:?Choose private storage}/source"
pnpm install --frozen-lockfile
pnpm exec docker pull postgres:17
pnpm exec docker pull node:26.13.1-trixie-slim
pnpm exec docker build -f apps/hub/Dockerfile \
  --load -t fleetfrog-hub:v1 .
pnpm exec bash tools/hosting/host.sh install < "$PRIVATE/owner.json"
pnpm exec bash tools/hosting/host.sh check
```

For a manager without internet access, build the images on a trusted machine of the same architecture. Transfer the Postgres, Node and hub images with `docker save` and `docker load` in place of the pull and build commands. Keep the same tags and use the same checkout and lockfile.

Setup uses the memory store while the owner enables sign-in. The private and published installations use the cluster store by default. Expect three services at `1/1` with no published ports. The hub and runner have separate roles and schemas on the internal overlay. The runner cannot read hub tables. Repeat `install` without the input file to check an existing installation. It skips owner setup and preserves credentials.

Keep `owner.json` out of backups. Confirm you can sign in with the saved password before deleting the temporary file. On a disposable manager you can [verify a synthetic installation without publishing](design/projects-cluster.md#check-a-disposable-manager-without-publishing).

If the installer rejects the owner file or a missing hub image before creating the installation directory, correct the input and retry. If setup fails after creating the directory, keep the manager private and use a fresh manager and directory for the next attempt.

## Publish only on the private network

Reserve TCP ports 17420 and 17421 on the node. Swarm host publishing binds all interfaces. Restrict access at the network boundary before publishing.

- Serve the dashboard through a trusted HTTPS reverse proxy. Allow only the proxy to reach HTTP port 17420. Preserve the browser's `Host` header including any nonstandard port, set `X-Forwarded-Proto: https` for secure cookies and forward WebSocket upgrades. A rewritten host can cause HTTP 403 when signing in.
- Route TCP 17421 on the same dashboard hostname directly to the hub. The pairing command uses that hostname. If the proxy runs elsewhere, forward this port without terminating TLS. Agents pin the hub certificate at pairing. Keep the hostname and port stable across recovery.

```sh
pnpm exec bash tools/hosting/host.sh publish
pnpm exec bash tools/hosting/host.sh check
```

Only the hub should list ports. It joins a second overlay to reach the host. Postgres and the runner stay on the internal network. Use `stop` to stop both applications, leaving Postgres running. Use `start` to run them privately. Check service names, replica counts and ports with `check`. Never post raw Docker inspection output, Alchemy state or application logs.

Alchemy has a ten-minute limit per deployment including the runner build. Swarm has two minutes to scale the applications. If either times out, check service counts and ports before retrying. Use `stop` even if Postgres is down. Confirm both applications show `0/0` with `pnpm exec docker service ls` before starting another copy.

## Pair a trial agent alongside 0.x

Leave the installed agent and its service alone. Use the pairing code with the agent you built. Running `fleetfrog pair` without a named instance can replace the default pairing. A [named agent instance](../apps/agent-rs/README.md) separates credentials and policy but still shares checkouts, archive records and trash within the account.

Use a disposable account with a fresh home, a separate checkout of the same v1 revision and only disposable repository folders. Build the [Rust agent](../apps/agent-rs/README.md#build-and-install) there. In the v1 dashboard, open **Settings › Fleet › Pair a machine**. At the Bash prompt below paste only the string beginning with `ffp1_`.

```bash
(
  set -eu
  umask 077
  export FLEETFROG_INSTANCE=dev
  export FLEETFROG_CONFIG_DIR="$HOME/fleetfrog-v1-trial"
  mkdir "$FLEETFROG_CONFIG_DIR"
  read -rs -p "Pairing string: " invite
  printf '\n'
  apps/agent-rs/dist/fleetfrog pair "$invite"
  unset invite
  apps/agent-rs/dist/fleetfrog run
)
```

Check that the machine reports to v1. Stop the foreground agent with Ctrl+C. To reconnect, set the same two environment variables in that account and run `apps/agent-rs/dist/fleetfrog run` again. Reuse the pairing. If the directory already exists during setup, stop and check which instance owns it.

## Back up both applications

If the backup must exclude a project's Domain log, have the owner confirm erasure before stopping the hub. The project can disappear from the dashboard while erasure is still running.

1. Before deleting the project, open the dashboard in Firefox and open the [Network Monitor](https://source.firefox.dev/docs/devtools-user/network_monitor/request_list/index.html). Keep it open.
2. Delete the project in the dashboard. Select the `POST /rpc/projects` request whose JSON body has `"_tag": "Delete"`. Check the project ID.
3. Check the response for `"status": "Saved"`. If it says `CatchingUp` or the reply was lost, right-click that request and choose **Resend**. Check the new response. Resending preserves the project ID, command ID and revision.

If the owner no longer has the request or cannot confirm `Saved`, treat the backup as potentially containing the project. Older backups and separately retained session history can still contain project details.

Stop client writes first. Use the same checkout and lockfile as the installation and a fresh backup directory. The command stops both applications, keeps Postgres running for the dump and leaves the applications offline.

```sh
pnpm exec bash tools/hosting/host.sh backup "$PRIVATE/backup"
```

Wait for the application backup to finish. Keep the directory together. It contains the database dump, agent TLS identity, passwords, Alchemy state, images, backup time, versions and checksums. The dump includes Projects and private Codex and Claude Code history. Older backups can still contain conversations you purge later.

Keep a trusted record of account, access and pairing changes outside the backup. Save the owner and FleetFrog session IDs from each [purge receipt](design/codex-history.md#restore-a-backup-without-reopening-deleted-sessions). For each session move, record the same IDs and both project IDs in move order, including any moves back. Keep these records private.

If resuming the source, run `start`, verify it and then `publish`.

## Upgrade within v1

Take a stopped backup with the installed checkout. Keep that checkout for recovery. Leave the services stopped and use a clean checkout of the new version on the same machine, with the same manager and installation directory. Check the release notes for migration requirements.

```sh
pnpm install --frozen-lockfile
pnpm exec docker build -f apps/hub/Dockerfile \
  --load -t fleetfrog-hub:v1 .
pnpm exec bash tools/hosting/host.sh upgrade
pnpm exec bash tools/hosting/host.sh check
```

### Reset a v1 trial's old Projects log

The upgrade stops if it finds the old snapshot log. This version cannot migrate that log. A memory trial resets its projects when the hub restarts. For a cluster trial, keep the stopped backup and confirm that the hub and runner are both stopped. Run the following only on the dedicated trial manager after the old log warning. It **erases all projects and runner state**. The hub keeps its users, grants, machines and imported history.

```sh
pnpm exec docker service ls
pnpm exec docker exec "$(pnpm exec docker ps -q --filter label=com.docker.swarm.service.name=postgres)" \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d fleetfrog -1 \
  -c 'DROP SCHEMA runner CASCADE; CREATE SCHEMA runner AUTHORIZATION fleetfrog_runner;'
pnpm exec bash tools/hosting/host.sh upgrade
pnpm exec bash tools/hosting/host.sh check
```

Recreate projects and links with fresh IDs. Review grant selections and history approvals before publishing. Reusing a name does not reconnect earlier history or permissions. Older backups still contain the original project names, paths and account IDs.

### Check the upgrade

If the command reports pending project updates, it stopped before changing the installation. Run `start` from the installed checkout and keep the manager private. Wait for the last saved projects and edits to appear. Take another stopped backup in a new directory, then retry the upgrade from the new checkout.

Expect three services at `1/1` with no published ports. Verify the project and agent identity before publishing. If the upgrade fails after it starts, keep the manager private, stop the applications and restore the backup elsewhere. Never start older code against a database that may have migrated.

Reload open dashboard tabs after the upgrade. Before enabling history for a limited reader, check any sessions moved more than once before migration 0007. Earlier hubs kept only the original and current projects. A reader with both can see the session even if it lacks an intermediate project.

Existing clients keep their project and history permissions. Review them under **History**, **Sources and access**. Once you name a client, the hub refuses the old client list request because it omits project selections. Use `{"_tag":"List"}` at `POST /rpc/projects/grants` for scripts. The hub refuses history requests from older dashboards because they show Claude Code sessions as Codex. If you see "The hub refused this request" in an old tab, reload it before checking account permissions.

After the upgrade, Projects rebuilds the owner list from stored events. If a request returns `Unavailable`, wait for the list to catch up before retrying with the original IDs.

Check each existing Codex approval in History under Sources and access. Older hubs recorded the folder without a repository key. The upgrade uses the last scan of that folder on the paired machine and stops approvals it cannot match. If the folder changed hands before the upgrade, the saved repository may differ from the one you approved, even if it is currently unlinked. Stop any incorrect source before linking a repository or importing again. Owner scripts must now [include the repository key](design/codex-history.md#approve-a-folder) when approving a source.

Before importing history, rebuild the [trial agent](#pair-a-trial-agent-alongside-0x) from the same v1 revision as the hub. Keep the same instance and config directory to reuse the pairing. Existing source approvals still cover Codex only. Some older trial agents can preview Codex history but cannot upload because they skip the final folder check. The new hub requires a matching tool for each import. Approve Claude Code separately and check which clients can read all your history before importing. If an old agent reports "Codex import paused", run the import again with the rebuilt agent. Review the new preview before confirming.

## Restore offline and review access

Keep the original installation intact and offline. Use a fresh manager on the same architecture, the original commit from `storage/versions` and matching dependencies. Keep that checkout clean through approval and startup. If the original commit predates migration 0003, follow [Recover a Projects backup from before history](#recover-a-projects-backup-from-before-history). Set `TARGET` to the dedicated socket. Use a trusted backup. Checksums detect damage but cannot authenticate the sender.

```sh
export DOCKER_HOST="${TARGET:?Select the recovery manager}"
export FLEETFROG_STATE="$PRIVATE/recovered"
pnpm exec bash tools/hosting/host.sh restore "$PRIVATE/backup"
pnpm exec bash tools/hosting/host.sh check
```

Only Postgres should be running. Restore clears dashboard sessions and client grants, stops all history sources and blocks history reads and imports. Review `$FLEETFROG_STATE/access` privately. Compare users, roles, password and provider settings, trusted groups and machine IDs with newer records. The backup restores old passwords. The report shows who has a password but cannot show who changed one later. If records are missing, note the unverified period and leave recovery paused. On a failed restore, retry on another fresh manager.

Prepare two private files from the trusted records.

- In `$PRIVATE/retained.json`, list only the machines that should reconnect. Use a JSON array of distinct lowercase UUID strings from the snapshot. Approval removes every other pairing from the recovery copy. Use `[]` only when no pairing should survive, including a backup taken before the first pairing.
- In `$PRIVATE/purges.json`, list all purges since the snapshot, including sessions first imported after it. Use a JSON array of receipts in the form `{"owner":"<user ID>","session":"<session UUID>"}`. Use the FleetFrog session ID from each receipt. Substituting a Claude Code ID can erase a different session and leave the intended one readable. An unknown owner stops approval. Exclude that owner's receipts only after confirming the account was created after the snapshot or has already been removed from the recovery copy. Use `[]` only after confirming there are no outstanding purges.

Approve only after completing the review. Both files must be present. The database applies pairing removals and purges in one transaction. If either list fails validation, correct it and repeat the command. Check `$FLEETFROG_STATE/removals` privately against the records before starting the applications. A false `found_in_backup` means the session was absent. Its marker still prevents reimport. If the records disagree, keep the manager offline and restore again on a fresh manager.

```sh
pnpm exec bash tools/hosting/host.sh approve "$PRIVATE/retained.json" "$PRIVATE/purges.json"
```

After checking the report, start the applications privately.

```sh
pnpm exec bash tools/hosting/host.sh start
pnpm exec bash tools/hosting/host.sh check
```

If the backup predates migration 0007, keep both ports blocked. Take a new stopped backup of this private copy with the original checkout in a separate directory. [Upgrade within v1](#upgrade-within-v1) through migration 0007 and run `check` with the new checkout. Earlier hubs cannot retain intermediate projects when you replay moves. Use the upgraded checkout for the remaining steps.

With the previous host offline, restrict the proxy to the owner and block the agent port before running `publish`. Sign in privately. Under Users, reset passwords changed since the backup, remove obsolete accounts and correct roles. Check provider settings and group membership before allowing anyone else in. If you cannot establish owner access safely, keep both ports blocked.

Verify the agent TLS certificate and trusted inventory. If only the IP address changed, point the existing dashboard hostname at the recovery host. Agents always use TCP 17421 on the dashboard hostname. Forward that port to the restored TLS listener and allow connections from the reviewed machines. Confirm they can reach the listener before replacing any pairing.

If the hostname changed, keep the old endpoint offline. Verify the new dashboard address and certificate before removing obsolete pairings. Stop each affected v1 agent. In its original account, restore the same `FLEETFROG_INSTANCE` and `FLEETFROG_CONFIG_DIR` settings it ran with. Check that they select the intended v1 pairing. Leave the default 0.x instance alone.

Create a new pairing code in **Settings › Fleet › Pair a machine**. In the [trial pairing commands](#pair-a-trial-agent-alongside-0x), skip **both** `export` lines and `mkdir`. Run the rest of the block with the existing settings. This replaces that instance's pairing and assigns it a new machine ID.

Confirm a retained machine reports and a removed machine stays blocked. With a fresh owner sign-in, read Projects, search for a retained session and confirm purged sessions stay absent.

### Check session moves before sharing history

The restore reapplies deletions but loses moves made after the backup. A resumed import can add events to a session under its earlier project. Keep client history off throughout recovery.

1. Compare each owner's retained sessions with the trusted move records. If a project or account is missing, verify it before proceeding. Names alone cannot identify the original account or project.
2. For a retained session, [repeat the missing moves](design/codex-history.md#correct-a-sessions-project) in order before resuming imports. Include moves back to an earlier project.
3. If you first imported a session after the backup, it may be absent. Check the purge receipts first. For a session you still want to keep, privately approve its original source, preview the import and confirm it on the reviewed machine. Match the owner and FleetFrog session ID before repeating its moves.
4. Check the current project and every required project against the records before enabling history for any client. If you cannot account for a session, its projects or its moves, stop the affected source and leave client history off.

## Recover a Projects backup from before history

Use this procedure only for a single-host v1 backup made with migration 0002 and a matching installer, such as `fcfbc937`. Keep the old and new checkouts. Use two fresh managers and the trusted records described above. Block clients and agents throughout the upgrade. Never run `publish` on the first manager.

1. On the first manager, use the original checkout to restore the backup. Review the access report and the retained machines. That version has no history tables and takes only the machine list. Its shell can drop NUL bytes, so validate the original JSON before approval. Run both lines together. If approval fails, stop and check the file.

   ```sh
   pnpm exec node -e 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))' < "$PRIVATE/retained.json" 2>/dev/null &&
     pnpm exec bash tools/hosting/host.sh approve "$PRIVATE/retained.json"
   ```

2. Run `pnpm exec bash tools/hosting/host.sh start` privately. Confirm that no ports are published. Take a stopped backup with that checkout in a new directory.
3. [Upgrade within v1](#upgrade-within-v1) on this isolated copy. The new hub applies migrations 0003 to 0007. No sources are approved. Keep clients disconnected. Take another stopped backup in a separate directory using the new checkout.
4. On the second manager, [restore the upgraded backup](#restore-offline-and-review-access) with the new checkout. Use all purge receipts since the **original** snapshot, including sessions imported and deleted after it. Review the results before allowing access.

If the matching installer or the records are missing, leave the copy offline.

## Run the storage drill

On Linux, use Bash, GNU coreutils, OpenSSL, Docker 29 and the repository's pnpm. Run from the checkout root. Use a disposable test machine where you can run privileged Docker containers. Do not set `DOCKER_HOST` or `DOCKER_CONTEXT` for the drill.

```sh
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
pnpm install --frozen-lockfile
pnpm exec docker pull postgres:17
work=$(mktemp -d)
pnpm exec bash tools/hosting/verify-storage.sh "$work/drill"
```

The drill initialises Swarm inside two network-disabled Docker containers and stops them on exit. It backs up from Docker's classic image store and restores to an empty containerd store. It uses real Postgres databases with synthetic rows, TLS files and Alchemy state. It tests repeated setup, wrong-manager rejection, both directions of schema isolation, incomplete backups, missing credentials and an offline restore. Expect `The restore preserved data, role isolation and credentials.` Discard the private test directory afterwards.
