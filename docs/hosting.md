# Install and recover FleetFrog v1 on one private host

Use a fresh, dedicated Linux machine and a private, single-node Docker Swarm. Leave the [0.x installation](../compose.yaml), its SQLite files and the released agent alone. To try the stack without using real data, run the [disposable recovery drill](design/projects-cluster.md).

## Prepare the manager

Start from a clean checkout of the version you plan to run. Use Docker 29 with Buildx, Bash, GNU coreutils, OpenSSL, `flock` and the pinned pnpm. The manager must already exist, use a dedicated Unix socket and have no workloads, secrets or volumes. Never initialise Swarm on a shared host.

Use an administrator-only machine. Local processes can see Docker command arguments during deployment. Anyone with Docker access can read service credentials. Alchemy 2.0.0-beta.88 can include them in errors too. The [host script](../tools/hosting/host.sh) disables telemetry before launching Alchemy, discards console output and redirects both log directories to `/dev/null`. Keep tracing off, use the script for all deployments and protect the installation directory and backups on encrypted storage.

Set `SOURCE` to the manager's `unix://` endpoint and `PRIVATE` to a private absolute directory outside Git. Put the owner's email, display name and a unique password in a mode 600 JSON file at `$PRIVATE/owner.json`, using the keys `email`, `displayName` and `password`. Keep the password in your password manager.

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
pnpm exec docker build -f apps/hub/Dockerfile --build-arg VITE_FLEETFROG_PROJECTS=1 \
  --load -t fleetfrog-hub:v1 .
pnpm exec bash tools/hosting/host.sh install < "$PRIVATE/owner.json"
pnpm exec bash tools/hosting/host.sh check
```

Delete the temporary `owner.json` after setup. Keep it out of backups. Sign-in starts before Projects. Expect three services at `1/1` with no published ports. The hub and runner have separate roles and schemas on the internal overlay. The runner cannot read hub tables. Repeat `install` without the input file to check an existing installation. It skips owner setup and preserves credentials. If setup fails, keep the manager private and use a fresh manager and directory for the next attempt.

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

Leave the installed agent and its service alone. The dashboard's bare `fleetfrog pair` command can replace the default pairing. A [named agent instance](../apps/agent-rs/README.md) separates credentials and policy but still shares checkouts, archive records and trash within the account.

Use a disposable account with a fresh home, a separate checkout of the same v1 revision and only disposable project folders. Build the [Rust agent](../apps/agent-rs/README.md#build-and-install) there. In the v1 dashboard, open **Settings › Fleet › Pair a machine**. At the Bash prompt below paste only the string beginning with `ffp1_`.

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

Stop client writes first. Use the same checkout and lockfile as the installation and a fresh backup directory. The command stops both applications, keeps Postgres running for the dump and leaves the applications offline.

```sh
pnpm exec bash tools/hosting/host.sh backup "$PRIVATE/backup"
```

Wait for the application backup to finish. Keep the directory together. It contains the database dump, agent TLS identity, passwords, Alchemy state, images, backup time, versions and checksums. Keep a separate trusted record of access changes and deletions made after the backup. If resuming the source, run `start`, verify it and then `publish`.

## Upgrade within v1

Take a stopped backup with the installed checkout. Keep that checkout for recovery. Leave the services stopped and use a clean checkout of the new version on the same machine, with the same manager and installation directory. Check the release notes for migration requirements.

```sh
pnpm install --frozen-lockfile
pnpm exec docker build -f apps/hub/Dockerfile --build-arg VITE_FLEETFROG_PROJECTS=1 \
  --load -t fleetfrog-hub:v1 .
pnpm exec bash tools/hosting/host.sh upgrade
pnpm exec bash tools/hosting/host.sh check
```

Expect three services at `1/1` with no published ports. Verify the project and agent identity before publishing. If the upgrade fails, keep the manager private, stop the applications and restore the backup elsewhere. Never start older code against a database that may have migrated.

## Restore offline and review access

Keep the original installation intact and offline. Use a fresh manager on the same architecture, the original commit from `storage/versions` and matching dependencies. Set `TARGET` to its dedicated socket. Use a trusted backup. Checksums detect damage but cannot authenticate the sender.

```sh
export DOCKER_HOST="${TARGET:?Select the recovery manager}"
export FLEETFROG_STATE="$PRIVATE/recovered"
pnpm exec bash tools/hosting/host.sh restore "$PRIVATE/backup"
pnpm exec bash tools/hosting/host.sh check
```

Only Postgres should be running. Restore clears dashboard sessions and client grants. Review `$FLEETFROG_STATE/access` privately. Compare users, roles, password and provider settings, trusted groups and machine IDs with newer records. The backup restores old passwords. The report shows who has a password but cannot show who changed one later. If records are missing, leave recovery paused. On a failed restore, retry on another fresh manager.

Record only the machines that should reconnect in `$PRIVATE/retained.json`, a JSON array of distinct lowercase UUID strings from the snapshot. Approval deletes all other machines from the recovery copy. Use `[]` only when no pairing should survive, including a backup taken before the first pairing. It removes every restored machine and invalidates its token. Pair machines again if needed. A missing or blank file cannot approve a restore. Approve only after completing the review. This version cannot approve a restore containing history. Keep that copy offline until you can reconcile later deletions.

```sh
pnpm exec bash tools/hosting/host.sh approve "$PRIVATE/retained.json"
pnpm exec bash tools/hosting/host.sh start
pnpm exec bash tools/hosting/host.sh check
```

With the previous host offline, restrict the proxy to the owner and block the agent port before running `publish`. Sign in privately. Under Users, reset passwords changed since the backup, remove obsolete accounts and correct roles. Check provider settings and group membership before allowing anyone else in. If you cannot establish owner access safely, keep both ports blocked.

Verify the TLS certificate and trusted inventory. Allow the retained agents to connect, confirm a removed machine stays blocked and check that a fresh owner sign-in can read Projects. Issue new grants only after review.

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
