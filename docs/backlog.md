# Backlog

Ideas for after phase 2. They're captured, not planned: an entry doesn't mean it will be built, or built as described.

The [v1 design](design/v1.md) records the decisions about the agent, hub and dashboard, and what we still need to learn about hosting.

## Repositories and discovery

- **Correcting repository matches.** Merge or split repositories when matching by normalised remote or root commit gets it wrong.
- **Shared layouts.** Define predictable relative paths such as `~/Projects/shop/api`, which machines should have each repository and which checkout is primary. Extra clones and tool-managed worktrees are tracked where they are. Phase 2's clone destination rule is a first step.
- **Filesystem watchers.** React to changes instead of polling, if polling proves too slow.
- **Cloning new repositories.** Clone a repository that no machine has yet from GitHub, onto every machine.
- **More pull requests.** The GitHub reader checks only the 100 most recent open pull requests per repository.
- **GitHub read by the hub.** An optional read-only token on the hub, entered in Settings and never sent to the dashboard, so the hub queries GitHub once per repository in batched GraphQL requests instead of every agent querying each repository it has. It would list every open pull request, not only those from branches checked out somewhere, and stay current while machines sleep. Agents keep reporting the commit each checkout has fetched, and keep reading any repository the hub's token can't.
- **SCP-like remotes with an absolute path.** `git@nas:/srv/git/shop.git` is a valid remote, but the agent identifies such a repository by its first commit, and `locate` refuses the address. `ssh://git@nas/srv/git/shop.git` works. Accepting the SCP form changes the key of repositories already recorded, so their links and sessions need a migration.

## Repos page

- **Choosing machine columns.** Hide or reorder machines on the Repos page, for fleets too wide to show every column.
- **Status-only cells.** A denser grid whose cells show only the state symbols, without branch names, to fit many machines.
- **Repository list view.** An alternative to the grid: one row per repository with a status dot for each machine, beside a detail pane. It was prototyped against the grid on 26/09/2026 and set aside while fleets are small.
- **Working tree outline, next steps.** The repository panel's outline leaves these for later: selecting several working trees or branches with a sticky bar of bulk actions, keyboard shortcuts for moving through rows and acting on them, the most common actions on each row on hover, undo toasts instead of confirmations for actions the Trash can reverse, pulling every working tree of a repository on a machine (it needs a new action scope), a full-width view for repositories with many worktrees, and one section heading style across the side panels, since the repository and fleet panels still use the older card headings.

## Projects

- **Choosing which services show first.** A project's overview shows up to five services, or the first four and a link to the rest, in the order they were added. If the four aren't the ones people open, let them reorder services in **Resources**.

## Git actions

- **Worktree refs.** Before removing a worktree, preserve commits reachable only through its `refs/worktree/*` refs so the owner can recover them from Trash.
- **Late batch failures.** A refusal that arrives after its dialog closes has nowhere to appear. Give people a way to see those failures without having to keep the dialog open. The same holds for a save that finishes after its page closes: `Hub.write` only logs the result.
- **Automatic pull.** Pull the default branch periodically only when the working tree is clean.
- **Scheduled fetching.** An opt-in setting. Phase 2 leaves it out because it runs network operations with the user's credentials without being asked.
- **Fast-forwarding other branches.** Pull updates only checked-out branches. Branches not checked out anywhere could be fast-forwarded too.
- **Open in editor.** Open a checkout in VS Code, Cursor or Zed. Dropped from phase 2 because links open on the viewing device and Remote-SSH needs an SSH host for each machine.

## Fleet

