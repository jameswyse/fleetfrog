# FleetFrog product vision

Discussion draft, 20/12/2026. This describes how FleetFrog could work. The implementation and release order remain open.

FleetFrog is a self-hosted, open-source companion for people who work with AI agents across tools and computers. It keeps a searchable history of each project, shows where your AI usage went and helps you keep your machines ready for work. You choose where to work and which agent to use.

The test is whether you can replace your favourite coding tool tomorrow and pick up a project on another computer. You should still have the decisions, files, usage history and instructions that matter.

Bring your own agent. The dashboard, command line and MCP tools should offer the same operations under the same permissions. The core product should work without a model subscription.

Run the hub on your own network or in a cloud account you control. Moving it should preserve project IDs, pairings, permissions and searchable history. The [v1 design](v1.md) covers hosting and how to diagnose a problem without sharing the contents of a session.

## Picking up a project

Imagine opening a new agent on a laptop and asking it to continue work on a weather station.

> Use the last lid that passed a fit test. Move the connector to the opposite side and keep the same clearance. Check which machine can edit it.

The agent looks up the project in FleetFrog. It finds the tested model and your confirmation that the plug fitted. A newer render exists, but nobody printed that revision. The agent can inspect the original dimensions, see why they changed and find a machine with the right CAD software. It does the work through its usual tools and publishes the new revision back to the project.

You can follow the same links yourself. Start with the printed part, a spike in usage, a conversation or the machine that produced the file. Each route leads to the same history.

## Getting organised

Start with an empty list of projects. Pairing a machine can populate the fleet inventory. The owner decides which projects exist and what belongs in them. Existing folders, Git repositories, instructions and T3 projects are available to consult when useful. Nothing needs sorting before you can start.

Add a project when you next work on it. Give it a name, link whatever you need for the task and leave the rest for later. Once you choose a repository, FleetFrog can show where you already have copies. Decide which arrangements to keep and what to tidy. Saving the project leaves every machine as it was.

If the current layout already works, ask an agent to turn it into projects through FleetFrog's CLI or MCP tools. The owner chooses which sources to trust and whether to review a proposed grouping or let the agent create it directly. The dashboard and agents work with the same projects and links.

## What belongs to a project

A project can have several repositories or none. It brings together working folders, conversations, model requests, tool calls, files, decisions and outcomes. It keeps its identity when you rename a repository, move to another machine or change coding tools.

The [project design draft](projects.md) explores how a software project can span several repositories and how two hardware projects can share resources. An agent can look up the right Jira board, Sentry project or AWS account for a task using saved references. Existing tools handle access and actions.

The project opens on the latest confirmed results, current activity and unresolved questions. The full timeline sits behind each result. An agent's claim, a passing check and your confirmation are distinct pieces of evidence. A later decision can replace an earlier one without erasing why you made it.

FleetFrog can match new activity against links you have saved. A shared repository alone may fit several projects. Where policy allows, work without a project still appears in search and usage totals. You can correct a link without changing the underlying record.

The library keeps versions of published artefacts, including reports, sites, documents, media and design files. Each version links back to the work that produced it. A file listed on a laptop and a copy saved to the library look different, so you can tell what will survive a cleanup.

## What the fleet tells you

Keep the project and machine grid. Let people choose what each cell shows.

| View      | What you can learn                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| Readiness | Which machines can work on this project, which tool or skill is missing and which differences are intentional? |
| Activity  | Where is work running or waiting, and when did each machine last report?                                       |
| Usage     | Which model, account and client consumed the tokens, and what came out of the work?                            |
| Storage   | Where are the source files, outputs and backups? Would tidying a checkout remove the only copy?                |
| Git       | Which checkouts have local work, outstanding pushes or branches to clean up?                                   |

The same setup can support a laptop for reviewing work, a Mac for CAD and a Linux machine for builds. You can fix a specific mismatch, review a proposed configuration change or ask your existing agent to handle it. FleetFrog leaves operating system provisioning and arbitrary command execution to other tools.

## AI usage and history

