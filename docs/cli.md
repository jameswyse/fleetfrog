# Use the command line

`fleetfrog-cli` reads your projects, sessions, usage and Library from a terminal or a script. It needs Node 26.

It's separate from `fleetfrog`, which is the [agent that runs on each machine](fleet.md).

## Install or update

Download the version that matches your hub, shown in the account menu. Replace `1.0.0` with it.

```sh
mkdir -p ~/.local/bin
curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v1.0.0/fleetfrog-cli.mjs -o ~/.local/bin/fleetfrog-cli
chmod 755 ~/.local/bin/fleetfrog-cli
fleetfrog-cli --version
```

If your shell can't find it, add `export PATH="$HOME/.local/bin:$PATH"` to `~/.zshrc` or `~/.bashrc`. To check the download's signature, see [Releasing](development/releasing.md#the-signing-key).

Do this again each time you update the hub. Until then, results can include new agent names and Library item kinds that your CLI doesn't yet accept as filters.

## Sign in

[Create a token](mcp.md#use-a-token-instead), then set the hub's address and the token. This prompt keeps the token out of your shell history:

```sh
export FLEETFROG_HUB_URL=https://hub.example.com
printf 'Token: ' && read -rs FLEETFROG_PROJECTS_TOKEN && export FLEETFROG_PROJECTS_TOKEN
```

Tokens start with read access. To let an agent record decisions, report problems or save files, [connect it over MCP](mcp.md#connect-a-client) instead.

## Find your way around

| Command                                 | What it shows                       |
| --------------------------------------- | ----------------------------------- |
| `fleetfrog-cli list`                    | Projects, repos and machines        |
| `fleetfrog-cli machines`                | Machines with their latest readings |
| `fleetfrog-cli guide`                   | How an agent should use FleetFrog   |
| `fleetfrog-cli --help`                  | Every command                       |
| `fleetfrog-cli history-sessions --help` | Every option of one command         |

Results are JSON, so you can pass them to a tool such as `jq`. Only `guide` and `--help` print text. Some answers leave out detail to stay short: `read --worktrees` and `locate --worktrees` list linked worktrees, `machines --machine` gives every reading of one machine, and `library-read --only details` lists every file. If a command fails, it exits with code 1 and says why on standard error.

## Change settings

For a token with **All projects**, turn on **Allow changing settings** in **Settings › Clients**. Run `fleetfrog-cli actions` to list the areas you can change. For example, to check GitHub every 30 minutes, use the revision from the first command in the second.

```sh
fleetfrog-cli actions --area scanning
fleetfrog-cli act --action UpdatePolling --revision "$revision" --input '{"githubSeconds":1800}'
```

If someone changed the settings, read them again before retrying. Use `actions --area prices` for model prices per million tokens and GitHub Actions runner prices per minute, both in US dollars.

## Fetch repo updates

With **All projects** and **Allow repo and machine actions**, list the repos you can fetch. Give a repo key as the target to review its copies.

```sh
fleetfrog-cli actions --area fetch
fleetfrog-cli actions --area fetch --target "$key"
```

Use the revision and inputs from that answer to run `Fetch`. Check the returned batch ID in the `batch` area for progress, skipped copies and cancellation. If a checkout is unavailable, reconnect its drive and rescan the machine.

For `pull` and `clone`, use a repo key or `all`, then choose the copies to pull or the destinations to clone into. Pull only fast-forwards. Clone uses the repo's existing remote and needs a new folder inside a machine's repository folders.

For `switch` and `stash`, give a repo key and choose one checkout. Switch only offers local branches and won't discard changes. Stash includes untracked files. If the machine reports a different branch, commit or set of files to stash, review the checkout again.

For `discard` and `library-item`, `act` changes nothing. It returns a link where you [review and approve the request](mcp.md#approve-a-request), and the `requests` area shows what you decided.

## Projects

Find the project for the repo you're in, with its records and problems:

```sh
fleetfrog-cli locate --remote "$(git config --get remote.origin.url)"
```

Read one project's records, main problems and repos, or all of its problems, using the project's ID:

```sh
fleetfrog-cli read --project "$project"
fleetfrog-cli problems --project "$project"
```

## Sessions and usage

These need a token that can [read sessions](mcp.md#use-a-token-instead). `plan-limits` also needs one for **All projects**.

```sh
fleetfrog-cli history-sessions --text 'connector clearance' --from 2026-12-01
fleetfrog-cli history-sessions --edited src/lid.scad
fleetfrog-cli history-search --session "$session" --text 'connector clearance'
fleetfrog-cli history-session --session "$session"
fleetfrog-cli history-timeline --session "$session"
fleetfrog-cli history-timeline --session "$session" --prompt 12
fleetfrog-cli history-usage --by model
fleetfrog-cli history-activity --by program --split week
fleetfrog-cli history-failures --text 'git push' --from 2026-12-01
fleetfrog-cli plan-limits
```

`history-sessions` finds sessions, and `history-search` finds each match inside one. Lists come back a page at a time. To get the next page, pass the `before` or `after` value from the last one. If an answer includes `searchedTo`, older sessions haven't been searched yet, so pass `before` to keep looking, even if the page is empty.

`history-activity` counts failed, denied and repeated calls. Add `--count turns` to see how turns ended and how often conversations compact. `history-failures` counts why calls failed, such as a missing command or a refused permission, and lists them with what they returned. These reports use the days of your computer's time zone, or of `--time-zone`.

## Library

```sh
fleetfrog-cli library-search --text 'sensor case'
fleetfrog-cli library-read --item "$item"
fleetfrog-cli library-download --item "$item" --version 2 --to ./case
```

Add `--confirmed` to a search to find only items with a result you've confirmed. To find which item and version a file on your computer is, run `library-search --file ./lid.stl`.

## Start a local MCP server

For a client that can only start a local program, run `fleetfrog-cli mcp`. It uses the same access as the token. Set the hub's address and the token in the client's own secret settings.

```json
{
  "mcpServers": {
    "fleetfrog": {
      "command": "/usr/local/bin/node",
      "args": ["/home/alex/.local/bin/fleetfrog-cli", "mcp"]
    }
  }
}
```

Use full paths, because desktop apps don't always share your shell's `PATH`. `node -p process.execPath` and `command -v fleetfrog-cli` print them.
