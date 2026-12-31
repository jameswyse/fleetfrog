# Architecture

## The parts

```mermaid
flowchart LR
    Agent["Agent on each machine (Rust)"] -->|"WebSocket, port 7421"| Hub["Hub (Node, Effect)"]
    Dashboard["Dashboard (Effect UI)"] -->|"HTTP and WebSocket, port 7420"| Hub
    Clients["Coding agents (MCP) and fleetfrog"] -->|"HTTP, port 7420"| Hub
    Hub --> Postgres[(PostgreSQL)]
    Hub --> Files[(Library files)]
```

| Folder                  | What it holds                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `apps/agent`            | The agent. It reports a machine's repos, health and sessions, and runs Git actions |
| `apps/hub`              | The hub. It stores everything, checks access and serves the dashboard and MCP      |
| `apps/web`              | The dashboard                                                                      |
| `apps/site`             | The fleetfrog.dev website                                                          |
| `packages/protocol`     | The messages and types that the hub, dashboard, clients and agent share            |
| `packages/domain`       | The rules for projects                                                             |
| `packages/client-tools` | The tools that MCP and `fleetfrog` offer                                           |

The hub, dashboard and agents ship together and share one version.

## Where data lives

The hub keeps Library files, the certificate agents trust and the private backup key on disk. PostgreSQL has two schemas:

- `hub` holds people, machines, sessions, usage, Library details and what each client can do. The hub's [migrations](../../apps/hub/src/persistence/migrations) own it.
- `runner` holds each project's events and queued work. Effect Cluster and Alchemy Domain own it. The hub backs up and restores both schemas together.

Only one hub can run on a database at a time. A second one stays unhealthy until the first stops.

## Projects