Search across all permitted sources, including work outside coding sessions. Keep the full content each source exposes where project policy allows it, including prompts, responses, instructions, tool inputs and results, changes, attachments and feedback. Exclude credentials. Show where capture began, what a source omitted and when collection stopped.

One model call can appear in a client, a gateway and a provider report. Count it once when the records can be matched. Show unresolved overlaps separately. Keep billed charges, subscription allowances and estimated API equivalents distinct.

Start with a subscription close to its limit and see which projects, tools and background jobs used it. Compare models on similar work, including retries, cache use and confirmed outcomes. A project can state which providers it permits and which models it prefers. The client or gateway applies those choices where supported. FleetFrog shows what actually ran.

Native clients, local histories, provider reports and an optional gateway contribute different evidence. A proxy can see an inference request and still miss the local command that failed or the part you tested later. A disconnected machine can keep working. Its last report remains clearly dated until it reconnects. The [history architecture proposal](architecture.md) covers collection, storage and search.

## Improving skills

Compare the intended skill revision with what each agent can find and what it actually loaded. Keep the exact content when permitted, including local edits and referenced instructions. Mark unknowns when a client only reports that a skill was available.

A correction can become an evaluation. In the lid example, replay the original request without revealing the later measurement. Check whether the agent asks about the plug before choosing a slot width. Compare the current skill, a proposed edit and no skill across models. Use isolated fixtures for actions that could change real systems.

Keep the skill source and tests portable. Existing Git repositories and evaluation tools should work. FleetFrog can surface recurring mistakes, suggest cases, show regressions and track which machines received an approved change. A decision model such as Jev could help classify examples. The evidence stays available for review.

## What each tool owns

| Tool                       | Responsibility                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| FleetFrog                  | Projects, searchable history, usage, artefacts, fleet inventory and the settings you choose to share.                               |
| T3 Code or another client  | Conversations, agent execution, delegation and interactive approvals. It can consume project settings directly or through an agent. |
| Executor, when connected   | Tool access, accounts and approvals. It exposes FleetFrog to agents and can supply evidence about tool calls.                       |
| Existing development tools | Git history, editable files, builds, renders, deployments and machine provisioning.                                                 |

Configuration flows out to clients. Observations can flow back when useful. Choose one writer per setting so two sync tools never compete. For example, T3 can keep syncing checkouts while FleetFrog manages shared skills. Changing clients leaves the project and its recorded history intact.

Someone with two laptops should be able to pair them, create a project and inspect supported history without setting up T3, Executor, an inference gateway or a separate observability service. The CLI should let an agent look up a project, check a machine, retrieve evidence and publish a file directly. Executor adds those same capabilities to the tools it already serves.

## Privacy and portability

Start with one private collection of projects. You can search your history without setting up spaces, groups or roles. Imported history belongs to the person who imports it. Only that person and their permitted clients can read it by default. Access to the fleet dashboard alone grants no access to someone else's history.

When you enable history for a project, each machine counts matching sessions and measures their size locally. You can then choose to import all matching history. Show which archives the count includes and flag sessions that could belong to more than one project. Leave those on the machine until you resolve them.

When you connect a client, let it read all permitted projects or select individual projects. [Readers](projects-prototype.md#limit-a-reader-to-orchard) default to all permitted projects, including new ones. A selection stays fixed until you edit it. Every agent using the same token gets the same access. You can change or revoke that access in one place.

For personal and work separation, save two profiles and give each access to its own set of projects. An agent using your personal profile can find a connector fit test from another personal project while working on the weather station. Work history stays outside that grant, even on the same machine. Selecting a project in the dashboard only filters the view.

Recording rules still apply before anything leaves a machine. If the applicable policy is unclear, hold off collecting content. Search results, summaries, previews and evaluation examples inherit the source restrictions. Permission to read history never authorises an agent to repeat an action.

You can export a project with its history, files, skill versions and links in documented formats. You can inspect it outside FleetFrog. The same independence that lets you replace a coding client should let you leave FleetFrog too.
