# Test Projects recovery on one runner

This stack can't run the current hub, which now stores its data in Postgres instead of SQLite. To repeat the 20/12/2026 test, check out commit a93dbbe. The v1 hosting work replaces this stack.

Use the [Alchemy stack](../../apps/hub/src/projects/alchemy.run.ts) and [recovery script](../../tools/projects-cluster/recovery.sh) with synthetic data only. The stack runs one FleetFrog hub, one Effect Cluster runner and Postgres 17 on a private Docker overlay. It publishes no ports. The [existing Compose installation](../../compose.yaml) runs a single hub.

## Prepare two disposable Swarm managers

Use two empty, single-node Linux Docker Swarms. Each needs its own daemon, storage and private management connection. Initialise Swarm only inside disposable machines. The script checks the node count, existing services and volumes. It records the manager ID to prevent stopping the wrong stack.

Run these commands from the repository root with Bash, pnpm, Docker, `cmp` and GNU `sha256sum`. Set `SOURCE` and `TARGET` to the two private Docker endpoints, such as Unix sockets. Unset `DOCKER_CONTEXT` so it cannot override the selected endpoint. Use a private directory outside Git. Use the recovery script for every deploy. Alchemy 2.0.0-beta.88 can include the database URL and gateway token in a service creation error. The script disables CLI telemetry before invoking Alchemy, discards console output and directs the project log to `/dev/null`. Treat Alchemy state, global logs and the test client as secrets.

```sh
set -euo pipefail
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
unset DOCKER_CONTEXT
work=$(mktemp -d)
export DOCKER_HOST="${SOURCE:?Select the source daemon}"
export ALCHEMY_DIR="$work/source"
export BACKUP="$work/backup"
pnpm install --frozen-lockfile
pnpm exec docker build -f apps/hub/Dockerfile --build-arg VITE_FLEETFROG_PROJECTS=1 -t fleetfrog-hub:projects .
pnpm exec docker save fleetfrog-hub:projects | DOCKER_HOST="${TARGET:?Select the recovery daemon}" pnpm exec docker load
pnpm exec bash tools/projects-cluster/recovery.sh install
```

The first deploy starts the hub with Projects off. The [probe](../../tools/projects-cluster/probe.mjs) enables password sign-in through `/auth/methods` inside the container. The second deploy selects `FLEETFROG_PROJECTS=cluster`. The probe signs in, creates Orchard with a client grant and revokes the grant. Expect revision 1 and a refusal for both a read and a retry with the revoked grant. The owner's retry uses the original project and command IDs.

Repeat `install` with the same manager and state directory to verify the existing deployment. This preserves keys and data and does not apply code changes. If initial setup failed, start again on a fresh disposable manager.

## Restart and recover

```sh
pnpm exec bash tools/projects-cluster/recovery.sh restart
pnpm exec bash tools/projects-cluster/recovery.sh verify
pnpm exec bash tools/projects-cluster/recovery.sh backup
export DOCKER_HOST="$TARGET"
export ALCHEMY_DIR="$work/recovered"
pnpm exec bash tools/projects-cluster/recovery.sh restore
```

The restart kills the runner. Swarm replaces it and the new task must acquire the shards. If a read times out during recovery, repeat `verify`. Check that all three services have one running replica with `pnpm exec docker service ls`. A running task alone does not prove that a project can be read.

Stop all client writes first. Backup records a checksum of the test project, then stops the hub and runner, leaving the source offline. Keep the whole backup together. The hub volume contains SQLite, grants and the agent TLS key. Postgres contains project decisions, receipts and views. Alchemy state holds the service configuration and credentials. The test client file lets the probe retry the same command after recovery. Keep the synthetic owner's password file separately for a fresh sign-in after recovery. Leave diagnostic logs out of the backup.

Restore checks the files against one checksum list, recreates the volumes and Postgres first, restores the hub files and database, then deploys the whole stack and compares the restored name, revision and links with the source checksum before repeating the access checks. Machine observations can change on reconnection and do not enter that checksum. Discard both disposable machines and the private test directory after verification.

## Check the limits of the result

On 20/12/2026 the test ran on two isolated Docker daemons on the same host. A separate browser and Rust agent check used loopback tunnels to the hub's dashboard and TLS agent ports. After restore, the agent reconnected without pairing and reported the same three copies across two links. The revoked client still received HTTP 403. In a separate run, a synthetic machine paired and authenticated before removal. After runner replacement and again after restore, its token returned `Unauthorised` and its ID returned `MachineNotFound`. The scripted check covers project recovery and grant revocation. Both machine checks ran separately.

One sample after a write showed 130 MiB for the hub, 86 MiB for the runner and 68 MiB for Postgres in `docker stats --no-stream`. Repeat with the same workload before comparing installations. This experiment does not establish failover between runners, a full host reboot, a release upgrade or cloud operation.
