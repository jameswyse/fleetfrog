# Test Projects and agent recovery

Run this drill on a disposable Linux machine with Docker 29, Buildx, Bash, GNU coreutils, OpenSSL, Rust and the repository's pnpm. It needs permission to run privileged Docker containers. It starts three single-node Swarms inside network-disabled containers, never on the outer daemon. It uses synthetic data and stops the daemons on exit.

For a real installation, follow the [single-host runbook](../hosting.md). Keep real sign-in files, pairings and history out of the drill.

## Run from the checkout root

Use the default local Docker daemon. Keep the work directory outside Git and private. It holds the test credentials, both agent pairings and the backup. Discard it after the test.

```sh
set -eu
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1 FLEETFROG_INSTANCE=dev
unset DOCKER_HOST DOCKER_CONTEXT
work=$(mktemp -d)
pnpm install --frozen-lockfile
pnpm --filter @fleetfrog/agent-rs build
pnpm exec docker pull postgres:17
pnpm exec docker pull node:26.13.1-trixie-slim
pnpm exec docker build -f apps/hub/Dockerfile --build-arg VITE_FLEETFROG_PROJECTS=1 \
  --output "type=docker,dest=$work/hub.tar" -t fleetfrog-hub:v1 .
pnpm exec bash tools/projects-cluster/recovery.sh "$work/drill" "$work/hub.tar"
```

## Check the result

The [drill](../../tools/projects-cluster/recovery.sh) calls the same installer as the operator. It checks that a missing image and a short password leave setup ready for a retry. It sets up one owner, creates Orchard through an edit grant and revokes that grant. Repeating setup must keep the same service IDs, TLS certificate and gateway token. The runner must refuse to start without its gateway token.

The [Projects probe](../../tools/projects-cluster/probe.mjs) compares the project with the checksum taken immediately after creation. After repeated setup, a Docker manager restart, forced runner replacement, an image upgrade and restore, the owner's original command must return its revision 1 receipt. A revoked client must receive HTTP 403 for both a read and a retry. The upgrade changes the hub image label to exercise image replacement with the same application version.

The [machine probe](../../tools/projects-cluster/machines.mjs) pairs two Rust agents using disposable homes and the dev instance. The drill inserts two synthetic sessions in Postgres. After the backup, the source revokes a second grant, purges one of the sessions and a third ID absent from the snapshot, then removes one machine. The restore moves the images from Docker's classic store to containerd with both machines still in the snapshot.

Starting before review, approving an unknown machine and supplying missing or malformed records must all fail. Both pairings must survive these failed attempts and history must stay blocked. The valid purge file includes enough padding to exceed the Linux limit for a single command argument. Approval must record both purges. A signed-in search must find only the retained session.

After review, look for the message confirming that the retained agent reconnected and the removed agent, old session and revoked grants were refused. A private restart must remove a port left published on the stopped service. The drill then publishes the dashboard inside the private manager and checks the certificate on the agent listener. No ports reach the outer host. A separate restore proves that an explicit `[]` removes every pairing.
