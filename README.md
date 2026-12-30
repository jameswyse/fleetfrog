<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img alt="FleetFrog" src="docs/images/logo-light.svg" width="304" height="64">
</picture>

FleetFrog is a self-hosted dashboard that helps you manage your fleet of computers, coding agents, repos and artefacts.

You run the hub on one machine and a small agent on each computer. The agents send what they collect to your hub.

[Try the demo](#try-the-demo) · [Install](#install) · [Documentation](docs/README.md)

## Share it with your agents

Connect Claude, Codex and your other agents over [MCP](docs/mcp.md) and allow them to read sessions. Then they all share the same projects, sessions and files, whichever computer they run on. You can start something with one agent and continue with another, and the second can look up what the first one did.

Agents can use what's in FleetFrog:

- read a project's decisions, results and known problems before they start
- search and read earlier sessions, including those from other agents
- find and open files in the Library
- check your machines, usage, plan limits and which commands fail most

They can also add to it:

- create projects, and link repos and folders to them
- record decisions and results for the next agent
- report problems they run into, and mark them as fixed
- save the files they make to the Library

And they can look after things for you:

- fetch, pull and clone repos across your machines
- find what fills a disk, and remove worktrees you've finished with
- change FleetFrog's settings
- ask you to review client permissions, change your password or confirm a project result
- ask an admin to manage users, configure sign-in, pair machines or change session collection
- ask you to approve connecting other services, scheduling backups or running one now

You choose what each agent can do. Reading sessions and making changes are off until you allow them. An agent needs your approval to delete a project, session or Library file for good. An admin can also approve deleting a user account and all its data.

Prefer a terminal? The [`fleetfrog` command](docs/cli.md) does the same things.

## Fleet

See all your computers in one place. Check which are online, how busy they are and how full their disks are.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/fleet-dark.webp">
  <img alt="The Fleet page, with machines in groups. Each row shows the machine's CPU, memory, disk, network speed, temperature, repos and cost." src="docs/images/fleet-light.webp">
</picture>

Open a machine to see its history, projects, usage and repos, and to change its settings.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/machine-dark.webp">
  <img alt="A machine's page, with a chart of its CPU use beside its memory and disk, and the projects it holds." src="docs/images/machine-light.webp">
</picture>

## Projects

A project groups everything about one thing you're working on: its repos, coding agent sessions, files, services and notes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/projects-dark.webp">
  <img alt="The Projects page, with six projects in two groups." src="docs/images/projects-light.webp">
</picture>

Agents can record the decisions they make and the problems they hit, so the next agent knows about them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.webp">
  <img alt="A project's page, with its latest records, problems, repos and sessions." src="docs/images/project-light.webp">
</picture>

## Repos

See your Git repos on every computer, with each repo's branch, uncommitted changes and commits to push or pull. You can fetch, pull and clone from here, including GitHub repos that aren't on any of your computers yet.

When a disk fills up, use **Clean up** to measure your repo folders, then remove old worktrees or clear build files on several computers at once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/repos-dark.webp">
  <img alt="The Repos grid shows uncommitted changes and commits to push or pull for each repository on each machine." src="docs/images/repos-light.webp">
</picture>

## Library

Keep the things your agents make, such as documents, images, videos and 3D models. You can save files yourself too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/library-dark.webp">
  <img alt="The Library page, with a grid of saved documents, images, videos and models." src="docs/images/library-light.webp">
</picture>

Open an item to view or download it. FleetFrog keeps every version, with links to the sessions that made them. Saved web pages can remember what you change, such as ticked boxes, on all your devices.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/library-item-dark.webp">
  <img alt="A Library item, with a document on the left and its project, session and versions on the right." src="docs/images/library-item-light.webp">
</picture>

## Sessions

Find and read your Codex, Claude, DeepSeek Harness, Grok, Pi, OpenCode, Kimi Code, Antigravity and ZCode sessions from every computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sessions-dark.webp">
  <img alt="The Sessions page, with a searchable list of sessions from several machines and tools." src="docs/images/sessions-light.webp">
</picture>

Open a session to read the conversation, or see how long each prompt took, what it cost and how busy the computer was.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/session-dark.webp">
  <img alt="A session, with its prompts listed on the left and the conversation on the right." src="docs/images/session-light.webp">
</picture>

## Usage

See what your coding agents would cost at API prices, by project, machine, model or day, and how much of your Claude, Codex and Grok plans is left.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/usage-dark.webp">
  <img alt="The Usage page, with a chart of daily cost by project." src="docs/images/usage-light.webp">
</picture>

## Insights

See where your agents spend their time, which tools fail most and how models compare. Most numbers show how they changed from the period before. [Read more about Insights](docs/insights.md).

## Settings

Connect your coding agents, add people and choose what FleetFrog collects.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.webp">
  <img alt="The Sessions page in Settings lists the coding agents on each machine, with controls to turn collection on or off for all of them." src="docs/images/settings-light.webp">
</picture>

Open the audit log to see who changed a setting, saved a file or ran a Git command. For a pull across several machines, you can see where it succeeded and which machines it skipped.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.webp">
  <img alt="The audit log shows a pull that succeeded on four machines and skipped one, alongside changes by Kit and Claude Code." src="docs/images/audit-log-light.webp">
</picture>

## Try the demo

The demo shows FleetFrog with sample data. You need [pnpm](https://pnpm.io/installation), Docker and a C compiler and linker. See [Set up](docs/development/README.md#set-up) for the tools to install on your machine.

```sh
git clone https://github.com/jameswyse/fleetfrog.git
cd fleetfrog
pnpm install
pnpm demo
```

Open the address it prints. Press Ctrl+C to stop it. Nothing you do in the demo touches your real repos.

## Install

On a Linux machine with Docker 25 or later and Compose, start the hub and get a set-up code:

```sh
mkdir fleetfrog && cd fleetfrog
curl -fsSLO https://raw.githubusercontent.com/jameswyse/fleetfrog/website/compose.yaml
(umask 077 && echo "FLEETFROG_DATABASE_PASSWORD=$(openssl rand -hex 32)" > .env)
docker compose up -d --wait
docker compose exec hub fleetfrog-hub set-up-code
```

1. Open `http://<hub machine>:7420` using a private address all your computers can reach. Enter the code to create your account.
2. Choose **Add machine** for each computer and run its command there. The agent runs on Linux with systemd and on Macs with Apple silicon.

The [installation guide](docs/install.md) explains each step. To connect your coding agents, see [Connect your agents](docs/mcp.md).

## Documentation

The [documentation](docs/README.md) covers each page of the dashboard, hosting, backups, the command line and [development](docs/development/README.md).

## Licence

MIT