Each project is an [Alchemy Domain](https://alchemy.run/domain) aggregate. It records what someone asked to change, what changed and why a change was refused. Its rules are in `packages/domain`.

A change goes through these steps:

1. The client makes a project ID and a command ID before it sends anything. If the reply is lost, it sends the same IDs again, and the change happens once.
2. The hub checks who's asking, on every read, write and retry.
3. The [project store](../../apps/hub/src/projects/projectStore.ts) saves the command as pending, then sends it to the project. After a crash or a timeout, the hub sends pending commands again.
4. The hub applies the result to its own copy of the project and clears the pending command in one transaction. When a create or rename includes an icon and group, the hub saves them in that transaction too. If someone changed the icon or group in the meantime, the hub keeps their choice and tells the editor which part it saved. Reads use the hub's copy, so they work while a change is pending.

Changing or removing something needs the revision the client last saw, so two people can't silently overwrite each other. If a project has a change that the hub can't settle, it answers `ProjectsUnavailable` instead of guessing.

[`projectRunner.ts`](../../apps/hub/src/projects/projectRunner.ts) is the only file that knows how Alchemy runs a model. It depends on `RunnerHost`, which Alchemy exports for its own use, so check it at every Alchemy upgrade. Its integration test kills a hub in the middle of 16 edits and checks that each is saved once.

A link in a project never grants access to anything.

## Who is looking

Work that runs more often while someone uses FleetFrog follows [`DashboardPresence`](../../apps/hub/src/dashboard/dashboardPresence.ts), which counts the dashboards that are on screen. A dashboard in a background tab doesn't count, and one that stops answering stops counting within a minute.

## Telling open pages what changed

The dashboard asks `WatchFleet` for machine status and repository counts with the `x-fleetfrog-view: overview` header. Pages that need working copies use `repositoryQuery`, which requests `x-fleetfrog-view: batched`. The hub sends up to 500 working copies per message. The dashboard applies the whole update at once. Older dashboards still receive each update in one message. The dashboard keeps that stream live for 30 seconds after you leave the page so you can return without downloading it again.

A page on screen listens for [`ChangeNotices`](../../apps/hub/src/dashboard/changeNotices.ts), which name the topics that changed and nothing else. It then loads the queries on screen that list a topic in their `reactivityKeys`. Notices about personal data go only to that account's pages. Changes to shared settings can notify everyone. Queries also reload every five minutes in case a notice is missed, or after 30 seconds when a read failed.

When a request changes something that a page shows, annotate its RPC with `Changes`. For a change that doesn't come from an RPC, call `publish` through `sql.afterCommit`, so that no page loads the old data.

## The hub and the agent

The agent opens the connection, so machines don't need an open port. The hub asks for named actions, never commands. The agent checks each one against the machine's own policy and records it in a log that the hub can't change. The hub supplies the name in that log.

Only the machine can enable management. Without it the agent refuses all permission and folder changes from the hub. With it, a compromised hub can grant itself all the other permissions, including destructive actions. The machine alone can add transfer folders. The hub reads folder lists on demand and stores only the last reported permission names for offline display.

The agent checks the revision under the policy lock before applying a change. A stale request fails. The CLI and the dashboard write the same policy and the last successful change takes effect. The hub sends requests only to connected agents that advertise support, after a signed-in admin acts or approves a client's request.

An agent stops when the hub ends its command stream with `Unauthorised`, for example after someone removes the machine or pairs it again. If the connection itself is refused, it only tries again. So the hub gives an agent it doesn't know that answer, on a short-lived connection that accepts only small messages. When PostgreSQL is down, the hub must say it's unavailable, not that the agent isn't allowed.

An agent reports its machine's readings once a minute, and the hub stores them. While a page that shows them is open and visible, the hub asks every agent for live readings every two seconds, through the same `Configure` command that sets its other timers. [`liveUsage.ts`](../../apps/hub/src/machines/liveUsage.ts) keeps those in memory only and sends each page the ones that changed, at most once a second. They aren't stored and never reach the fleet feed.

While a dashboard is on screen, the hub asks for Git status at the pace set for that in **Settings › Scanning**, which is every 10 seconds unless someone changed it. The agent checks the copies that changed in the last hour and the quiet ones on separate timers, so a slow read of the quiet ones doesn't hold up the rest. Each timer aims to keep Git near 5% of one core, and stretches a shorter pace to as much as 30 seconds when a check costs more. It always runs `git status`, but reuses a repository's branches, worktrees, stashes and detached commits while [the files that hold them](../../apps/agent/src/git/fingerprint.rs) are unchanged. `Configure` also says whether a dashboard is on screen, and only then does the agent look for new clones and worktrees between its scheduled searches, on a third timer. Agents from before 1.2 don't limit their own cost, so the hub never asks them more often than every 30 seconds.

A read from a network drive can wait forever when its server goes away. The agent runs on one thread, so it reads repositories through [`ask`](../../apps/agent/src/silent_drives.rs), which runs the read on another thread and gives up after 10 seconds without progress. It then leaves that folder or repository out of its checks until the read ends, and the hub keeps what it last knew. The agent keeps the mount points of known checkouts and repository folders in its configuration directory. If a mount disappears or a read stalls, the agent reports the affected paths as unavailable alongside the changes it could read. A full list would remove the rest from an older hub. A change to a mount triggers discovery so the agent checks what is there before using it again. Git gets its folder with `-C`, since starting a program in a folder also waits for the drive.

An agent whose machine is signed in to the GitHub CLI asks GitHub about github.com repositories with a copy outside FleetFrog's archive at the pace in **Settings › Scanning**. While a dashboard is on screen, it also asks about the repositories that changed in the last hour, [every two minutes or less often](../../apps/agent/src/github.rs) when there are many. Every machine and tool signed in to the same GitHub account shares one limit of 5,000 requests an hour, so the agent aims to add no more than about 360, and adds none once less than a fifth of the limit is left. These requests run outside the Git checks, so a slow answer doesn't hold them up.

Every 10 minutes the agent looks for each coding agent's program and [reads its version from the files its installer left](../../apps/agent/src/coding_agents/programs.rs). For Grok's npm launcher it checks for the bundled program first, then `$GROK_HOME/bin/grok` (normally `~/.grok/bin/grok`). Some installers leave no version, and Grok's installers number the same build differently. The agent then runs the program with `--version` in an empty temporary home, because several of them write logs or clear caches in the real one, and asks again only once the program changes. It never runs scripts or Kimi Code, which could install something. Installed programs belong to the machine, not to a person's sessions, so anyone who can see the machine sees them.

On a Mac, the menu bar runs as [a separate app](../../apps/agent/src/menu_bar/supervisor.rs), so its windows, drawing and any crash stay out of the agent. It closes once the icon is hidden and notifications are off. macOS only lets an app send notifications, so the menu bar is `FleetFrog.app`, which holds a copy of the agent's binary. A released agent [downloads the signed app](../../apps/agent/src/menu_bar/application.rs) from its own version's release, and checks it as it checks an update. An agent built from source, or a named instance, writes the app itself and signs it on the Mac. Either way the app is in the agent's config folder and is replaced after each update. The copy has its own build ID, because macOS can use that ID to decide which program may reach the local network. The agent [opens it](../../apps/agent/src/menu_bar/launch.rs) as macOS opens any app, which keeps it out of the background limits the agent runs under, and they talk over a socket. The agent sends it everything to draw as JSON lines and gets clicks back the same way. Only the agent reads from the hub and saves the settings. The hub learns whether the icon shows from the agent's capabilities.

The agent can also [run from `FleetFrog.app` itself](../../apps/agent/src/installed_app.rs), which then holds the agent, the menu bar and the commands in one program. It works out from its own path whether it does. An app downloads `FleetFrog.zip` to update, tries the new version beside the installed one, then swaps the two apps in one step. If the app is missing for a minute, the agent removes its launch agent and stops. Releases don't publish this app yet.

This app connects to its agent through [`app.sock`](../../apps/agent/src/menu_bar/agent_socket.rs) in the agent's config folder, whether the agent or a person opened it. The agent accepts one app at a time, and only the app it runs from at the same version, so a second copy or an earlier version quits. If the agent stops, the app tries to reconnect for 10 seconds, which covers a restart, then quits. An app a person opened, or one with its Settings window open, stays and shows that the agent isn't running. The agent gives an open app 2 seconds to reconnect before it opens one.

Opening this app shows its [Settings window](../../apps/agent/src/app_settings/mod.rs), except when the agent opens it. The views are SwiftUI, which `build.rs` compiles into the agent's binary. The window works the same with the agent stopped, because it reads and saves the files the commands use. It asks for the current settings every second, passes each choice back as JSON and tells the agent to read the menu bar settings again after changing them. The agent ignores permission changes sent over its socket.

Its Files pane links machines and chooses transfer folders. Rust gives the window a linking code only in the reply to showing, or creating, one. The names of linked machines come from the hub: each agent reports a [fingerprint of its linking code's public key](../../apps/agent/src/transfer/identity.rs), the hub saves it with the machine, and `ReadMenuBar` returns the names of the others with the same one. The window tells the agent when it shows the list, because a hidden menu bar never reads from the hub.

On macOS, [the service definition](../../apps/agent/src/service.rs) lives in `~/Library/LaunchAgents` by default. Turning off **Start at login** moves it to the instance's default settings folder under `~/.config`. The running agent stays up until logout. Opening FleetFrog loads the service again. Both paths depend only on the home folder and instance name so Finder and the terminal can find the same service.

If you go back to 1.6 with **Start at login** off, run `fleetfrog agent install` to restore the service. This turns login startup back on.

People update the hub first, so it must keep reading what every agent since 1.0 sends.

### How the agent is built

The agent has three parts, so a build for another system can start small and add features later.

| Part             | What it does                                                                                               | Where                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core             | Pairs, stays connected and reports the machine's readings. Every build has it                              | [`connection.rs`](../../apps/agent/src/connection.rs), [`core_protocol.rs`](../../apps/agent/src/core_protocol.rs), [`pairing.rs`](../../apps/agent/src/pairing.rs) and [`usage.rs`](../../apps/agent/src/usage.rs) |
| System functions | Ask the operating system for something the core needs, such as a private file, the disks or the CPU's load | `files`, `disks` and `machine`, with the Windows version of each in its own `windows.rs`. Short readings, such as [`cpu_usage.rs`](../../apps/agent/src/cpu_usage.rs), keep every system's version in one file      |
| Features         | Everything else, such as repositories, sessions and updates                                                | [`features.rs`](../../apps/agent/src/features.rs) starts them and handles the hub's commands. Windows uses [`features/windows.rs`](../../apps/agent/src/features/windows.rs) in its place                           |

The core calls only what both `features` files offer, and never names a feature. [`main.rs`](../../apps/agent/src/main.rs) lists the modules that each system compiles. Windows has the core, and updates as its only feature.

To bring a feature to Windows:

1. Move the feature's modules out of the `unix` list in `main.rs`, and its crates out of the `cfg(unix)` dependencies in `Cargo.toml`. The compiler then names each system call that needs a Windows version.
2. Start the feature and handle its commands in `features/windows.rs`.
3. Add the feature to `supports` in [`machine/windows.rs`](../../apps/agent/src/machine/windows.rs) and its abilities to `capabilities`. The hub and dashboard then offer it for that machine without a change.
4. If the feature needs a permission, let `agent pair` and the other commands in [`commands/windows.rs`](../../apps/agent/src/commands/windows.rs) set it.

On Windows, `agent install` sets up [a service](../../apps/agent/src/windows_service/setup.rs) that runs `agent service` under an account of its own, `NT SERVICE\FleetFrogAgent`, with no administrator rights. Services can't draw on anyone's screen. The program, the pairing and the log are in `C:\Program Files\FleetFrog`. In that folder the service can write only to `log`, and only administrators and the updater can change the program. Ordinary users can read the log but not the pairing.

The hub can replace its ML-DSA certificate, so the service has to save the fingerprint of the new one. `agent install` copies the fingerprint from pairing into `settings`, where the service can only read it. The service saves later ones to `log\hub-certificate.json` and uses that file first. The updater can read it but not change it.

Only `agent install` and `agent uninstall` ask for approval. They start the same program again as an administrator and learn the result from [its exit code](../../apps/agent/src/windows_service/setup.rs). The service writes whether the hub accepted it to `log\connection`, which `agent status` reads.

The frog near the clock is [a separate program](../../apps/agent/src/windows_tray/tray.rs), `fleetfrog-tray.exe`, which `fleetfrog.exe` carries inside it and writes out when it is installed or updated. It is separate because the service can't draw and starting `fleetfrog.exe` would open a terminal. It runs as whoever is signed in, from the time they sign in, and the agent works the same without it. Every 3 seconds it asks Windows whether the service is running and reads `log\connection`. It puts itself back after Explorer restarts, starts again when its file is replaced, and closes once the service is removed, so nothing else needs to reach into people's sessions to control it. The Mac and Windows frogs share [their drawing](../../apps/agent/src/frog.rs).

[The updater](../../apps/agent/src/windows_updater/mod.rs) is a second service, `FleetFrogUpdater`, with its own account and no administrator rights. It runs only during an update and when the PC starts. The agent can start it and pass it a version number, and nothing else. The updater downloads that release into `C:\Program Files\FleetFrog`, where neither the agent nor ordinary users can write, and checks its signatures there. It refuses a version that isn't newer. It gives the running program [a second name](../../apps/agent/src/windows_updater/swap.rs), renames the new one over the first and starts the agent. That leaves a `fleetfrog.exe` to start even after a power cut. If Windows refuses, the updater renames the running program away first.

The updater keeps the previous version until the new one has stayed connected for two minutes. The agent [records that itself](../../apps/agent/src/features/windows.rs) once its heartbeats to the hub on one connection span them, so a new version that hangs can't pass. To tell a bad version from a missing hub, it [connects to the hub itself](../../apps/agent/src/windows_updater/trial.rs) without the machine's key. The previous version comes back if the new one stops, or if the hub answers the updater for ten minutes and the agent still can't stay connected. The updater ends a new agent that doesn't answer Windows' request to stop. Each agent [lets it do only that](../../apps/agent/src/windows_service/services.rs) to its process. While the hub doesn't answer, the updater waits. It doesn't start an update unless both the agent and the updater can reach the hub. If the PC restarts before the two minutes are up, the updater puts the previous version back when Windows starts.

A program started on Windows can open a window over a game, so [`clippy.toml`](../../apps/agent/clippy.toml) refuses `Command::new` in the Windows build. Start one with `CREATE_NO_WINDOW` from a single shared function, and allow the lint only there.

A system that this code can't be compiled for needs its own small agent, which sends the messages in [The smallest agent](#the-smallest-agent).

### What an agent supports

Some agents do less than others. An agent lists its features in `supports`, part of the machine details it sends when it pairs and connects: `repositories`, `sessions`, `containers`, `disk-use`, `files` and `updates`. An agent that leaves the list out has all six. A feature added later is off unless the agent names it.

The hub stores the list with the machine, so it also applies while the machine is offline. It never works out what an agent can do from its operating system. Ask [`agentFeature.ts`](../../packages/protocol/src/domain/agentFeature.ts), which also says which feature each permission belongs to. The dashboard leaves out pages, switches and permissions for a feature the agent doesn't have.

`supports` says what the program can do. A machine's permissions, which it sends in `capabilities` with each connection, say what its owner allows. FleetFrog offers a feature only when both say yes.

Repositories and sessions also have a switch for each machine in the dashboard. A machine uses the feature only when it's both chosen and supported, which [`machineFeatures.ts`](../../apps/hub/src/machines/machineFeatures.ts) works out. The hub keeps the choice while the agent doesn't support the feature.

### The smallest agent

An agent that only reports a machine's stats needs four messages. [A test](../../apps/hub/src/agents/agentServer.test.ts) runs one against the hub.

| Message       | How it's sent                     | What it needs                                                                                                              |
| ------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Pair`        | HTTP `POST /pair`, once           | The pairing code, the machine's details with `supports: []`, and no `suggestedRoots`. The answer holds the machine's token |
| `Connect`     | WebSocket `/agent`, each time     | The machine's details, and `capabilities` with no `allowedTiers`, `policyReadable: true` and `updatesItself: false`        |
| `Heartbeat`   | The same socket, every 15 seconds | Nothing                                                                                                                    |
| `ReportUsage` | The same socket, every minute     | The share of CPU used, memory used, disks and the time. CPU and memory can be `null`, and the load average can be left out |

`Connect` stays open and carries the hub's commands. This agent only has to read `Configure`, and can ignore everything in it. It can also send `ReportLiveUsage` when `Configure` asks for live readings, if its capabilities include `reportsLiveUsage`.

### Approving a machine in the browser

`fleetfrog agent pair <hub-address>` gets its pairing code from the browser instead of from someone pasting it. [`pairing/browser.rs`](../../apps/agent/src/pairing/browser.rs) holds the agent's side as calls that a Mac app can use too.

1. The agent asks `GET /pair/browser` whether the hub can do this. It listens on a free port on `127.0.0.1` and opens `/fleet/connect` with the machine's name, that port, a random `state` and the hash of a secret it keeps. On Windows it adds the platform, so the page doesn't ask about repos and sessions, which a PC can't send.
2. An admin approves the request. The dashboard calls `ApproveMachine`, which returns a code that works once, for a minute, and only with that secret. Connected clients can't call it. It also returns the machine's ID, chosen before a new machine pairs, so the page knows which one to wait for.
3. The page sends the browser to `127.0.0.1` with the code, its `state` and the hub's address. The link can choose only the port, so the code never leaves the computer the browser is on. The agent ignores an answer with another `state` or from another hub.
4. The agent sends the code and its secret to `POST /pair/browser`, gets an ordinary pairing code back, and pairs with it.

The hub keeps approvals in memory, so restarting it cancels them.

## Saves and sessions

An agent often doesn't know its own session ID. When it saves a problem or a Library item, the hub's reply includes a receipt. FleetFrog later finds that receipt in the collected session, and links the two. If two unrelated sessions hold the same receipt, it doesn't link either. Without a receipt, it looks for [the text the agent wrote](sessions.md#what-a-session-saved).

## The Library

The Library is one tree of folders and files, in `library_items`. Each file has versions, and each project has a folder of its own. A folder that's **kept together**, such as a website, also has versions: each one lists every file in the folder and the version of it that was there. Saving, moving, renaming or deleting something inside adds a version to that folder. Putting its newest version in the Trash puts its files back as the version before listed them, and saves that as a new version. A file that has since moved to another folder stays there, and a copy comes back.

Every change goes through `writeChange` in [`apps/hub/src/library`](../../apps/hub/src/library). It writes the items, their versions and the folder's list in one transaction, along with what each item was before, which is what undo reads. Undo is refused once a later change has touched the same items, unless that change has been undone or only pinned them. An undo never puts anything into another project, even one it was in before, because people there would see what has happened to it since. It refuses the whole change and says where the item was, so the dashboard can offer an ordinary move, which names the clients that gain access. Reads go through `openLibrary`, which returns the folders and items this person or client can open. It also works out which of them are archived or in the Trash because a folder above them is.

Only leaving the Trash after 30 days, or deleting for good, removes a version or a folder's list. When a folder's version goes, the older file versions that only it listed go too. So does a file that a save or restore of that folder left out, once nothing else needs it. `left_out_of` in `library_items` records that folder. A client limited to some projects sees a file in a folder's old save if it can open the file now, or if that same folder left it out. It never sees a version that's in the Trash. `filesIn` in `openLibrary.ts` decides this for every read. It reads the note on a save only while it can open something that save made. A file someone put in the Trash themselves stays for its own 30 days.

FleetFrog 1.6's calls work on the same tree. To them, a file or a kept-together folder is an item, and the folders between it and its project are one folder name with slashes.

PostgreSQL also holds checksums. The bytes go in a folder for each save, under the files' own names, and versions with the same bytes can share a stored file. A file with the installation's ID sits in that folder, and the hub checks it before every write. If a NAS goes offline, the hub refuses to save instead of writing to the empty mount point.

Saved files can contain code from anyone. The hub serves them with headers that sandbox them, so they can't act as the person signed in.

A web page opens in a sandboxed frame. The browser sends no cookies from there, so the page and its files load from a signed address that covers one version of a kept-together folder, or of a single file. The hub checks who asked, and that the folder is still kept together, on every request. It lasts an hour in the dashboard, and in a chat as long as the address of the item's files. The page's policy lets it load only from that address, and the dashboard's policy stops the frame moving anywhere else. In a chat, scripts never run, because FleetFrog doesn't control the page around the frame.

In a chat, the MCP App is a small script that loads the viewer from the hub. The address of the item's files travels in `_meta`, which the client gives to the page and not to the agent.

## Backups and upgrades

`fleetfrog-hub backup` writes both schemas, the Library's files and the certificate to one archive. A restore replaces the database in one transaction, then puts the files in place. Scheduled backups upload the same archive to a bucket in parts, and complete the upload only after `tar` has finished. The hub then checks the uploaded backup.

Encrypted backups use the [age](https://age-encryption.org) format. The database holds only the public half of the key, which is all the hub needs to encrypt. The secret half is in `backup-key` in the data folder, and never in the database, because every backup includes the database.

Before new migrations run, the hub asks PostgreSQL to clone the database. Once the hub is serving requests, it dumps the clone to its data folder and drops the clone. A restart or `fleetfrog-hub undo-upgrade` finishes an interrupted dump. If PostgreSQL can't clone the database or the previous hub needs a finished dump to undo the upgrade, the hub writes the dump before migrating. The hub refuses to start on a database that a newer version has changed.

When you merge `main` into a branch, Git keeps both lists in `migrations.ts` without a conflict. Give each of your migrations its own number, higher than every one on `main`, in its file name, its test and `migrations.ts`.

## Conventions

- **Names.** A project is something a person created. A repository is something an agent found.
- **Files.** A file is named after its main export. Test support is named `test<Thing>.ts`.
- **Failures.** A store keeps `SqlError` and `SchemaError` in its types. Each RPC handler or HTTP route turns them into an error that its client can act on, and logs the cause first.
- **APIs.** An API is an RPC group with schemas. Handlers decode, call a service and map errors.
- **Domain.** One command for each intent, and past-tense events that say what changed.
- **Dashboard.** Effect UI only, with one component for each concern.
- **Features.** A feature that ships is always on. There are no build-time flags.
- **Integrations.** Use only interfaces that the other tool supports. Never read its database or private files. The [session logs](session-formats.md) that coding agents write are the exception.
- **Tests.** Test through the interface that callers use, against a real PostgreSQL.
