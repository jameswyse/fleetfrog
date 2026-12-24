# Fleet

Fleet lists your computers and shows whether they're online, how busy and full they are, how many repos they hold and what their coding agents cost. Only admins can open it.

You can search, filter and sort the list, choose which columns to show, and organise machines into groups.

## Add a machine

The agent runs on Linux (x86-64 or ARM64) and on Macs with Apple silicon. The computer needs Git, curl and OpenSSH. If the GitHub CLI, `gh`, is installed and signed in, FleetFrog also shows pull requests.

1. Choose **Add machine**, then the machine's purpose. For a development machine, FleetFrog turns on **Repositories** and **Agent sessions**. For any other purpose it turns both off. You can change either one.
2. Choose **Create pairing code**.
3. Within 10 minutes, run the command it gives you on that computer. Use the account that owns your repos.

The command installs the agent in `~/.local/bin`, pairs it with your hub and starts it in the background. On Linux, run `loginctl enable-linger` too if the agent should keep running after you log out.

### If it doesn't appear or stays offline

Run `~/.local/bin/fleetfrog status` on the computer. It shows whether the agent is running and where its log is.

On a Mac, `No route to host` in the log means macOS is blocking the agent from your network. On that Mac, open **System Settings › Privacy & Security › Local Network** and allow **fleetfrog**. macOS only asks on the Mac's own screen, so you won't see the question if you added it over SSH.

## A machine's page

- **Overview** has charts of CPU, memory and disk use, with the machine's projects and usage.
- **Repos** lists the repos on the machine, if **Repositories** is on.
- **Settings** has its name, group, icon, purpose, features, folders and which disk to show.

### Choose what each machine is used for

A server may never hold repos or run coding agents. In its settings, turn off what it doesn't need:

- **Repositories**: the agent stops looking for repos, and the machine leaves Repos and the lists of places to clone to. Its archived repos, and its deleted branches and stashes in Trash, are hidden until you turn this on again.
- **Agent sessions**: the hub stops collecting the machine's sessions, usage and plan limits. Sessions it already collected stay.

Nothing on the machine is deleted. **Purpose** is a label on the machine's page. Changing it later doesn't turn anything on or off.

### Choose which disk Fleet shows

On Linux, the agent reports every local disk that's mounted and every ZFS pool, apart from those used only to start the computer. On a Mac, it reports the startup disk. The machine's page lists them when there is more than one.

Fleet adds a machine's disks together. To show the fullest disk or a particular one instead, change **Disk use** in the machine's settings. Fleet warns you about a disk that's nearly full whichever you choose.

### Choose where it looks for repos

When **Repositories** is on, the agent searches `~/Projects`, `~/projects`, `~/code`, `~/src` and `~/dev`, up to five folders deep. To use other folders, change **Repository folders** in the machine's settings.

To archive repos you're finished with, set an **Archive folder** there too.

## Choose what the hub can do

You decide what the hub can ask each computer's agent to do. Everything is allowed by default.

| Permission | What it allows                                                        |
| ---------- | --------------------------------------------------------------------- |
| `git`      | Fetch, pull, clone, switch branches and stash                         |
| `cleanup`  | Archive, move to the trash and delete                                 |
| `update`   | Update the agent to the hub's version                                 |
| `sessions` | Collect coding agent sessions and [plan limits](usage.md#plan-limits) |

Change them on the computer itself:

```sh
fleetfrog deny cleanup
fleetfrog allow cleanup
fleetfrog status
```

The hub can never send its own commands. It can only ask for the actions above, and the agent checks each one before it runs. The agent keeps a log of them that the hub can't change:

- Linux: `~/.local/state/fleetfrog/actions.log`
- macOS: `~/Library/Logs/FleetFrog/actions.log`

## Update an agent

Each agent should run the same version as the hub. When one is behind, Fleet shows a button to update it. You can also run `fleetfrog update` on the computer.

## Reconnect or remove a machine

If the hub's address changed or you reinstalled the computer, open its settings and choose **Pair again**. It keeps its name, settings and history.

**Remove machine** in its settings disconnects the agent and deletes the machine's settings and performance history. Its sessions stay on the hub, and nothing on the computer is deleted. To remove the agent from the computer as well, run:

```sh
fleetfrog service uninstall
rm ~/.local/bin/fleetfrog
```
