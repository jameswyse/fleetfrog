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
pnpm --filter @fleetfrog/agent build
pnpm exec docker pull postgres:17
pnpm exec docker pull node:26.13.1-trixie-slim
pnpm exec docker build -f apps/hub/Dockerfile -t fleetfrog-hub:v1 .
pnpm exec docker save -o "$work/hub.tar" fleetfrog-hub:v1
pnpm exec bash tools/projects-cluster/recovery.sh "$work/drill" "$work/hub.tar"
```

## Upgrade from an earlier version

The [upgrade drill](../../tools/projects-cluster/upgrade.sh) installs an earlier version in one of these disposable Swarms and creates Orchard. It takes a stopped backup and upgrades with the current checkout. The project must be unchanged and accept an edit, and the original command must return its receipt. The Hosting workflow runs it from the base branch of each pull request.

Prepare a separate checkout of the earlier version with its dependencies installed, and build and save its hub image as `$work/earlier.tar`. Then run the drill from the new checkout with the images from the previous section.

```sh
pnpm exec bash tools/projects-cluster/upgrade.sh "$work/upgrade" "$EARLIER_CHECKOUT" "$work/earlier.tar" "$work/hub.tar"
```

## Check a disposable manager without publishing

Use this option when you already have a dedicated offline test manager. Keep `DOCKER_HOST` on its Unix socket and use the [single-host runbook](../hosting.md) to install and manage the services. Leave ports closed. Do not run the entire drill or source its script on this manager. It creates separate Swarms.

Use the probes from the checkout matching the installed hub. The [drill](../../tools/projects-cluster/recovery.sh) shows how to pass the files through Docker. Keep all test inputs and results in a private directory outside Git. The client file contains the synthetic password, session and grants. A later operator needs that file and the pairing archive to check the same identities. Keep them separate from the backup and discard them with the test environment.

1. Before installation, generate the synthetic sign-in file with the `owner` phase of the [Projects probe](../../tools/projects-cluster/probe.mjs). Use it for both installation and the `write` phase. Run `write` once inside the hub task. It signs in, creates Orchard, revokes one client and creates another. Save its output to the private client file.
2. Check the client file contains data. Pass it to `checkpoint` and save the project digest, then run `verify` with the same input. Expect confirmation that the revoked grant cannot read or retry. If either output is empty, stop and check the Docker connection. Keep the sign-in file until you have verified access.
3. Copy the test Rust agent into the hub task and run the [machine probe](../../tools/projects-cluster/machines.mjs) in `pair` mode with the client file. Save the returned list for the drill that retains one machine. Follow `check_agents` in the drill to confirm both agents report. Save both pairing files before a reboot or upgrade. The task's temporary directory can disappear when it restarts.
4. Repeat setup. Compare service IDs and the fingerprints of the agent certificate and runner gateway token. Repeat `checkpoint` and `verify` after setup, reboot and upgrade. Compare the digest each time. Restore the test agents' saved configurations into the replacement task before checking reconnection.

For recovery, prepare the retained list from the actual review of machine IDs. The machine probe's output deliberately excludes the second pairing. The drill's `revoke` and `recover` phases on a hub with history expect its two synthetic sessions. For a Projects-only fixture, use the Projects-only probe for those two checks.

## Check the result

The [drill](../../tools/projects-cluster/recovery.sh) calls the same installer as the operator. It checks that a missing image and a short password leave setup ready for a retry. It sets up one owner, creates Orchard through an edit grant and revokes that grant. Repeating setup must keep the same service IDs, TLS certificate and gateway token. The runner must refuse to start without its gateway token.

The [Projects probe](../../tools/projects-cluster/probe.mjs) compares the project with the checksum taken immediately after creation. After repeated setup, a Docker manager restart, forced runner replacement, an image upgrade and restore, the owner's original command must return its revision 1 receipt. A revoked client must receive `Denied` for both a read and a retry. The upgrade changes the hub image label to exercise image replacement with the same application version.

After a restart, the project list can be available before the runner can return the original receipt. Only the owner's replay retries on `ProjectsUnavailable`. The probe logs each delay, waits up to six times with exponential backoff and reuses the original project and command IDs.

The [machine probe](../../tools/projects-cluster/machines.mjs) pairs two Rust agents using disposable homes and the dev instance. The drill inserts two synthetic sessions in Postgres. After the backup, the source revokes a second grant, purges one of the sessions and a third ID absent from the snapshot, then removes one machine. The restore moves the images from Docker's classic store to containerd with both machines still in the snapshot.

Starting before review, approving an unknown machine and supplying missing or malformed records must all fail. Both pairings must survive these failed attempts and history must stay blocked. The valid purge file includes enough padding to exceed the Linux limit for a single command argument. Approval must record both purges. A signed-in search must find only the retained session.

After review, look for the message confirming that the retained agent reconnected and the removed agent, old session and revoked grants were refused. A private restart must remove a port left published on the stopped service. The drill then publishes the dashboard inside the private manager and checks the certificate on the agent listener. No ports reach the outer host. A separate restore proves that an explicit `[]` removes every pairing.
