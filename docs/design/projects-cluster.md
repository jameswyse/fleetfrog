# Test Projects recovery on one runner

The current hub needs Postgres for sign-in. To repeat the SQLite drill, check out commit af27f14.

Use this drill to check that a project, its command receipt and a grant revocation survive a runner crash and a restore. It creates a synthetic owner and project on two disposable Docker daemons. It publishes no ports and stops both daemons on exit. For an installation with real data, follow the [storage runbook](../hosting.md) and keep restored data offline for access review.

## Run the drill

Use a Linux test machine with Docker 29, Buildx, Bash, GNU coreutils, OpenSSL and the repository's pnpm. The drill needs permission to run privileged Docker containers. Run from the checkout root with the default local Docker daemon. Swarm starts only inside network-disabled containers.

```sh
set -eu
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1
unset DOCKER_HOST DOCKER_CONTEXT
work=$(mktemp -d)
pnpm install --frozen-lockfile
pnpm exec docker pull postgres:17
pnpm exec docker pull node:26.13.1-trixie-slim
pnpm exec docker build -f apps/hub/Dockerfile --build-arg VITE_FLEETFROG_PROJECTS=1 \
  --output "type=docker,dest=$work/hub.tar" -t fleetfrog-hub:projects .
pnpm exec bash tools/projects-cluster/recovery.sh "$work/drill" "$work/hub.tar"
```

The [script](../../tools/projects-cluster/recovery.sh) loads the hub image into each manager and deploys it by image ID. The [stack](../../apps/hub/src/projects/alchemy.run.ts) uses the retained hub volume and private network. The runner connects as `fleetfrog_runner` to its own schema in Postgres 17.

Keep the work directory private. Alchemy 2.0.0-beta.88 can include credentials in deployment errors. The script disables telemetry before starting the CLI, discards its console output and redirects both log directories to `/dev/null`. Never share the local state or enable shell tracing. Discard the work directory after the test.

## Check the result

The [probe](../../tools/projects-cluster/probe.mjs) sets up password sign-in before enabling Projects. It creates Orchard through a grant, revokes the grant and retries the same command as the owner. The drill repeats setup on the same manager, skipping owner creation on the second pass. It checks that the service IDs, agent TLS certificate and gateway token stay the same. Expect the following message three times, after repeated setup, after Swarm replaces the killed runner and after restore.

> The original command preserved the current project. The revoked grant cannot read or retry.

The owner must recover revision 1 and the original receipt. The revoked client must receive HTTP 403 for both operations. Each time, the script compares the project name, revision and links with the checksum recorded just after creation. It also checks each service's network and published ports, the runner's database connections and ownership of tables in its schema.

The drill stops both applications before backing up. It transfers the prototype hub's SQLite files separately so the synthetic owner can sign in. The test reuses that owner's session only inside the isolated drill. The [v1 storage backup](../hosting.md#back-up-stopped-applications) excludes SQLite. This drill cannot establish whether a backup taken before a revocation is safe to reopen.
