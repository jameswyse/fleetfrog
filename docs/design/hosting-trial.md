# Recovering a project and its history on one host

On 20/12/2026 the local and private cloud trials each recovered Orchard from backups taken before and after two deletions. All four restores served the same remaining conversation from their source. Replaying the original files brought back neither deleted session. Each restore refused the old client grants, dashboard sessions and removed machine.

The [installation guide](../hosting.md) covers operator commands. The [disposable drill](projects-cluster.md) checks recovery with synthetic data. These results also include a separate trial with a browser, a throttled Rust importer and a real guest reboot.

## Installation and upgrade

Each trial started with a fresh Linux guest, two virtual CPUs, 4 GiB of memory and a dedicated single-node Docker Swarm. The local guest ran on a Linux development VM. The cloud guest ran in a private Boat sandbox. Each started at `fcfbc937` with migration `0002_projects` and upgraded to `b8d4d795` with migration `0003_history`. All owners, machines, projects and conversations were synthetic.

Two Rust agents paired with a pinned TLS certificate. An owner created Orchard and linked the backend in the dashboard. An MCP client found one live copy. Running setup again kept the same service IDs, certificate, runner gateway token and project. After reboot the same owner session and client grant still worked. The upgrade required a stopped backup and preserved the original grant without enabling conversation access.

The hub, runner and Postgres 17 ran on an internal overlay with no published ports. The database had `pg_trgm` installed. The runner owned its Cluster tables and could not read history. The hub could not read the runner's tables. A separate runner started without a gateway token named the missing setting and exited with status 2.

## Import while editing Orchard

Preview found two eligible sessions totalling about 18 MB. It recognised an archived duplicate and held a path alias for review. No events had arrived at the hub yet.

The driver interrupted one upload and discarded a reply on the next attempt. Both attempts reported failure. The hub had committed more pieces by the second interruption, marked the session incomplete and withheld the unfinished result.

On resume the driver delayed each outgoing chunk by one millisecond per 330 bytes, rounded up. While the import ran, MCP linked the dashboard repository. The open dashboard showed both links. Retrying the same edit kept revision 3. The driver then stopped the runner task. Swarm started a replacement while the hub continued accepting the upload.

| Measurement                                                 |       Local | Private cloud |
| ----------------------------------------------------------- | ----------: | ------------: |
| Pieces saved after interruption, then lost reply            | 24, then 36 |   36, then 48 |
| Time from resume to completion check                        |    177.57 s |      183.44 s |
| Longest gap between heartbeat replies                       |   15,011 ms |     15,023 ms |
| Signed-in session checks after interrupting the runner      |         167 |           171 |
| Session check p95                                           |       27 ms |        123 ms |
| Slowest session check                                       |      223 ms |        526 ms |
| Bytes sent on a complete replay, including connection setup |       1,163 |         1,120 |

All session checks returned the signed-in owner. Both sessions were complete after the retry. Each had 80 input and 40 output tokens, including 20 cached and 10 reasoning tokens, with no unresolved usage. A CLI client could search and read the saved session with the machine offline. A second guest reboot preserved the project, receipt, both sessions and token totals.

The importer used the unmodified Rust binary. A separate build recorded when the paired agent received heartbeat replies. Clients reached the private services through a test relay. The session timings include the relay. The time to detect completion includes the driver's one-second wait between checks. They describe one run per environment. The [history measurements](history-trial.md#postgres-17-with-the-runner-active) cover a million messages and a separate large-session read.

## Two recovery points

The first backup with history contained both sessions and both pairings. The owner then imported a third session, purged it and one original session, revoked the reader and editor grants and removed one machine. The second backup contained one readable session and two deletion records. Both backups included the database dump, certificate, installation state, versions and container images. The checksums covered both the storage archive and the application images.

The local test account ran out of temporary storage while saving the later backup. The installer left both applications stopped and the incomplete directory lacked the final checksums. Retrying from the same guest on a volume with space produced a complete backup. Only that copy went into the later restore.

Each restore used a new private manager. Only Postgres started. The hub and runner stayed offline, dashboard sessions and grants were empty and collection was disabled. Missing or malformed deletion records left access blocked. The removal report matched both trusted receipts, including the session absent from the first backup.

After approval, the retained agent reconnected using the original pairing. The removed machine could not report. The old editor could not retry its saved operation. A new reader needed separate permission to read conversations. The owner reapproved the source and replayed the files. Search still returned just the retained session, with the same digest over ordered events and usage as its first complete read.

On the later restore, a test agent changed from a loopback IP address to a hostname. Explicit pairing gave the same named instance a new machine ID. It pinned the restored certificate and reported again. This tested the [change of address procedure](../hosting.md#restore-offline-and-review-access) locally. It did not exercise public DNS or an HTTPS reverse proxy.

A separate local run followed the [recovery procedure for backups from before history](../hosting.md#recover-a-projects-backup-from-before-history). It restored a Projects-only backup into Docker's containerd image store, checked the retained machine list and upgraded the private copy. It then took a new stopped backup and restored that into Docker's classic image store. The certificate matched the original. Both later deletions were recorded even though neither session existed in the older database.

## Single-container comparison

A separate private guest started a disposable 0.11.3 installation, paired a Rust agent, rebooted, upgraded to 0.11.4 and restored into a fresh volume on that guest. The owner signed in and the agent reported with the original certificate at each stage. The longest observed heartbeat gap was 15,005 ms. This version has no Projects or conversation import to compare.

| Measurement in the cloud                      | Single container | Hub, runner and Postgres |
| --------------------------------------------- | ---------------: | -----------------------: |
| Container memory after upgrade, before import |        112.2 MiB |                256.9 MiB |
| Stopped backup after upgrade                  |    153,600 bytes |      1,177,440,680 bytes |

After the import, the three v1 containers together used 395.3 MiB. After the SQLite restore the single container used 110.1 MiB. Each figure is one Docker sample, excluding the guest operating system. The SQLite archive held only the data directory. Each v1 backup also carried the images for an offline restore, so the difference in bytes cannot predict database growth.

The v1 trial used prebuilt images from pinned source revisions. Recovery moved the v1 backups between isolated managers on the same underlying machine in each environment. The trials did not transfer a backup between cloud providers, upgrade an existing user's installation or test release packaging.
