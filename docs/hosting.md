# Install and recover FleetFrog v1 on one private host

Use a fresh, dedicated Linux machine and a private, single-node Docker Swarm. Start with an empty database and new pairings. The hub, dashboard and agents must come from the same release. To try the stack without using real data, run the [disposable recovery drill](design/projects-cluster.md).

## Prepare the manager

Use Git, Docker 29 with Buildx, Bash, GNU coreutils, OpenSSL, `flock`, Rustup and pnpm 12.30.1. The manager must already exist, use a dedicated Unix socket other than `/run/docker.sock` and have no workloads, secrets or volumes. Never initialise Swarm on a shared host.

Choose a [v1 release](https://github.com/jameswyse/fleetfrog/releases) and clone its tag. Replace `1.0.0` with the full release number. Keep the checkout for backups and recovery. For an unreleased revision, start from a clean checkout and use the source build below.

```sh
git clone --branch v1.0.0 https://github.com/jameswyse/fleetfrog.git
cd fleetfrog
```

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
pnpm exec docker pull node:26.15.1-trixie-slim
```

For a release, pull the image for the checked-out tag. The installer reads the local `fleetfrog-hub:v1` tag and records the image ID.

```sh
tag=$(git describe --tags --exact-match --match 'v[1-9]*')
image="ghcr.io/jameswyse/fleetfrog-hub:${tag#v}"
pnpm exec docker pull "$image"
pnpm exec docker tag "$image" fleetfrog-hub:v1
```

For a source build, replace the pull and tag step with this command.

```sh
pnpm exec docker build -f apps/hub/Dockerfile --load -t fleetfrog-hub:v1 .
```

Install the stack and check the services.

```sh
pnpm exec bash tools/hosting/host.sh install < "$PRIVATE/owner.json"
pnpm exec bash tools/hosting/host.sh check
```

For a manager without internet access, build the images on a trusted machine of the same architecture. Transfer the Postgres, Node and hub images with `docker save` and `docker load` in place of the pull and build commands. Keep the same tags and use the same checkout and lockfile.

Setup uses the memory store while the owner enables sign-in. The private and published installations use the cluster store by default. Expect three services at `1/1` with no published ports. The hub and runner have separate roles and schemas on the internal overlay. Only the hub writes `hub.projects`. The runner has no access to the hub schema, including history. Keep those roles separate when restoring a backup. Repeat `install` without the input file to check an existing installation. It skips owner setup and preserves credentials.

Keep `owner.json` out of backups. Confirm you can sign in with the saved password before deleting the temporary file. On a disposable manager you can [verify a synthetic installation without publishing](design/projects-cluster.md#check-a-disposable-manager-without-publishing).

If the installer rejects the owner file or a missing hub image before creating the installation directory, correct the input and retry. If setup fails after creating the directory, keep the manager private and use a fresh manager and directory for the next attempt.

## Publish only on the private network

Reserve TCP ports 17420 and 17421 on the node. Swarm host publishing binds all interfaces. Restrict access at the network boundary before publishing.

- Serve the dashboard through a trusted HTTPS reverse proxy. Allow only the proxy to reach HTTP port 17420. Preserve the browser's `Host` header including any nonstandard port, set `X-Forwarded-Proto: https` for secure cookies and forward WebSocket upgrades. A rewritten host can cause HTTP 403 when signing in.
- Forward streaming responses on `/client` immediately. Disable response buffering and allow idle connections to stay open between project changes. A timeout forces the dashboard to reconnect.
- Allow large request bodies on `/library-uploads` and don't buffer them. The maximum upload size is 2 GB unless an admin changes it in **Settings › Library**, and many proxies refuse anything over a few megabytes.
- To let agents [connect over MCP](mcp.md), forward `/mcp`, `/oauth/` and `/.well-known/oauth-` paths to the same port, and keep the `Authorization` header. If the proxy signs people in, exempt `/mcp`, `/oauth/register`, `/oauth/token`, `/oauth/revoke` and `/.well-known/oauth-` paths, because MCP clients call them without a browser session. Keep `/oauth/authorize` behind the proxy's sign-in, because people open that page.
- Clients sign in only if the hub knows its own HTTPS address, which it works out from `Host` and `X-Forwarded-Proto`.
- Route TCP 17421 on the same dashboard hostname directly to the hub. The pairing command uses that hostname. If the proxy runs elsewhere, forward this port without terminating TLS. Agents pin the hub certificate at pairing. Keep the hostname and port stable across recovery.

```sh
pnpm exec bash tools/hosting/host.sh publish
pnpm exec bash tools/hosting/host.sh check
```

Only the hub should list ports. It joins a second overlay to reach the host. Postgres and the runner stay on the internal network. Use `stop` to stop both applications, leaving Postgres running. Use `start` to run them privately. Check service names, replica counts and ports with `check`. Never post raw Docker inspection output, Alchemy state or application logs.

Alchemy has a ten-minute limit per deployment including the runner build. Swarm has two minutes to scale the applications. If either times out, check service counts and ports before retrying. Use `stop` even if Postgres is down. Confirm both applications show `0/0` with `pnpm exec docker service ls` before starting another copy.

## Choose where Library files go

The [Library](design/library.md) keeps its details in Postgres and its files in a separate Docker volume called `fleetfrog-library`. Installing or upgrading creates the volume if it doesn't exist and never replaces or removes it. You can use a folder on the host instead, such as a mounted NAS.

Mount a NAS on the host, not through Docker. Docker refuses to start the hub if it can't reach a share it mounts itself, but with a host mount only the Library's files become unavailable. In `/etc/fstab`, use `soft` so a lost NAS returns an error instead of hanging, and `nofail` so the machine still starts without it. Choose the folder where the share is mounted, not one inside it, because a folder inside disappears with the share and the hub can't start without it.

To move the Library to a folder, stop the applications and copy everything, including the hidden files at the top. The hub runs as user 1000, which must be able to write there.

```sh
pnpm exec bash tools/hosting/host.sh stop
folder=/mnt/fleetfrog-library
pnpm exec docker run --rm --network none --user 1000:1000 --entrypoint cp \
  --mount type=volume,source=fleetfrog-library,target=/library,readonly \
  --mount "type=bind,source=$folder,target=/to" \
  "$(cat "$FLEETFROG_STATE/image")" -R /library/. /to
pnpm exec bash tools/hosting/host.sh library "$folder"
pnpm exec bash tools/hosting/host.sh start
```

The `library` command changes nothing unless user 1000 can write to the folder and it holds every file at its full size, along with the hidden file that identifies this Library. If the current storage is offline, the command can only check that hidden file, so the hub looks for missing files after it starts. Keep the original files until you have opened a few items from the new folder.

If the NAS is mounted after the hub starts, restart the hub with `stop` and `start`. Until then the container sees the empty folder underneath, and the Library says its files are unavailable.

## Add a machine

Sign in as the owner and open **Fleet › Add machine**. On the machine you want to add, use the account that owns the checkouts. Install Git, curl and OpenSSH, then run the install command from the dashboard. It pins the installer and binary to the hub release. Add `~/.local/bin` to your `PATH` if needed.

For a source build, skip the download. [Build the agent](../apps/agent/README.md#build-and-install) from the hub's revision and use `apps/agent/dist/fleetfrog` in place of `fleetfrog`.

Choose **Create pairing code**. Run the displayed `fleetfrog pair` command on that machine within ten minutes. It checks the hub's certificate against the fingerprint in the code. Check the hub address and machine ID, then start the service.

```sh
fleetfrog status
fleetfrog service install
```

Confirm the machine appears online in Fleet. The service uses systemd on Linux and launchd on macOS. On Linux, use `loginctl enable-linger` if it should keep running after logout. To run in the foreground instead, use `fleetfrog run`.

## Back up both applications

If the backup must exclude a project's Domain log, have the owner confirm erasure before stopping the hub. The project can disappear from the dashboard while erasure is still running.

1. Before deleting the project, open the dashboard in Firefox and open the [Network Monitor](https://source.firefox.dev/docs/devtools-user/network_monitor/request_list/index.html). Keep it open.
2. Delete the project in the dashboard. Select the `POST /client/` request with `"tag":"Delete"`. Check `payload.projectId`.
3. Check `exit.value.status` in the response for `Saved`. If it says `CatchingUp` or the reply was lost, right-click that request and choose **Resend**. Check the new response. Resending preserves the project ID, command ID and revision.

If the owner no longer has the request or cannot confirm `Saved`, treat the backup as potentially containing the project. Older backups and separately retained session history can still contain project details.

Stop client writes first. Use the same checkout and lockfile as the installation and a fresh backup directory. The command checks for free space before it touches anything. It saves the hub and runner images first, then stops both applications, keeps Postgres running for the dump and leaves the applications offline. If any step fails, it removes the incomplete backup and starts the applications again if they were running.

```sh
pnpm exec bash tools/hosting/host.sh backup "$PRIVATE/backup"
```

Wait for the application backup to finish. Keep the directory together. It contains the database dump, agent TLS identity, passwords, Alchemy state, images, backup time, versions and checksums. The dump includes Projects and private Codex, Claude Code, DeepSeek Harness and Grok Build history. Older backups can still contain conversations you purge later.

The backup leaves out the Library's files. Back up `fleetfrog-library`, or the folder you chose, while the applications are stopped. Copy the whole folder, including the hidden files at the top. Take both backups together, so the files match the database.

Keep a trusted record of account, access and pairing changes outside the backup. Save the owner and FleetFrog session IDs from each [purge receipt](design/codex-history.md#restore-a-backup-without-reopening-deleted-sessions). For each session move, record the same IDs and both project IDs in move order, including any moves back. Keep these records private.

If resuming the source, run `start`, verify it and then `publish`.

## Upgrade within v1

Prepare the new version while the installed one keeps running. Use a clean checkout of the new version on the same machine, with the same manager and installation directory. Keep the installed checkout for recovery. Check the release notes for migration requirements, and pull the runner's base image, which the upgrade and later backups need. For a manager without internet access, [transfer it](#prepare-the-manager) instead.

```sh
pnpm install --frozen-lockfile
pnpm exec docker pull node:26.15.1-trixie-slim
```

Repeat the [hub image step](#prepare-the-manager) from the new checkout to replace the local `fleetfrog-hub:v1` tag. Keep the same `DOCKER_HOST` and `FLEETFROG_STATE` settings. The running services keep the image they started with.

Then take a [stopped backup](#back-up-both-applications) with the installed checkout. Leave the services stopped and upgrade from the new checkout.

```sh
pnpm exec bash tools/hosting/host.sh upgrade
pnpm exec bash tools/hosting/host.sh check
```

### Check the upgrade

On the first start after migration 0014, the hub uses the runner's list for each owner and checks every listed project against its current state. It saves the projects and marks the import complete in one transaction. Projects stays unavailable until that succeeds. If it remains unavailable, check the runner and database before publishing. An interrupted import retries automatically. A pending edit can also block access to a project and source approval for that owner. Check the hub log for the project ID and let the hub retry. Never clear a pending command by hand.

Expect three services at `1/1` with no published ports. Verify the project and agent identity before publishing. If the upgrade fails after it starts, keep the manager private, stop the applications and restore the backup elsewhere. Never start older code against a database that may have migrated.

If you are recovering a backup, leave both ports blocked and return to the recovery procedure after the private checks. For a normal upgrade, [publish on the private network](#publish-only-on-the-private-network), reload the dashboard and update clients.

An updated agent collects every Codex, Claude Code and DeepSeek Harness session on its machine, and the Grok Build sessions saved under `~/.cursor/projects`, including through T3 Code, as soon as it connects, without an approval for each repository. It doesn't collect standalone terminal Grok Build sessions under `~/.grok/sessions`. The upgrade gives existing machines to the first admin, who owns the sessions they collect. It also asks the `claude`, `codex` and `grok` programs on the machine how much of their plan limits are used. Before you update any agent:

- Check who can read your history. Existing clients keep their project and history permissions. Review them in **Settings › Clients**. Scripts can call [ListGrants](design/projects-prototype.md#try-a-reader-and-an-editor-across-all-projects) with the owner's session.
- Choose the machines whose sessions should stay off the hub. The next section explains how to turn collection off before their agents connect.

Then [update the agents](#update-the-agents) and confirm each machine comes online.

Before enabling history for a limited reader, check any sessions moved more than once before migration 0007. Earlier hubs kept only the original and current projects. A reader with both can see the session even if it lacks an intermediate project.

After the upgrade, Projects rebuilds the owner list from stored events. If a request returns `Unavailable`, wait for the list to catch up before retrying with the original IDs.

### Update the agents

Keep the existing pairing. In the original account, check `fleetfrog status` with the instance's usual `FLEETFROG_INSTANCE` and `FLEETFROG_CONFIG_DIR` settings. Update only instances paired to this hub.

For a release, use the install command from **Fleet › Add machine**. The installer replaces the binary without restarting services. If another hub uses the same binary, set a separate destination first, such as `export FLEETFROG_INSTALL_DIR="$HOME/.local/share/fleetfrog/work/bin"`. For a source build, build the agent from the same checkout as the hub. Use the new executable's full path for the following commands.

To keep a machine's sessions off the hub, run `fleetfrog deny sessions` with the new executable before you restart its service, in the same account and with the same `FLEETFROG_INSTANCE` and `FLEETFROG_CONFIG_DIR`. Denying it later keeps the sessions already collected. To turn off one tool on a machine, an admin can untick it in **Settings › Sessions** before you update the agent.

- For a custom configuration directory, preserve the service definition and environment. Point the original supervisor at the new binary and restart it, or use `fleetfrog run` in the original environment.
- For a standard service, run `fleetfrog service install` with the instance name set for a named service or unset for the default service.

## Restore offline and review access

Keep the original installation intact and offline. Use a fresh manager on the same architecture, the original commit from `storage/versions` and matching dependencies. Keep that checkout clean through approval and startup. If the original commit predates migration 0003, follow [Recover a Projects backup from before history](#recover-a-projects-backup-from-before-history). Set `TARGET` to the dedicated socket. Use a trusted backup. Checksums detect damage but cannot authenticate the sender.

```sh
export DOCKER_HOST="${TARGET:?Select the recovery manager}"
export FLEETFROG_STATE="$PRIVATE/recovered"
pnpm exec bash tools/hosting/host.sh restore "$PRIVATE/backup"
pnpm exec bash tools/hosting/host.sh check
```

Only Postgres should be running. Restore clears dashboard sessions and client grants, blocks history reads and collection. Review `$FLEETFROG_STATE/access` privately. Compare users, roles, password and provider settings, trusted groups and machine IDs with newer records. The backup restores old passwords. The report shows who has a password but cannot show who changed one later. If records are missing, note the unverified period and leave recovery paused. On a failed restore, retry on another fresh manager.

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

Before allowing agents to reconnect, verify the agent TLS certificate and trusted inventory. [Update the retained agents](#update-the-agents) to match the recovered hub release or source revision. Keep the agent port blocked until the binaries match. The restore also returns **Settings › Sessions** to the choices in the backup, so check each machine there and turn off any agent turned off since. If only the IP address changed, point the existing dashboard hostname at the recovery host. Agents always use TCP 17421 on the dashboard hostname. Forward that port to the restored TLS listener and allow connections from the reviewed machines. Confirm they can reach the listener before replacing any pairing.

If the hostname changed, keep the old endpoint offline. Verify the new dashboard address and certificate before removing obsolete pairings. Stop each affected v1 agent. In its original account, restore the same `FLEETFROG_INSTANCE` and `FLEETFROG_CONFIG_DIR` settings it ran with. Check that they select the intended v1 pairing.

Create a code in **Fleet › Add machine** and run the pairing command with the installed binary in that shell. This replaces that instance's pairing and assigns it a new machine ID, which starts with every agent turned on. In **Settings › Sessions**, turn off the ones that should stay off. Then resume the original service or run `fleetfrog run` in that shell. The generated service does not carry a custom `FLEETFROG_CONFIG_DIR`.

Confirm a retained machine reports and a removed machine stays blocked. With a fresh owner sign-in, read Projects, search for a retained session and confirm purged sessions stay absent.

### Restore the Library's files

A restored installation starts with an empty `fleetfrog-library` volume, even if the original used a folder. This stops a recovery copy from changing files that the original still uses. The Library shows its titles and details and says its files are unavailable.

With the applications stopped, copy your backup of the files into the volume, or into a folder that you then [select](#choose-where-library-files-go). Include the hidden files. Set `files` to the folder that holds the backup.

```sh
pnpm exec docker run --rm --network none --user 1000:1000 --entrypoint cp \
  --mount "type=bind,source=$files,target=/from,readonly" \
  --mount type=volume,source=fleetfrog-library,target=/library \
  "$(cat "$FLEETFROG_STATE/image")" -R /from/. /library
```

After the hub starts, it checks every file and marks the versions with missing files. Its log says how many files are missing, or that none are.

The files can be newer than the database. To protect them, the restore starts the 30 days again for everything in the trash and forgets unfinished saves, which must start again.

If you have no copy of the files, run `pnpm exec bash tools/hosting/host.sh library empty` while the applications are stopped. The next save sets up the empty storage. Earlier items keep their details without their files, and unfinished saves must start again.

### Check session moves before sharing history

The restore reapplies deletions but loses moves made after the backup. A resumed upload can add events to a session under its earlier project. Keep client history off throughout recovery.

1. Compare each owner's retained sessions with the trusted move records. If a project or account is missing, verify it before proceeding. Names alone cannot identify the original account or project.
2. For a retained session, [repeat the missing moves](design/codex-history.md#correct-a-sessions-project) in order before letting agents reconnect. Include moves back to an earlier project.
3. If a session was first collected after the backup, it may be absent. Check the purge receipts first. The reviewed machine sends any session it still has when its agent reconnects. Match the owner and FleetFrog session ID before repeating its moves.
4. Check the current project and every required project against the records before enabling history for any client. If you cannot account for a session, its projects or its moves, turn off collection for that machine and leave client history off.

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
