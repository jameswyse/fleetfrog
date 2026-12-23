<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img alt="FleetFrog" src="docs/images/logo-light.svg" width="304" height="64">
</picture>

FleetFrog is a self-hosted dashboard for the computers you develop on and the coding agents you use there. A FleetFrog agent on each machine reports its Git repositories, its health, and its Codex, Claude Code, DeepSeek Harness and Grok Build sessions to a hub. When you move a project to another machine or another tool, its history is still in one place.

Run the hub with Docker Compose on a Linux machine on your own network, then pair each machine you work on. Version 1 starts with a new database, so a 0.x installation can't be upgraded.

## What it shows

### Repos

Every repository against every machine: branch, uncommitted and untracked changes, stashes, commits to push or pull, and open pull requests. You can fetch, pull and clone from here on any machine. **Fleet** shows how busy and how full each machine is.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/repos-dark.webp">
  <img alt="The Repos page. Repositories run down the side and five machines across the top, and each cell shows a checkout's branch, uncommitted changes and commits to push or pull. A side panel summarises the fleet." src="docs/images/repos-light.webp">
</picture>

### Projects

A project brings together its repositories, links and sessions, whichever machine or tool the work happened on. You decide which projects exist. Once you link a repository, sessions that ran in any copy of it usually join the project on their own, and you can move any session yourself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.webp">
  <img alt="A project's page, with its recent sessions, the repositories it links and how many copies of each there are." src="docs/images/project-light.webp">
</picture>

### Sessions

