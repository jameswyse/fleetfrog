# How a FleetFrog project works

Discussion draft, 20/12/2026. This expands the [product vision](vision.md) and the [proposal for project history](architecture.md). The examples describe proposed behaviour. The service mappings, account labels and hardware revisions are illustrative.

A project is something you want to come back to by name. The practical test is whether you can start a fresh agent on another machine, tell it what you want to do and leave out the explanation of where everything lives.

## Start with an empty project list

Keep FleetFrog's existing repository grid and personal groups available as an inventory. Pairing machines, scanning folders and connecting T3 leave the project list empty. Repositories outside projects can stay that way indefinitely. There is no inbox of suggestions to clear.

Imagine building a membership platform called Orchard. Create the project with just its name. FleetFrog gives it a stable ID so its history survives a rename, a repository move or a change of tools. You can add a design brief before writing any code.

### Adding Orchard while fixing a bug

Imagine starting in the member portal. Ask an agent to create Orchard with the current repository and the backend, or select both from the inventory yourself. Only those two repositories join Orchard. Their parent folder, neighbouring repositories, T3 settings, instructions and old conversations stay out of the project.

FleetFrog can now show the known checkouts of those two repositories side by side, grouped by repository identity across machines. In this example, the desktop has two backend checkouts and the build VM has one under a different path. Pick the copy you normally work in on the desktop. Keep the other one for release testing. The path on the build VM can stay exactly where it is.

Add the Jira project once. If you want help reconciling instructions, ask an agent to compare the files you select. It can distinguish the common Jira reference from the backend's local test instructions and flag a conflicting destination for review. Save only the facts you choose. Editing the original files is a separate action.

At this point a fresh agent on either machine can find the two repositories, the preferred checkout where one is set and the Jira destination. Add mobile or infrastructure when you need them. You can enable history and preview older sessions separately.

### Organising everything with an agent

Someone who likes their current setup could give their agent this instruction.

> Use my T3 projects on the desktop as the starting point. Create a FleetFrog project for each one, match the repositories across my machines and leave anything ambiguous alone. Keep the projects I've already organised.

The agent reads the permitted inventory and the chosen source, compares them with saved projects, then creates projects and links through the same operations the dashboard uses. The CLI and MCP tools need to support finding, reading, creating and editing projects, linking and unlinking resources, and listing known checkouts. The agent can read T3 or another source through tools it already has. FleetFrog needs no importer for each source.

Someone else might ask to see proposed groupings first, or ask for help with a single project. A request to create the projects directly should work without a confirmation for every repository.

If the agent runs again, it should recognise existing links, skip duplicates and preserve manual choices. Keep a reference to the original source when useful. If two projects share a name, show the ambiguity instead of merging them. Report what changed and what was left out. A one-off import creates no ongoing sync.

### Tidying a project

Let the owner state a preference only where it matters. For instance, the backend belongs on the desktop and the build VM, while the laptop only needs the portal. A missing checkout matters on a machine where you asked for it. Other machines can stay blank.

On request, compare those preferences with the latest inventory. Show the exact checkout, uncommitted changes, unpushed work and tool-managed worktrees before proposing a move or archive. Keep, move, clone and archive decisions belong to individual checkouts. Saving or removing a project link never changes files, syncs instructions or rewrites T3 settings.

## What belongs to Orchard

Within Orchard, give each resource a role. The member portal, dashboard and backend can each have their own Sentry mapping. Selecting the backend shows the sessions, files, usage and checkouts involving it. You get this view without creating a backend project. A resource can also be a subdirectory in a larger repository.

## Where the agent is working

Keep the project name visible. Give each running agent its own location. Show the execution machine, exact working folder, matching repository and branch or worktree when known. The computer displaying FleetFrog can be different from every machine doing the work.

Imagine reviewing Orchard from your laptop. One agent started in the dashboard on the desktop and its last command ran in the backend. A second agent is testing a mobile build on the build VM. The following locations are examples.

| Session                       | Machine  | Started in                             | Last observed activity                                                |
| ----------------------------- | -------- | -------------------------------------- | --------------------------------------------------------------------- |
| Investigate a dashboard error | Desktop  | `~/Projects/orchard/orchard-dashboard` | Ran a test in `~/Projects/orchard/orchard-be` on branch `fix/session` |
| Check the mobile build        | Build VM | `~/worktrees/orchard-mobile/build`     | Built `orchard-mobile` in that worktree on branch `release`           |

Record a command's working directory separately from the file it changed. An agent can edit a file by absolute path without changing directories. Show a remote tool's execution machine separately when available. A one-off command elsewhere need not change the session's starting folder, and neither changes Orchard membership.

FleetFrog's [current T3 reader](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/agent-rs/src/t3code/mod.rs#L863-L887) reports a thread's worktree path or falls back to its project folder. Label that as the configured location. Show actual activity with its source and time only when the tool reports it. If a machine stops reporting, keep the last observation dated. If all we know is a parent directory containing nine checkouts, leave the repository unknown.

## When a part grows into a project

Leave this decision until there is a reason to make it. For example, you might eventually want Member app to have its own goals, release history and resources spanning several repositories. Allow the owner to promote it to a project inside Orchard. Keep the same repositories, checkouts and links. New work can be attributed to Member app. Offer to reassign matching past work after a preview. Leave mixed sessions at Orchard unless the owner chooses otherwise.

I would allow one parent per project and any number of projects to use a resource. Give a shared driver its own project only if you also work on the driver as a product. The projects that use it can link to it without becoming its parents.

## Orchard

