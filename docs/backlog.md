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

## Git actions

- **Worktree refs.** Before removing a worktree, preserve commits reachable only through its `refs/worktree/*` refs so the owner can recover them from Trash.
- **Late batch failures.** A refusal that arrives after its dialog closes has nowhere to appear. Give people a way to see those failures without having to keep the dialog open. The same holds for a save that finishes after its page closes: `Hub.write` only logs the result.
- **Automatic pull.** Pull the default branch periodically only when the working tree is clean.
- **Scheduled fetching.** An opt-in setting. Phase 2 leaves it out because it runs network operations with the user's credentials without being asked.
- **Fast-forwarding other branches.** Pull updates only checked-out branches. Branches not checked out anywhere could be fast-forwarded too.
- **Open in editor.** Open a checkout in VS Code, Cursor or Zed. Dropped from phase 2 because links open on the viewing device and Remote-SSH needs an SSH host for each machine.

## Fleet

- **Opening a dashboard on a very large fleet.** After it opens, a dashboard receives only what changed, but it starts with every machine and working copy. That's 1.7 MB for four machines with 50 working copies each and 42 MB for 100, which take the hub about 2 seconds to encode. Most of it is the branch list of each working copy, so sending those separately, or on request, would shrink it most. Effect's schema compiler (`effect/schema/SchemaJITCompiler`, still unstable) cut the encoding and decoding by a third to a half when tried.
- **Agents at work.** Show how many coding agents are running or waiting for an answer on each machine. Agents don't report their processes yet.
- **What fills a disk.** Break a machine's disk use down by projects, containers, caches and trash. Agents report only the totals.
- **Sandboxes.** List cloud sandboxes, such as boat.dev instances, in a condensed section of their own with their cost.
- **Recent activity on a machine.** Show a machine's latest actions and agent sessions on its page, linked to Activity filtered by machine.
- **Hardware model on Linux.** Linux agents don't report the model, so FleetFrog picks a picture from the kind of machine. Reading it from DMI would pick a closer one.
- **Machines without checkouts.** Add servers that only need monitoring, without giving their agent any Git access.

## Dashboard writes

- **Patch the remaining settings.** Preferences, polling and cleanup settings send only what changed. OpenID Connect settings (`SetOidcSettings`) and a machine's discovery roots (`SetDiscoveryRoots`) still send the whole record, so when two people edit the same record at once, the later save silently undoes the earlier one. Fleet, Projects, Sessions and Usage preferences are each saved as one view, so the same can happen to two changes inside one view.
- **One save for a project edit.** The project editor renames a project, then sets its icon and group in a second request. A reload between the two loses the icon and group. The dialog warns when the second request fails. A single request could apply both on the hub.

## Tidying with Jev

