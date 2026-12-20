# Prepare and recover v1 storage on a private host

Use a fresh installation for v1. Leave the [0.x installation](../compose.yaml), its SQLite volume and the released agent alone. These commands manage storage only. They do not start a hub or a runner.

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

## Prepare a dedicated manager

Use an existing private, single-node Swarm with its own Unix socket and no workloads, secrets or volumes. Never initialise Swarm on a shared host. Treat anyone with Docker access as an administrator of the whole installation. Choose separate absolute paths outside Git on protected storage. Set `SOURCE` to the dedicated manager's `unix://` endpoint and `PRIVATE` to your private directory.

```sh
set -eu
umask 077
unset DOCKER_CONTEXT
export ALCHEMY_TELEMETRY_DISABLED=1
export DOCKER_HOST="${SOURCE:?Choose the dedicated manager}"
export FLEETFROG_STATE="${PRIVATE:?Choose private storage}/source"
pnpm exec docker pull postgres:17
pnpm exec bash tools/hosting/storage.sh prepare
pnpm exec bash tools/hosting/storage.sh check
```

Repeat `prepare` to check the same installation. It keeps the original passwords. If setup failed, inspect the service state with `pnpm exec docker service ls`. Keep the original manager and state together. Never generate replacement credentials for an existing volume.

Postgres publishes no ports. The hub and runner use separate roles on the internal `fleetfrog-private` overlay. The hub can create temporary tables for access review. Neither role can read the other's schema. Keep the installation directory and both named volumes across upgrades.

## Back up stopped applications

Run backup from the checkout used for deployment. Before taking the first backup, confirm the hub has created `agent-tls/certificate.pem` and `agent-tls/private-key.pem` on the `fleetfrog-hub` volume. The Alchemy deployment must use `ALCHEMY_DIR="$FLEETFROG_STATE/alchemy"` and populate `state/` and `state.format.json` there. Running `prepare` alone creates none of these files.

Stop the hub and runner, leaving Postgres running. Wait for `pnpm exec docker service ls` to show both at `0/0`. Keep both applications stopped until the command finishes. Choose an unused backup path.

```sh
pnpm exec bash tools/hosting/storage.sh backup "$PRIVATE/backup"
```

Keep the entire directory together on encrypted storage. It contains a copy of the running Postgres image, the database dump, agent TLS identity, application passwords, local Alchemy state, backup time, versions and checksums. It excludes diagnostic logs. Keep a separate trusted record of later access changes and deletions. Checksums detect damage. They cannot establish who created a backup.

## Restore into isolation

Leave the source intact and offline. Use a second empty private manager on the same CPU architecture. Check out the commit on the first line of `versions`. Restore loads the archived image without a registry connection. Use only a trusted backup. Restore starts a new Postgres service and creates a fresh administrator secret.

```sh
set -eu
unset DOCKER_CONTEXT
export DOCKER_HOST="${TARGET:?Choose the recovery manager}"
export FLEETFROG_STATE="${PRIVATE:?Choose private storage}/recovered"
pnpm exec bash tools/hosting/storage.sh restore "$PRIVATE/backup"
pnpm exec bash tools/hosting/storage.sh check
pnpm exec docker service ls
```

If restore fails, leave the target offline and retry on a fresh manager with a new state directory.

Only Postgres should be running. The recovered database can contain revoked credentials, removed machines and deleted history. Keep it isolated. Before starting either application, invalidate dashboard sessions and client grants, disable collection, review accounts and sign-in methods, and reconcile paired machines and history purges against newer trusted records. If those records are missing, keep the restored data offline for owner review. See [the recovery requirements](design/v1.md#fresh-installs-and-recovery).