Browse and search Codex, Claude Code, DeepSeek Harness and Grok Build sessions from all your machines. Read the conversation with its tool calls or switch to a timeline to see the time and cost of each prompt where available. You can also let your agents read sessions from [a terminal or an MCP client](#use-projects-and-sessions-from-a-terminal-or-an-mcp-client).

FleetFrog collects Grok Build sessions saved under `~/.cursor/projects`, including those started through T3 Code. It skips standalone terminal sessions under `~/.grok/sessions`. It keeps prompts, tool inputs and final answers it can verify against the run index. Text between steps can include private reasoning, so FleetFrog skips it. Grok Build reports usage for the session as a whole.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/session-dark.webp">
  <img alt="A session. Its prompts are listed at the side, and the conversation shows each prompt with the agent's reply." src="docs/images/session-light.webp">
</picture>

### Usage

An estimate of what the work cost by project, machine, model, agent or day, at API list prices, and how much of each Claude, Codex and Grok Build plan you've used.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/usage-dark.webp">
  <img alt="The Usage page. Two plans show how much of their limits is used, above a chart of each day's cost by project and a table of the projects." src="docs/images/usage-light.webp">
</picture>

## Try the demo

From this checkout, use pnpm 12.30.1, Rustup and Docker to run a simulated fleet with a temporary PostgreSQL database.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open the address the command prints. The demo signs you in as Kit, an admin with five machines, and starts on Fleet. Projects, Sessions and Usage show invented work. Open **Repos** to fetch, pull and clone without changing real repositories. The demo rejects agent connections and is for your own computer, because anyone who can open it is signed in. Press Ctrl+C to stop it and discard the database.

## Run the hub

The hub and its PostgreSQL database run from one [Compose file](compose.yaml). Set a database password and start it, in a terminal or in a tool such as Portainer, Dockge or Arcane:

```sh
mkdir fleetfrog && cd fleetfrog
curl -fsSLO https://raw.githubusercontent.com/jameswyse/fleetfrog/website/compose.yaml
(umask 077 && echo "FLEETFROG_DATABASE_PASSWORD=$(openssl rand -hex 32)" > .env)
docker compose up -d --wait
```

Then open `http://<hub machine>:7420` in a browser. It asks for a set-up code to create your account. This prints one:

```sh
docker compose exec hub fleetfrog-hub set-up-code
```

The [hosting guide](docs/hosting.md) covers HTTPS, backups and upgrades.

## Sign in

The first account is an admin, and only someone with a [set-up code](docs/hosting.md#create-your-account) from the hub's machine can create it. Add more under **Settings › Authentication › Users**.

To use an OpenID Connect provider such as Authentik, create a confidential client and register the redirect URI shown under **Settings › Authentication › OpenID Connect**. Enter the issuer URL, client ID and client secret there and save.

The sign-in button shows the icon from the provider's website, such as your Authentik branding, or one you upload. People who sign in through the provider get an account on their first sign-in, or take over the account with their email. While the provider is on, their name and picture come from it. An admin group, if you set one, makes its members admins and everyone else users at each sign-in, and a required group lets only its members sign in. Both read the `groups` claim.

Everyone can see every machine's repos, and fetch, pull, clone, switch and stash. Only admins can open Fleet, manage users and hub settings, use the archive or repos trash, and discard or delete work in repos. The audit log in Settings shows who started each action and made each change. Admins see every entry. Users see repo actions, changes to their own projects, Library items, clients and sessions, and most changes to machines and settings. Only you see the names of your own projects, Library items and clients there.

A session lasts 30 days from the last visit.

If you use a provider, keep **Email and password** on too, so you can still sign in when the provider isn't working. If nobody can sign in, [get a new set-up code](docs/hosting.md#if-nobody-can-sign-in) from the hub's container.

To run a hub without sign-in, such as on a network only you use, add `FLEETFROG_AUTH_MODE: none` to its `environment` in `compose.yaml`. Anyone who can open the dashboard can then use it as an admin, but can't manage accounts or sign-in. Projects, sessions, the Library and plan limits need an account, so they stay off. The hub won't start this way once it has held a project, session or Library item, or while it holds plan limits.

People without a picture get their Gravatar, which each viewer's browser fetches from Gravatar using a hash of the person's email. Admins can turn that off under **Settings › Authentication**.

## Use projects and sessions from a terminal or an MCP client

[Connect an MCP client to the hub](docs/mcp.md) by giving it the hub's MCP address, then allow it when FleetFrog asks. Agents can then find earlier sessions and link to the message that answers a question.

For a terminal, or a client that starts a local MCP server, [install fleetfrog-cli](docs/cli.md) from the same release as the hub. It requires Node 26. Run `fleetfrog-cli list` or configure the client to start `fleetfrog-cli mcp`.

## Add a machine

The agent runs on Linux on x86-64 or ARM64 and on macOS on Apple silicon. It needs Git and reads pull requests through the GitHub CLI when `gh` is signed in.

Open **Fleet › Add machine**, choose **Create pairing code** and [run the command it gives you](docs/hosting.md#add-a-machine) on the new machine. It installs the matching agent, pairs it and starts it. The installer needs curl and OpenSSH's `ssh-keygen`. It checks the signed checksums and installs the binary at `~/.local/bin/fleetfrog`. Set `FLEETFROG_INSTALL_DIR` to install it elsewhere.

## Update

[Get the hub's new image and restart it](docs/hosting.md#upgrade), then update each machine's agent from **Fleet** or with `fleetfrog update`.

## Actions

The dashboard can fetch a repository's remotes, pull (fetch, then fast-forward only) and clone a repository onto machines that don't have it. The audit log in Settings shows running actions and a year of history, with Git's output for each run.

The hub never sends commands. It asks for a named action on a checkout the agent reported, and the agent decides whether to run it:

- Pull skips a checkout that has changes to tracked files, commits to push or no upstream, checking both before and after fetching.
- Clone accepts only HTTPS and SSH URLs without credentials, into a new folder inside one of the machine's discovery folders and outside hidden folders.
- Git runs without a terminal, so it fails rather than prompting, and with hooks disabled, so a pull or clone never runs scripts from the repository.

Each machine's owner decides what the hub may ask for, in four tiers: `git` for fetching, pulling, cloning, switching branches and stashing, `cleanup` for archiving, the trash and deleting, `update` for updating the agent to the hub's version and `sessions` for collecting sessions and available plan limits. Every tier is allowed by default:

```sh
fleetfrog deny git       # refuse Git actions on this machine
fleetfrog allow git      # allow them again
fleetfrog deny update    # update this agent only with fleetfrog update
fleetfrog deny sessions  # keep sessions on this machine
fleetfrog status         # show the policy, where the logs are and whether the agent is running
```

The policy file records each tier as allowed or denied. When an update adds a tier, the agent gives it its default the first time it runs and records that in the policy and the audit log, so a machine keeps its settings when a later version changes a default.

The agent records every action it runs or refuses in a local audit log that the hub can't change: `~/.local/state/fleetfrog/actions.log` on Linux and `~/Library/Logs/FleetFrog/actions.log` on macOS. It keeps about 2 MB.

## Build from source

Building needs Git and pnpm. Install pnpm's standalone build rather than using Corepack, whose older releases can't start pnpm 12. pnpm downloads the Node.js version the repository pins.

The agent also needs a Rust toolchain, which `rustup` installs. pnpm vendors the crates it builds from, so run `pnpm install` first:

```sh
pnpm install
pnpm --filter @fleetfrog/agent build
apps/agent/dist/fleetfrog --version
```

A build from source never updates itself, so a release can't replace your own changes. Pull and build again to update it.

## Develop

Install Git, [pnpm](https://pnpm.io/installation) 12.30.1, [rustup](https://rustup.rs/), and a C compiler and linker. Use `build-essential` on Debian or Ubuntu, or Xcode Command Line Tools on macOS. Rustup uses the toolchain pinned in `apps/agent/rust-toolchain.toml`.

Start with an empty PostgreSQL 18 database that the hub's role owns. As the database administrator, run these commands using `psql`. The password prompt keeps the password out of shell history.

```sql
CREATE ROLE fleetfrog LOGIN;
\password fleetfrog
CREATE DATABASE fleetfrog OWNER fleetfrog;
```

Set `FLEETFROG_DATABASE_URL` in your environment to `postgresql://fleetfrog@localhost:5432/fleetfrog` and `FLEETFROG_DATABASE_PASSWORD` to the password. The hub creates its tables on first start and runs migrations on later ones. For a temporary fleet, skip database setup and run `pnpm dev:demo` in place of `pnpm dev`. The demo, hub tests, screenshots and end-to-end tests start a private `postgres:18` container through Docker and discard it when they finish.

From your v1 checkout, start the hub, dashboard and website.

```sh
pnpm install
pnpm dev
```

`pnpm install` downloads the Node version pinned in `package.json`. Use `pnpm exec node` for scripts so they use that version. If `pnpm exec node --version` still shows an older version after an upgrade, run `pnpm install --force` once.

Open the dashboard URL printed by Vite, normally `http://localhost:5173`. It asks for the set-up code from the hub's output. Vite proxies requests to the hub on port 7420. Agents connect on port 7421. The hub stores its agent TLS certificate in `./data/v1` and listens only on loopback. To pair an agent on another machine, start it with `FLEETFROG_HOST=0.0.0.0 pnpm dev`.

To populate the dashboard, build the native agent in another terminal:

```sh
pnpm --filter @fleetfrog/agent build
```

In the dashboard, open **Fleet › Add machine** and create a pairing code. Copy only the pairing string from the command, the word beginning with `ffp1_`, in place of `<pairing-string>`.

```sh
export FLEETFROG_INSTANCE=dev
apps/agent/dist/fleetfrog pair <pairing-string>
apps/agent/dist/fleetfrog run
```

Choose repository folders under the machine's settings. The `dev` instance has separate pairing, policy, and logs, so it can run alongside an installed agent. Both instances still act on the same files and share trash. For disposable repositories, use `pnpm test:e2e:serve` instead.

To work on the dashboard without pairing machines, run `pnpm dev:demo` instead of `pnpm dev`. It starts the hub in demo mode, with the same simulated machines as [Try the demo](#try-the-demo). `pnpm demo` serves the built dashboard with a demo hub on its own port.

To inspect a machine rename, project edit or session upload, [start the local trace viewer](docs/design/references.md#start-the-local-trace-viewer) with `pnpm dev:traces`. Trace export is off until you set `FLEETFROG_TRACE_PORT` on the hub.

Ctrl+C stops each foreground process. After changing the Rust agent, rebuild it and run it again.

`pnpm screenshots` updates the screenshots in this README and on the website, and the website's social preview image. The Version packages pull request runs it, so the images show the interface being released. To preview them after changing how one of the pages looks, run it yourself. It builds the dashboard, starts a demo hub and captures the pages in light and dark with Chromium, which `pnpm exec playwright install chromium` installs. The demo's machines and repositories are in [`apps/hub/src/demo/demoFleetData.ts`](apps/hub/src/demo/demoFleetData.ts), with its projects in `demoProjectData.ts` and its conversations in `demoSessionData.ts` beside it.

Run `pnpm verify` for formatting, lint, typecheck, builds, and unit tests. [Local end-to-end tests](docs/e2e.md) explains Chromium setup and browser tests against an isolated hub, two native agents, and temporary repositories. [Measuring the agent](docs/performance.md) explains how to see what a change costs in processor time, memory and disk use.

Describe each change people will notice in a changeset with `pnpm changeset`. [Releasing](docs/releasing.md) explains how changesets become a release.

## Licence

MIT