- **Opening a dashboard on a very large fleet.** After it opens, a dashboard receives only what changed, but it starts with every machine and working copy. That's 1.7 MB for four machines with 50 working copies each, which show after about 1.4 seconds, and 42 MB for 100, which take the hub about 2 seconds to encode. Most of it is the branch list of each working copy, so sending those separately, or on request, would shrink it most. Effect's schema compiler (`effect/schema/SchemaJITCompiler`, still unstable) cut the encoding and decoding by a third to a half when tried.
- **Agents at work.** Show how many coding agents are running or waiting for an answer on each machine. Agents don't report their processes yet.
- **What fills a disk.** Break a machine's disk use down by projects, containers, caches and trash. Agents report only the totals.
- **Attached drives on a Mac.** The agent reports only a Mac's startup disk. Telling an external drive from a Time Machine volume, a disk image or another volume that shares the same space needs `diskutil` for each volume, which is slow to run every minute.
- **LVM thin pools.** The agent reports filesystems and ZFS pools. A thin pool that holds only virtual machines, such as `local-lvm` on Proxmox, isn't mounted, and reading its free space needs root.
- **Sandboxes.** List cloud sandboxes, such as boat.dev instances, in a condensed section of their own with their cost.
- **Recent activity on a machine.** Show a machine's latest actions and agent sessions on its page, linked to the audit log filtered by machine.
- **Hardware model on Linux.** Linux agents don't report the model, so FleetFrog picks a picture from the kind of machine. Reading it from DMI would pick a closer one.
- **An agent that macOS keeps off the local network.** Until someone allows it on the Mac's screen, the agent logs `No route to host` and the machine stays offline. `fleetfrog pair` and `fleetfrog status` could recognise that and say what to do.
- **Machines without checkouts.** Add servers that only need monitoring, without giving their agent any Git access.

## Shared dashboard parts

- **One searchable checklist.** `GroupEditor`, the repository `GroupDialog`, `RepositoryPicker` and `ProjectsFromRepositories` each have their own search box, Enter handling, scrolling list and "nothing matches" text. Move them to one view in `ui/`. Keep the two group editors' saves apart, because repository groups merge into a layout with a revision.
- **Overview pages that repeat each other.** Sessions and the Library each handle search, filters, menus and showing more with the same messages, and so do Fleet and Projects. Move what each pair shares to `features/overview/`, which already holds their toolbar and sections. Leave a pair alone if the shared version needs more types than the code it saves.
- **A saved value before the fleet reports it.** The archive folder, repository folders, a machine's group and icon, cleanup and polling each keep a copy of a saved value and work out from later updates whether the hub has caught up. Effect UI's `optimistic` does the same for project problems. Start with `Polling.ts`, and leave `RepositoryFolders` until last, because its test for a delayed update covers the hardest case.

## Dashboard writes

- **Patch the remaining settings.** Preferences, polling and cleanup settings send only what changed. OpenID Connect settings (`SetOidcSettings`) and a machine's discovery roots (`SetDiscoveryRoots`) still send the whole record, so when two people edit the same record at once, the later save silently undoes the earlier one. Fleet, Projects, Sessions and Usage preferences are each saved as one view, so the same can happen to two changes inside one view.
- **One save for a project edit.** The project editor renames a project, then sets its icon and group in a second request. A reload between the two loses the icon and group. The dialog warns when the second request fails. A single request could apply both on the hub.

## Tidying with Jev

