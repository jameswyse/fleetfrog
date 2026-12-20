# Recovering a project and its history on one host

On 20/12/2026 the local and private cloud trials each recovered Orchard from backups taken before and after two deletions. All four restores served the same remaining conversation from their source. Replaying the original files brought back neither deleted session. Each restore refused the old client grants, dashboard sessions and removed machine.

The [installation guide](../hosting.md) covers operator commands. The [disposable drill](projects-cluster.md) checks recovery with synthetic data. These results also include a separate trial with a browser, a throttled Rust importer and a real guest reboot.

## Installation and upgrade

Each trial started with a fresh Linux guest, two virtual CPUs, 4 GiB of memory and a dedicated single-node Docker Swarm. The local guest ran on a Linux development VM. The cloud guest ran in a private Boat sandbox. Each started at `fcfbc937` with migration `0002_projects` and upgraded to `b8d4d795` with migration `0003_history`. All owners, machines, projects and conversations were synthetic.

Two Rust agents paired with a pinned TLS certificate. An owner created Orchard and linked the backend in the dashboard. An MCP client found one live copy. Running setup again kept the same service IDs, certificate, runner gateway token and project. After reboot the same owner session and client grant still worked. The upgrade required a stopped backup and preserved the original grant without enabling conversation access.

The hub, runner and Postgres 17 ran on an internal overlay with no published ports. The database had `pg_trgm` installed. The runner owned its Cluster tables and could not read history. The hub could not read the runner's tables. A separate runner started without a gateway token named the missing setting and exited with status 2.

## Two operators following the guide

Two fresh agents used the [published offline checks](projects-cluster.md#check-a-disposable-manager-without-publishing) at `0c03368d`, with pinned checkouts, dependencies, images and test binaries already on the machine. The first installed the Projects version, signed in, created Orchard and paired two Rust agents. Setup with empty input retained the project, both pairings, service IDs, certificate and gateway credential. The revoked client received HTTP 403 on read and retry.

After a guest reboot, the second operator checked the saved digest, backed up the original installation, upgraded it and took another stopped backup. The second operator matched both pairings to the trusted inventory before allowing the restored copy to start on a separate manager. A new sign-in worked. Both agents reported with their old IDs. The old session and both old grants were refused. Retrying Orchard's creation returned the original revision 1 receipt. This fixture had no imported sessions. The two recovery points below tested actual history and machine removal.

An earlier attempt exposed a problem with the test VM's socket relay. It could close before a delayed reply, leaving an empty handoff file. The corrected relay returned the full reply after a delay of 3,050 ms. The repeat installation used an empty guest and a guide that checks sign-in before discarding the setup file.

## Upgrading with references and history

A separate Linux trial restored the earlier Orchard backup at `b8d4d795`, checked current deletions and machine removals, then upgraded the private installation using the source tree published at `3eef8f13`. The original project, repository links and command receipt survived. The earlier and current MCP servers both returned the project. With separate history permission, both CLI versions found and read the retained conversation. The old Rust agent reported inventory but paused its import. The matching agent completed the import without counting the session twice.

An owner added a working folder, Jira board, Sentry project and AWS account in [Projects](projects-prototype.md#check-the-project-references). After a keyboard edit to the account's purpose in the dashboard, the next MCP read returned the new purpose, all 12 digits of the account ID and the original region. Linking the same checkout as a working folder in a second project blocked approval. Adding a nested folder after the terminal preview stopped the import at confirmation. Removing the link left the saved exclusion in place until the owner stopped the source and approved it again. This also worked through a folder alias.

The [history dashboard](codex-history.md#check-the-dashboard) showed separate totals for two projects. A search with literal punctuation and Unicode returned 50 matches on the first page and 11 on the second. We added 260,000 synthetic usage observations across 10,000 complete sessions in the second project. One more session was incomplete. The first two requests for project totals took 4,391 ms and 4,039 ms. The counts still matched after replay and deletion. These are individual observations on the test host.

After a deletion committed, the browser lost the reply. Reloading the dashboard recovered all three receipts in `purges.json`. After a restore from a stopped backup on another private manager, all sources were inactive. No dashboard sessions or client grants remained. The operator applied the trusted machine list and the downloaded receipts before restarting the applications. Both project totals, the four references and the original receipt matched. The paired machine reconnected. The restored hub refused the old session and client grant.

A separate upgrade test stopped the earlier runner after a save, with one project update still waiting for delivery. Both projects had registered. Without the upgrade check, all 85 successful reads over 85 seconds omitted the last project, even after the queue emptied. The new installer refused the same upgrade before changing the installed revision, image or backup record. Restarting the original version let the runner deliver the update. After a new stopped backup and a second upgrade attempt, both projects were visible. Repeating the last command returned its original revision.

## Restoring a moved session

On 21/12/2026 a private Linux trial upgraded the same Orchard backup from `b8d4d795` to the tree published at `636af5a`. It repeated the usage trial with 260,000 observations. The first request took 3,212 ms and the next took 185 ms using saved summaries. After deleting one session the request took 182 ms. These are individual measurements on that host.

Two sessions switched projects in opposite directions. The stopped backup held 10,001 session summaries, 269,988 events and three deletion markers. The owner deleted one of the moved sessions after that backup and saved the four deletion receipts.

A second manager restored the backup and applied the receipts. It kept 10,000 sessions and 269,961 events. The remaining moved session kept its new project, original source and tool links. Moving it home twice counted it once. The dashboard, CLI and MCP agreed on the project and model counts. The retained machine reconnected, the removed machine stayed blocked and old dashboard sessions and client grants no longer worked. Both imports and history access for new clients stayed off.

## Restoring Codex and Claude Code together

On 21/12/2026 a private Linux installation upgraded from `b8d4d795` to the tree published at `5f3aeed9`. The upgrade kept an active Codex approval and its ID. It used the repository key from the last inventory because earlier approvals recorded only the folder. In a separate test an agent using version 2 of the upload protocol imported Codex history. The hub refused its request to preview a Claude Code source. Repeating the upload with the new agent kept the original 80 input and 40 output tokens.

The paired agent imported two Claude Code sessions with the same native IDs as two existing Codex sessions. The four recordings had different FleetFrog IDs. Moving one Claude Code session changed its project totals and left its Codex counterpart alone. A stopped backup held 10,003 sessions, 270,012 events and three deletion markers. After the backup, the owner deleted the Codex recording from one pair and the Claude Code recording from the other.

A second manager restored the backup and applied all five receipts before reopening access. It retained 10,001 sessions and 269,973 events. The surviving Claude Code session kept its project assignment, usage and tool links. The dashboard, CLI and MCP could read it after the owner signed in and granted the new client access to history. The hub refused the old dashboard session, client grant and import approval. Approving the source again and repeating the import left both deletions and the totals intact.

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