[Jev](https://typesafe.ai/) from TypeSafe AI answers typed questions about a given state with a choice and a calibrated confidence. It would run on the hub, which holds the single API key. One rule applies to every use: Jev can add caution or suggest actions, but it never removes a check. The agent's Git checks still decide whether an action is safe, because commit messages, branch names and file names come from repositories and could be written to steer the model. Requests send repository names, paths, branch names and commit subjects to TypeSafe, never file contents or environment values.

- **Tidy-up screen.** A dedicated screen listing proposed actions for repositories (delete, archive or leave) and for branches (delete or keep), already filled in from Jev's answers and ordered by its confidence. Each proposal shows the facts it rests on, such as the last commit, whether the remote is reachable and any work found only on that machine. Nothing runs until the user reviews the list and confirms it, and the agent still refuses anything its own checks don't allow.
- **Classifying ignored files.** Before a delete, decide whether each ignored file or folder that isn't a known cache, such as `data/`, `local.db` or `.cache-old`, can be rebuilt or should be kept. Anything Jev isn't confident about is shown as work that would be lost.
- **Branch triage.** Sort branches whose commits exist only on one machine, recognising names like `wip-test` or `scratch`, so likely throwaway branches are easier to review.
- **Automatic permission mode.** Decide whether to allow an action without asking, like the automatic modes in AI coding agents. It matters once FleetFrog runs actions nobody clicked, such as automatic pulls or scheduled tidying.

## Archive and trash

- **Hiding repositories.** A hub-side flag that hides a repository from the Repos page without touching any machine.
- **Archives on another disk.** Moving a checkout to an Archive folder on another filesystem needs a copy, a check and then removal of the original, instead of a rename.
- **Archives off the machine.** Move an archived checkout to TrueNAS as a tarball and a `git bundle`, stored once for the whole fleet. It needs file transfer, like the `files` tier.
- **Preserving on GitHub.** Push every branch of a checkout whose remote is gone to a new private repository, so it can be cloned again.
- **Emptying the trash automatically.** Purge trashed checkouts after a set time, such as 30 days.
- **Trash on another disk.** The trash lives in the home directory, so moving a checkout on another disk to the trash fails. A trash folder on each disk would need its own records.

## Agent capabilities

Agents have the `git`, `cleanup`, `update` and `sessions` tiers.

- **`scripts` tier.** Install dependencies and run repository scripts, tests and dev servers. Commands come from the repository, such as `package.json` scripts, never from the hub.
- **`files` tier.** Detect missing environment files and required keys, allowing deliberate differences between machines. Later, transfer selected environment and config files on request. Routine reports carry key names only, never values.
- **`machine` tier.** Install and update tooling such as Cursor, Codex, Claude, Node.js, pnpm and Rust through agent recipes with pinned sources and verified checksums. The hub states the outcome it wants. Eventually, provision a new machine from scratch.
- **Signed high-risk actions.** Machine-tier actions are signed with a passkey on the user's device and checked against a key pinned at pairing, so a compromised hub can't run them.
- **End-to-end encrypted file sync.** Agents encrypt synced secrets for each other, so the hub relays values it can't read.

## Security

- **Provider access after reactivation.** If one admin changes the OpenID Connect provider or its groups and reactivates it, another admin's old provider link still counts as a way to sign in. That admin can turn off passwords and lose access. The admin who reactivated the provider can restore password sign-in. Check that the acting admin has signed in through the provider since the change before relying on that link.
- **DNS rebinding.** With sign-in off, the dashboard socket's `Origin` check doesn't stop DNS rebinding. A `Host` allowlist would.
- **Trusted-header sign-in.** Behind a proxy that signs people in, such as Pangolin or Authentik's proxy outpost, the hub could read the user from a header such as `Remote-User`, giving roles and Activity attribution without a second sign-in. It's safe only when the hub can't be reached except through the proxy. Tailscale sign-in does this for Tailscale Serve, trusting its headers only on the hub's dashboard socket.
- **Clones checked locally.** Discovery folders and clone URLs come from the hub, so a compromised hub could clone any HTTPS or SSH repository into any non-hidden folder. Writable folders and allowed hosts kept in the agent's local policy would close that.
- **Turning on a saved provider as one operation.** The "Save and sign in with" button saves the OpenID Connect provider over the dashboard socket, then starts sign-in with `POST /auth/oidc/activate`. Leaving the page between the two leaves the provider saved and sign-in off. One hub operation that does both for the viewer who submitted it would close the gap.
- **Stricter tier defaults.** A newly paired machine allows every tier until its owner runs `fleetfrog deny`. Denying `cleanup` and `update` by default would make the hub ask before it can delete checkouts or replace the agent; existing machines keep their recorded policy.

## Sessions

- **Better titles and lineage for sessions.** Many sessions are subagents, or were started by another agent or app, so their titles are the first line of a machine-written prompt, such as `[T3 Code: the agent in T3 thread "…" sent this message, not the user.]`. The list should read like a list of work: a useful title for each session, the ones you started first, and the ones they started beneath them. Look at skipping wrappers that apps add to a prompt, using the titles Claude Code and Codex save for their own sessions, working out which session started another from what both files record, and hiding or grouping subagents by default. T3 Code has good titles for its own threads and a supported command line that lists them, but FleetFrog should read well without it, so treat any app's titles as an optional extra behind one small interface.
  - **Lineage is mostly there already.** A session that T3 Code's agents start names the sending thread in its first message, and the sender's own session usually records that thread's ID in a tool result. On one hub on 23/12/2026, matching the two placed 5,475 of 6,651 such sessions under the session that started them, and 16 IDs matched more than one session. Codex and Claude Code record the parents of their own subagents.
- **Timeline of a session.** Beside the conversation, show each prompt as a tree of model replies, tool calls and subagents, with a bar for when each ran, how long it took and what it cost. The same view one level up shows a session and those it started. Each prompt needs its own scale, because the waits between prompts are often far longer than the work. In a sample of about 19,000 tool calls, every one had a start and a finish. The files don't record when a model reply starts, so its bar runs from the step before it, and a tool's time includes any wait for approval.
- **Patterns across sessions.** Which tools fail most, which skills are used and what a merged pull request cost. Sessions don't record their branch, so linking them to pull requests needs that first.
- **OpenTelemetry.** Claude Code and Codex can export retries, approval waits and time to first response, but only after a settings change on each machine. Rely on the files agents already write, and accept telemetry only from people who already run it.
- **Asking about sessions when pairing.** Agents collect every Codex and Claude Code session by default. `fleetfrog pair` could ask first, so someone can keep a machine's sessions out before anything is sent.
- **Leaving folders out.** Keep sessions from chosen folders or repositories on the machine. Today the choice covers a whole tool on a machine.
- **Home folder of a session.** Show or filter by the agent home folder a session came from, such as `~/.codex` or `~/.codex-t3`, to tell sessions from different apps apart when each app has its own `CODEX_HOME`. The agent knows the folder but doesn't send it. It isn't clear yet whether this is needed.
- **Codex's record of each request.** Codex 0.178 and later writes a `token_usage_record` for each request, with its response ID and model. The agent sends only `token_count` events, so the hub recognises a copied response by its turn and running total. The response ID would identify one directly, and the model would name each response the running total skipped.
- **Setting a missing price.** Usage prices only the models listed in the hub's `prices.ts`. Let an admin add a price for another model, such as one from a private deployment.

## Integrations

Sources beyond the files agents write, to fill in what those files leave out. Look at them together, because each needs an account or a token, and the same answers about where credentials live, who can see the result and how it's matched to a session, project or machine.

- **Provider accounts.** Usage and billing from OpenAI, Anthropic, xAI and Fireworks, to compare the estimated cost with what was charged and to cover work done away from a paired machine. These report totals by day, key or model, so they can't all be tied to a session.
- **Older Grok Build usage.** Grok Build, which replaced Cursor, records each session's models and tokens on the machine only since October 2026. Anything earlier is in the Cursor account.
- **T3 Code.** Thread titles, and which thread started another, through its MCP server or command line. Never its database.
- **Jev.** Its API could label or summarise sessions, beside the uses under [Tidying with Jev](#tidying-with-jev).
- **Asking FleetFrog from any agent.** Agents can already search and read past sessions through the CLI or its local MCP server. An MCP address on the hub itself would let Executor or a cloud agent connect once, with no install on each machine, under the same project access. An agent looking for earlier work should get a short answer that names the session and links to the right message, not a whole conversation.

## Networking and platforms

- **Windows**, maybe.
- **Agents after logout on macOS.** launchd agents stop when the user logs out.

## Distribution

- **npm packages.** The agent through npm, as a wrapper package with one package per platform, and `@fleetfrog/protocol` built to JavaScript for other clients. The service must not run a binary from inside a Node.js installation, because nvm and similar tools remove it when Node.js changes.

## Demo mode

- **A public demo.** Host a demo hub at a public address, such as `demo.fleetfrog.dev`, for people to try. Demo mode signs every visitor in as the same admin, who can change settings, users and sign-in, so a shared demo would need those locked and each visitor given their own simulated fleet, or a reset on a timer.
- **Visual regression tests.** Compare `pnpm screenshots` output against committed images in CI, so an unintended change to the Repos page shows up in review. Demo mode makes the page deterministic for the first 90 seconds, until the simulated fleet starts changing.
- **More of the interface on the website.** The website still shows only the Repos page. Add the Projects, Sessions and Usage images from the README, and capture the Activity page.

## Website

- **Cloudflare's `cf` CLI.** Cloudflare released `cf`, the successor to Wrangler, as an open beta in September 2026. Move the site to it with `cf migrate` once it leaves the beta and Workers Builds documents deploying and previewing with it. Until then, Cloudflare recommends keeping Wrangler for projects that haven't migrated, and Wrangler gets 18 months of maintenance after the beta ends.