[Jev](https://typesafe.ai/) from TypeSafe AI answers typed questions about a given state with a choice and a calibrated confidence. It would run on the hub, which holds the single API key. One rule applies to every use: Jev can add caution or suggest actions, but it never removes a check. The agent's Git checks still decide whether an action is safe, because commit messages, branch names and file names come from repositories and could be written to steer the model. Requests send repository names, paths, branch names and commit subjects to TypeSafe, never file contents or environment values.

- **Tidy-up screen.** A dedicated screen listing proposed actions for repositories (delete, archive or leave) and for branches (delete or keep), already filled in from Jev's answers and ordered by its confidence. Each proposal shows the facts it rests on, such as the last commit, whether the remote is reachable and any work found only on that machine. Nothing runs until the user reviews the list and confirms it, and the agent still refuses anything its own checks don't allow.
- **Classifying ignored files.** Before a delete, decide whether each ignored file or folder that isn't a known cache, such as `data/`, `local.db` or `.cache-old`, can be rebuilt or should be kept. Anything Jev isn't confident about is shown as work that would be lost.
- **Branch triage.** Sort branches whose commits exist only on one machine, recognising names like `wip-test` or `scratch`, so likely throwaway branches are easier to review.
- **Automatic permission mode.** Decide whether to allow an action without asking, like the automatic modes in AI coding agents. It matters once FleetFrog runs actions nobody clicked, such as automatic pulls or scheduled tidying.

## Agents and MCP

- **Client ID metadata documents.** MCP clients introduce themselves to the hub through dynamic client registration, which the 2026-07-28 MCP specification deprecates in favour of these documents. Supporting them means the hub fetches an address that a stranger supplied, so it needs limits on where the hub can connect. Every client checked in December 2026 still supports registration.
- **Described results for the other MCP tools.** `list`, `locate`, `read`, the four history tools and the two that show a Library item declare what they return. The rest don't, because their results are mostly read by the agent or shown to a person. Add them with `typedOperation` when a program needs to chain them, starting with the edit receipts and `library-search`. Some clients put these descriptions in the agent's context, so measure what each adds.
- **Expiring access for signed-in clients.** A signed-in client holds one access token that lasts until someone revokes it. Short-lived tokens with a refresh token would limit how long a stolen one works.
- **Clients that return to a custom link.** Some desktop clients finish signing in at an address such as `example-app://callback`. The hub accepts only HTTPS addresses and apps on the same device.
- **When a client was last used.** Settings › Clients shows when a client signed in, not when it last connected.
- **Shorter answers about a project's copies.** `read` lists every copy of a project's repositories, including each worktree. A project with dozens of worktrees, as coding agents make, gets a long answer that fills an agent's context. Give the main copies and a count of the worktrees, and list them on request.

## Archive and trash

- **Hiding repositories.** A hub-side flag that hides a repository from the Repos page without touching any machine.
- **Archives on another disk.** Moving a checkout to an Archive folder on another filesystem needs a copy, a check and then removal of the original, instead of a rename.
- **Archives off the machine.** Move an archived checkout to TrueNAS as a tarball and a `git bundle`, stored once for the whole fleet. It needs file transfer, like the `files` tier.
- **Preserving on GitHub.** Push every branch of a checkout whose remote is gone to a new private repository, so it can be cloned again.
- **Emptying the trash automatically.** Purge trashed checkouts after a set time, such as 30 days.
- **Trash on another disk.** The trash lives in the home directory, so moving a checkout on another disk to the trash fails. A trash folder on each disk would need its own records.
- **Destinations below a linked folder.** When a repository folder is a symbolic link, the dashboard compares its configured path with the real path Git reports. The archive dialog shows a destination without the group folder, and the Archive page can show the wrong place to unarchive to. The agent moves the checkout to the right place and the result shows where. To preview it too, the agent would report each folder's real path.
- **Trash items with no files left.** If the agent stops after deleting an item's last file but before its record, the item stays in the Trash and can't be deleted. Let the agent remove the record.

## Agent capabilities

Agents have the `git`, `cleanup`, `update` and `sessions` tiers.

- **`scripts` tier.** Install dependencies and run repository scripts, tests and dev servers. Commands come from the repository, such as `package.json` scripts, never from the hub.
- **`files` tier.** Detect missing environment files and required keys, allowing deliberate differences between machines. Later, transfer selected environment and config files on request. Routine reports carry key names only, never values.
- **`machine` tier.** Install and update tooling such as Cursor, Codex, Claude, Node.js, pnpm and Rust through agent recipes with pinned sources and verified checksums. The hub states the outcome it wants. Eventually, provision a new machine from scratch.
- **Signed high-risk actions.** Machine-tier actions are signed with a passkey on the user's device and checked against a key pinned at pairing, so a compromised hub can't run them.
- **End-to-end encrypted file sync.** Agents encrypt synced secrets for each other, so the hub relays values it can't read.

## Security

- **Provider access after reactivation.** If one admin changes the OpenID Connect provider or its groups and reactivates it, another admin's old provider link still counts as a way to sign in. That admin can turn off passwords and lose access. The admin who reactivated the provider can restore password sign-in. Check that the acting admin has signed in through the provider since the change before relying on that link.
- **Linking a provider to an existing account.** Someone whose address at the OpenID Connect provider differs from the one on their account gets a second, empty account when they first sign in through it. Let them link the provider from their existing account.
- **DNS rebinding.** With `FLEETFROG_AUTH_MODE=none`, the dashboard socket's `Origin` check doesn't stop DNS rebinding. A `Host` allowlist would.
- **Trusted-header sign-in.** Behind a proxy that signs people in, such as Pangolin or Authentik's proxy outpost, the hub could read the user from a header such as `Remote-User`, giving roles and audit log attribution without a second sign-in. It's safe only when the hub can't be reached except through the proxy. Tailscale sign-in does this for Tailscale Serve, trusting its headers only on the hub's dashboard socket.
- **Clones checked locally.** Discovery folders and clone URLs come from the hub, so a compromised hub could clone any HTTPS or SSH repository into any non-hidden folder. Writable folders and allowed hosts kept in the agent's local policy would close that.
- **Turning on a saved provider as one operation.** The "Save and sign in with" button saves the OpenID Connect provider over the dashboard socket, then starts sign-in with `POST /auth/oidc/activate`. Leaving the page between the two leaves the provider saved and sign-in off. One hub operation that does both for the viewer who submitted it would close the gap.
- **Permissions in the dashboard.** Only a command run on the machine changes what the hub may ask for, so turning on Git actions means opening a terminal there. Find out whether the dashboard could show and change a machine's tiers safely. Whoever controls the hub could then grant themselves every tier, so compare allowing changes only from the machine, letting the dashboard turn tiers off but not on, and asking the machine's owner to approve a request on the machine.
- **Permissions review.** Review the four tiers, what each covers and their defaults as one system. Every tier is allowed on a newly paired machine, which keeps setup easy. `cleanup` lets the hub delete checkouts and branches, and `update` lets it replace the agent, so check that the warnings, the trash and the audit log make those defaults safe. Existing machines keep their recorded policy.
- **Addresses from a proxy.** The hub takes a visitor's address from `X-Forwarded-For`, whoever sends it, so someone who reaches port 7420 directly can avoid the limit on wrong passwords for each address. The limit for each email address still applies. Accept the header only from a proxy the owner has named.
- **Pairing without an admin.** Only admins can pair a machine, and its sessions belong to the admin who created the code. Let people pair their own, so their sessions belong to them.

## Sessions

- **Problems nobody reported.** Spot commands that fail the same way in several sessions and suggest them as [problems](design/outcomes.md#problems).
- **Problems across projects.** One list of the most reported problems in every project, and problems that belong to no project, such as a tool that misbehaves everywhere.
- **Merge two problems.** Two agents can report the same problem in different words. Merging them would keep both counts, where deleting one loses its reports.
- **Patterns across sessions.** Which tools fail most, which skills are used and what a merged pull request cost. Sessions don't record their branch, so linking them to pull requests needs that first.
- **Long waits in a timeline.** A prompt with an hour-long command, or a subagent that outlives it, leaves every other bar too thin to compare. Shorten long stretches where only one step runs, or let someone zoom in on part of the prompt.
- **Paging through a long timeline.** Each page of `history-timeline` works out the whole session again, because the total and the order by cost need every prompt. A page took about half a second for a made-up session of 750 prompts. Read only the prompts on the page when they're listed by time, if agents often page through sessions that long.
- **Searching for a word that only older sessions have.** When a word has at least 1,000 matches, a search reads the newest 500 sessions in full before it looks further back. In made-up data whose newest sessions held 2,000 events each, that took 7 to 10 seconds, close to the search's 10 second limit. Read fewer sessions first if a real search times out.
- **Nesting in the Sessions view.** The view lists the sessions a session started directly, and a count links to the ones each of those started. Open them in place instead, on the same time scale, so someone can see a whole family at once.
- **Waits inside a started session.** In the Sessions view, a started session's bar runs from its start to its last activity, so one that was continued the next day looks busy all night. Show when each one was working, as the session's own row does.
- **OpenTelemetry.** Claude Code and Codex can export retries, approval waits and time to first response, but only after a settings change on each machine. Rely on the files agents already write, and accept telemetry only from people who already run it.
- **Asking about sessions when pairing.** Agents collect every Codex and Claude Code session by default. `fleetfrog pair` could ask first, so someone can keep a machine's sessions out before anything is sent.
- **Leaving folders out.** Keep sessions from chosen folders or repositories on the machine. Today the choice covers a whole tool on a machine.
- **Home folder of a session.** Show or filter by the agent home folder a session came from, such as `~/.codex` or `~/.codex-t3`, to tell sessions from different apps apart when each app has its own `CODEX_HOME`. The agent knows the folder but doesn't send it. It isn't clear yet whether this is needed.
- **Standalone Grok Build sessions.** Read standalone Grok Build sessions under `~/.grok/sessions`, which aren't collected now. There were no real standalone sessions to check the layout against. The agent reads Grok's plan limit only on a machine with a collected Grok Build session from the last week, so this would also show the limit for someone who uses Grok only in a terminal.
- **Codex's record of each request.** Codex 0.178 and later writes a `token_usage_record` for each request, with its response ID and model. The agent sends only `token_count` events, so the hub recognises a copied response by its turn and running total. The response ID would identify one directly, and the model would name each response the running total skipped.
- **Titles the agents save themselves.** Codex, Claude Code and DeepSeek Harness save a title for some of their sessions, but FleetFrog's agent doesn't collect it. The hub could prefer it to the opening of the first request.
- **Sessions run in scratch folders.** An agent that tests something with `claude -p` or `codex exec` often runs it in a temporary folder that has no Git remote and isn't linked to a project, so the session has no project. FleetFrog doesn't know which session started it either. Until then, linking the scratch folder to the project as a working folder fixes past and later sessions. Claude Code's own scratchpad folders contain the ID of the session they belong to, so a session run inside one could take that session's project.
- **Copies of a Codex conversation.** FleetFrog shows [copies of a Claude conversation](design/history.md#copies-of-a-conversation) as one session, but Codex gives a fork new times, so its copies stay separate. They look rare: of about 9,500 main Codex sessions checked, one was a full copy of another. Matching them needs the responses they share, which the usage counter already identifies.
- **Steps inside a prompt for agents.** `history-timeline` stops at each prompt, while a session's Timeline also shows the calls inside one. Let an agent ask for one prompt's steps, with their names, durations and usage, if finding the costly prompt isn't enough to explain it.
- **Prompts an agent wrote.** A session's page labels every prompt You, including one another agent sent through an app. Name the agent or app instead.
- **Edits as a diff.** A session shows an edit's old and new text as two fields. Show them as one diff instead, with the lines that changed marked.
- **Slash commands as prompts.** A prompt that is only a slash command, such as `/review the import`, counts as setup, so it's missing from the list of prompts and from the session's title. Counting it changes the number of prompts stored for each session, so existing sessions need describing again.
- **Long tool calls as fields.** A tool call's input shows as named fields only when it fits in one window of 8,192 characters. A longer one, such as writing a large file, shows as the JSON the agent recorded. Read the unfinished JSON instead, so its fields show as they load.
- **Copying each step's text.** Only a prompt and the last reply of a turn have a Copy button. The notes an agent writes between tool calls copy as the browser shows them, without their Markdown.
- **Claude's limit resets.** Usage shows the limit resets available on a Codex account, but not those on a Claude account. Claude Code 2.1.356 leaves them out of its `get_usage` reply and of `/usage`, and Agent SDK 0.3.356 has no type for them. Add them once either reports how many are available and when each expires. FleetFrog shouldn't ask Anthropic's servers itself, because the agent never uses a program's sign-in.
- **Pace for agents.** `plan-limits` gives agents each limit's length, reset time and percentage used, but not whether it's likely to run out first, as Usage shows. Add the time it may run out, so an agent choosing a tool doesn't have to work it out.
- **Pace for Grok's monthly limit.** Usage shows no pace for it, because the agent sends no length for a month. Send when the period started if `grok usage` reports it.
- **Setting a missing price.** Usage prices only the models listed in the hub's `prices.ts`. Let an admin add a price for another model, such as one from a private deployment.
- **Cost by repository in Usage.** Usage breaks cost down by project, model, agent, machine and day. Add repositories, so someone can see what each one cost, including work outside a project.
- **A move in the audit log.** Moving a session to another project can let a client limited to that project read it, but the audit log doesn't record the move. Record it, as deleting a session is.

## Library

- **A storage limit for each person.** Every account can save to the Library, and only free disk space limits how much. Let an admin set how much each person can use.
- **Try again after half a load in Safari.** The page a chat keeps can load the viewer again, but Safari remembers a failed file that the viewer imports. If the connection drops partway through the first load, Try again does nothing until the conversation is opened again. Building the chat viewer separately from the dashboard, so its start-up code is one file, would fix it, including in chats that already exist.
- **Download a version as one file.** Zip every file in a version, for someone who wants a gallery or a website without opening each file.
- **Link a result to an older version.** When someone adds a result on a project's page, the form lists each item's latest version only. Let them choose an earlier one, for a result checked before a newer version was saved. Agents can already link any version.
- **Automatic erasing in the audit log.** Erasing an item from the trash records who did it. The hub also erases items after 30 days in the trash and records nothing, so an item's last entry says only that it was moved to the trash.

## Integrations

Sources beyond the files agents write, to fill in what those files leave out. Look at them together, because each needs an account or a token, and the same answers about where credentials live, who can see the result and how it's matched to a session, project or machine.

- **Provider accounts.** Usage and billing from OpenAI, Anthropic, xAI and Fireworks, to compare the estimated cost with what was charged and to cover work done away from a paired machine. These report totals by day, key or model, so they can't all be tied to a session.
- **Older Grok Build usage.** Grok Build, which replaced Cursor, records each session's models and tokens on the machine only since October 2026. Anything earlier is in the Cursor account.
- **T3 Code.** Its own thread titles, through its MCP server or command line. Never its database. FleetFrog should read well without it, so any app's titles are an optional extra behind one small interface.
- **Jev.** Its API could label or summarise sessions, beside the uses under [Tidying with Jev](#tidying-with-jev).

## Networking and platforms

- **Project updates over the WebSocket.** Each visible tab on Projects, Sessions, the Library, Usage or a machine's Overview holds a streaming HTTP request, `WatchProjects`, beside its WebSocket. Browsers allow six HTTP/1.1 connections to one address, so with six dashboard windows visible at once over plain HTTP, the hub's pages stop loading in that browser. Move `WatchProjects` to the WebSocket, which that limit doesn't count.
- **Windows**, maybe.
- **Agents after logout on macOS.** launchd agents stop when the user logs out.

## Distribution

- **npm packages.** The agent through npm, as a wrapper package with one package per platform, and `@fleetfrog/protocol` built to JavaScript for other clients. The service must not run a binary from inside a Node.js installation, because nvm and similar tools remove it when Node.js changes.

- **An upgrade test with an earlier agent.** Tests check that the hub reads the messages recorded from earlier agents, but no test connects an earlier agent to the new hub. `pnpm test:compose:upgrade` could pair the last released agent, upgrade the hub, then check that the agent reconnects and updates. That would also catch a change to the connection, which comes from Effect's RPC, or to a command or reply that earlier agents can't read.

## Checks

- **A test that can deadlock.** `historyTracing.integration.test.ts` once failed with a PostgreSQL deadlock while other work kept the computer busy, then passed. Find which two transactions met, because the hub could do the same.
- **Reuse the Rust build between runs.** `Swatinem/rust-cache` saves an empty cache, so each job that builds the agent compiles every crate again. pnpm keeps the crates in `apps/agent/.pnpm`, inside the Cargo workspace, and the action leaves out anything it finds there. Try `cache-workspace-crates: "true"`. A pull request can only read caches saved by its own branch, its base branch or the default branch, so this helps most once CI runs on the branch that pull requests target.

## Demo mode

- **A public demo.** Host a demo hub at a public address, such as `demo.fleetfrog.dev`, for people to try. Demo mode signs every visitor in as the same admin, who can change settings, users and sign-in, so a shared demo would need those locked and each visitor given their own simulated fleet, or a reset on a timer.
- **Visual regression tests.** Compare `pnpm screenshots` output against committed images in CI, so an unintended change to the Repos page shows up in review. Demo mode makes the page deterministic for the first 90 seconds, until the simulated fleet starts changing.
- **The audit log in the screenshots.** The README and the website show Repos, Projects, Sessions and Usage. Capture the audit log for them too.

## Website

- **Cloudflare's `cf` CLI.** Cloudflare released `cf`, the successor to Wrangler, as an open beta in September 2026. Move the site to it with `cf migrate` once it leaves the beta and Workers Builds documents deploying and previewing with it. Until then, Cloudflare recommends keeping Wrangler for projects that haven't migrated, and Wrangler gets 18 months of maintenance after the beta ends.
