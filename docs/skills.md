# Skills

FleetFrog keeps your skills and your global `AGENTS.md` and `CLAUDE.md` on the hub, and installs the same set on every machine that allows it. Edit a skill once and your coding agents pick it up everywhere.

Your set is private. Other people on the same hub can't see it.

## What's in the set

- **Skills.** A skill is a folder with a `SKILL.md` and any other files it needs, such as scripts and reference documents.
- **Instructions.** `AGENTS.md` is read by Codex and other agents, and `CLAUDE.md` by Claude Code.

**Loads** counts how often your coding agents loaded a skill in the last 30 days, from the [sessions](sessions.md) your machines share. Sort by it to find skills you no longer use.

## Add and edit

Choose **New skill**, give it a name and say when agents should use it. FleetFrog starts the `SKILL.md` for you. To add `AGENTS.md` or `CLAUDE.md`, open it under **Instructions**.

Open a skill to read its files. Choose **Edit** to change a text file, or **Add file…** to add one from your computer. A file added or edited in the browser can be up to 1 MB. Tick **Agents can run this file** for a script.

FleetFrog copies every file exactly as you saved it. It never runs, unpacks or installs what's inside a skill. Your coding agents can run its scripts, so add only scripts you trust.

A skill can hold 512 files and 16 MiB. The set can hold 300 skills and instruction files and 64 MiB.

## Import from GitHub

To copy skills from a GitHub repository, choose **Add**, then **Import from GitHub**, and enter the repository, such as `orchard/tools`. FleetFrog lists every folder in it that has a `SKILL.md`. Tick the ones you want and choose **Import**.

FleetFrog reads the default branch unless you enter a branch, tag or commit.

The skills go into your draft, so you can read every file before you publish. Each one records the repository, folder and commit it came from, which you can see on its page. It's a copy: it stays as it is until you [add an update](#update-an-imported-skill), and you can edit it like a skill you wrote.

A skill whose name is already in your set isn't imported. To replace yours, remove it and publish first.

To import from a private repository, an admin saves a token for its owner in **Settings › GitHub**, with read access to the repository's contents. FleetFrog uses a token only for the admin who saved it.

## Update an imported skill

FleetFrog checks each imported skill's repository about once a day. When the skill's files there have changed, the skill shows **Update** in the set, and the **Updates** filter lists every skill that has one. To check straight away, choose **Check now** under **Imported skills**.

Open the skill and choose **Review update** to read what changed. Scripts, programs and archives are listed first. Nothing changes until you choose **Add update to draft**, and machines get the update when you publish.

FleetFrog combines your own edits to the skill with the update. Where you and the repository changed the same lines, or the same file that isn't text, you choose which to keep before you add the update.

If FleetFrog can't check a repository, for example because it was deleted or made private, the skill's page says why beside **Updates**. Your copy keeps working.

## Draft and publish

Everything you change goes into one draft. Machines keep what they have until you publish.

**Draft** lists each change with its differences. Choose **Discard** to undo one.

Choose **Publish…** to review the draft. Untick **Include** to leave a change in the draft for later. Publishing saves the whole set as a new version, and machines install it the next time they're connected.

If the draft changes while you review it, for example in another tab, FleetFrog asks you to review it again before you can publish.

## Let a coding agent edit the draft

A [connected client](mcp.md#choose-what-a-client-can-do) with **All projects** can read your set and its draft. To let it change the draft, open **Settings › Clients**, edit the client and turn on **Allow editing the skills draft**.

The client can then add, edit and remove skills and instruction files in the draft, and ask you to publish. It can't publish. **Draft** shows who is waiting, with a link to the request. There you read every changed file, untick **Include** for anything to leave in the draft, and approve. You can also publish from **Draft** as usual. A request expires after 24 hours.

A client can write only text files up to 1 MB, so you can read everything it changed. Add other files in the dashboard.

## Machines

Installing is off until you allow it on each machine:

```sh
fleetfrog agent allow skills
```

You can also turn on **Install skills and instructions** in the Mac app, or from the dashboard if the machine allows [**Manage permissions from the dashboard**](fleet.md#choose-what-the-hub-can-do). Machines running Windows can't install skills.

FleetFrog puts the files where coding agents look for them:

| What        | Where                                                               |
| ----------- | ------------------------------------------------------------------- |
| A skill     | `~/.agents/skills/<name>`, with a link at `~/.claude/skills/<name>` |
| `AGENTS.md` | `~/.agents/AGENTS.md`, with a link at `~/.codex/AGENTS.md`          |
| `CLAUDE.md` | `~/.claude/CLAUDE.md`                                               |

**Machines** shows which version each machine has and what needs attention:

- **Edited** means a file FleetFrog installed was changed on the machine. FleetFrog keeps the changed file and stops updating that skill there. Put the published file back, or delete the skill's folder, and the machine installs it again.
- **Clash** means something FleetFrog didn't install is already at that path, such as a skill with the same name or a link. FleetFrog leaves it alone. Move or remove it to let the published version install.
- **Couldn't install** means the machine couldn't write the files. The row says why.

FleetFrog only manages what it installed. Skills you added another way stay as they are, and so do extra files that scripts leave inside an installed skill.

When you remove a skill from the set and publish, each machine deletes the files FleetFrog installed for it. A skill that was edited on the machine stays there, and FleetFrog stops managing it.

## Versions

**Versions** keeps every set you've published and what changed in each. Open one to compare it with the version before.

To go back, open an older version and choose **Publish as…**. FleetFrog publishes its contents as a new version, so nothing is lost. Your draft changes are kept.