Imagine asking an agent working in the dashboard to investigate an error, figure out which service caused it and draft an issue. It starts in the dashboard, follows a request into the backend and checks the infrastructure repository. Those are three places it visited during one task.

The dashboard and backend can share a Jira project while using different Sentry projects. A new top-level dashboard issue has a particular parent epic. If the investigation finds a backend defect, the agent should check which component the issue belongs to before applying that rule. The folder where it finished debugging is a poor substitute for that decision.

Say the same task also needs a time entry. One Productive project might cover everything, or the client might have a separate budget for mobile work. The agent should be able to look up the right billing destination without reading every repository's instructions or guessing from the Jira project name.

## A weather station

Start with a folder of sketches, a requirements document and a list of components. As the work grows, link the enclosure design, artwork, electronics, firmware, build guide and website. Only some of those resources will be in Git.

The same question about the enclosure has different answers depending on the next action. To change the lid, open the editable CAD source. To print the last lid that fitted, retrieve the exact print file linked to a successful fit test. To update the build guide, use the published drawing. A newer render alone tells you very little about any of those choices.

The weather station and a greenhouse controller might use the same sensor driver. If an agent opens that driver while fixing the weather station, it still knows which wiring diagram to use. Starting in the driver alone leaves the target board undecided.

## What the agent gets

Keep the project the person selected for the task separate from the current folder, repository and machine. Show both. When a task starts without a project, look for a unique match using the folder, checkout, repository subdirectory or external reference. A link to a Jira issue can identify Orchard before anyone opens a checkout.

An agent should be able to ask FleetFrog through the CLI or Executor for the current project, the relevant resources and the reason each applies. Return a short answer for the task. Let the agent request more detail, search earlier work or follow related resources as needed.

1. Check which projects and resources the client can read. If the user chose a project, keep that choice as the agent moves between folders. An explicit change of task can change the project.
2. Find links matching the purpose and any specified environment. Prefer a specific mapping for the selected part, then the project's own mapping, then a parent mapping marked for use by its children. Show where the answer came from. A project can opt out of a parent default.
3. If several targets still fit, return the known facts and the remaining choice. Never silently fall back from staging to production. If a repository instruction and a saved mapping disagree, surface the conflict before using either target.
4. The agent uses its existing tools to verify the target and perform the requested work under their usual permissions. FleetFrog stores references. It never needs service credentials to answer these questions.

## What a connection records

Store an external object's identity once within the owner's collection. Keep the reason for using it on the link from the project or from a particular resource within that project. That way a rule about dashboard issues applies only to the dashboard's role in Orchard. A second project linking the same repository starts with its own rules.

| Resource   | What identifies it                           | Why the link exists                                                                             |
| ---------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Jira       | Site and project ID, board ID or issue ID    | File issues, find the planning board or select a parent epic. Each can have a different target. |
| Confluence | Site and space or page ID                    | Find the design decisions or release runbook.                                                   |
| Productive | Organisation and project or service ID       | Select the right job or billing service.                                                        |
| Sentry     | Organisation and project ID                  | Find errors for a particular app or platform.                                                   |
| AWS        | Account ID, with a region where relevant     | Identify the target for an environment.                                                         |
| Slack      | Workspace and channel ID                     | Find a discussion or the intended destination for an approved update.                           |
| GitHub     | Host and repository ID, with a readable path | Find source, issues, releases or related repositories.                                          |
| Other      | A URL or namespaced identifier               | Support a new tool without waiting for a FleetFrog integration.                                 |

Add a readable label, a link to open, an optional environment and a short description of when to use it. A pasted URL can be a useful starting point. Keep the source and last confirmation alongside it. A tool can propose corrections when a project moves. Show the change before saving a new target.

## What you see in FleetFrog

Open Orchard to see recent work across its parts, then narrow it to Member app or a repository. Selecting a repository can filter history without creating a new project or changing an agent's task. Keep the current machine grid for finding checkouts. A connection should show which part defined it and what an authorised client would receive.

Each piece of work has one primary project and can reference other projects and resources. A parent view includes permitted descendants and counts each request once. An investigation spanning the dashboard, backend and infrastructure can appear in all three repository views. It contributes once to the Orchard total.

Keep new project context private to the owner and their permitted clients by default. A personal or work profile can cover all permitted projects in that collection. A client limited to a fixed list keeps that list when new children are added. A link alone grants no access to another project's private history or mappings. Apply the same rules to reverse lookup, search and totals.

## First useful test

Start with two machines whose folders and T3 projects disagree. Create Orchard with two repositories and one Jira reference. Check that the owner can find every known checkout of those repositories, choose a preferred copy on one machine and leave unrelated repositories alone. Pair another machine and confirm the saved project still has exactly two repositories. Confirm that no files or T3 settings have changed.

In a separate example, ask an agent to populate the projects from a trusted layout. Rename a project in FleetFrog and repeat the request. The new name should survive and the second run should create no duplicates.

Try a fresh agent in the dashboard, another in the backend and one starting from a ticket. Check which links each receives, then repeat from another checkout, a shared repository and a CAD folder. From the dashboard, have an agent run one command in the backend and check both locations. Repeat with only a configured folder available. This tests whether FleetFrog saves repeated explanations and shows where work happened before we build the history importer. No provider integration is required for this experiment.

## Alternatives considered

One option was to give each repository a home project. That simplifies lookup when starting in a checkout, but a shared driver could steer the agent towards the wrong board. The proposed design lets several projects link to the same resource and uses the selected task to identify the project. Leave the choice open when the available evidence points to several projects.
