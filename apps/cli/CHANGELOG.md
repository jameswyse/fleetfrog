# @fleetfrog/cli

## 1.3.0

### Minor Changes

- Searching the Library now puts the best matches first and shows the line that matched, for people and agents. Your words can be anywhere in an item, and the code inside a web page no longer counts as a match. ([#412](https://github.com/jameswyse/fleetfrog/pull/412))
- Usage shows what each branch cost, with a link to its pull request. `history-usage` groups by branch too. ([#470](https://github.com/jameswyse/fleetfrog/pull/470))
- A hub or agent built from source shows the commit it was built from beside its version, such as `1.2.0 (62ffe9baa)`. The `machines` tool and command give the commit too. A released version looks the same as before. ([#501](https://github.com/jameswyse/fleetfrog/pull/501))
- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Usage shows what each repository cost, including work outside a project. Choose **Repository** above the chart, or pick one in the **Filter** menu. Agents can ask for the same with `history-usage`. ([#389](https://github.com/jameswyse/fleetfrog/pull/389))
- `history-activity` links each example to its place in the session, and `plan-limits` names every window as the Usage page does, such as "5 hours" or "Week". ([#453](https://github.com/jameswyse/fleetfrog/pull/453))
- Agents give a link that always opens the newest version of a Library item, unless they were asked about an exact version. ([#435](https://github.com/jameswyse/fleetfrog/pull/435))
- Find the sessions that edited a file, from the Sessions filter, a session's list of edited files or `history-sessions`. A session also links to the others in its folder. ([#451](https://github.com/jameswyse/fleetfrog/pull/451))
- Library items can go in folders inside their project, and the ones you open most can be pinned to the top. Agents see a project's folders and pins, and can move, rename and pin items with `library-edit`. ([#441](https://github.com/jameswyse/fleetfrog/pull/441))
- `history-failures` counts why tool calls failed, such as a missing command, a refused permission or a failed test, with an example of each. `history-activity` can group by `reason`. ([#418](https://github.com/jameswyse/fleetfrog/pull/418))
- See your Antigravity plan limits on the Limits page and with `plan-limits`, from machines that have both T3 Code and `agy`. Update `fleetfrog-cli` as well, because earlier versions can't show any plan limits once a machine reports Antigravity's. ([#512](https://github.com/jameswyse/fleetfrog/pull/512))
- Tell agents when a plan limit may run out, as Usage does.
- Ask an agent connected to FleetFrog, or `fleetfrog-cli machines --machine <id>`, which coding agents a computer has installed and their versions. Update the hub first, then the FleetFrog agent on that computer. ([#521](https://github.com/jameswyse/fleetfrog/pull/521))
- A decision recorded about a Library item now shows on that item, and agents read it with the item. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Archive a Library item that's been replaced or turned out to be wrong, so people and agents stop finding it. Say what replaces it, and the old item links to the new one. To see archived items, choose **Archived** in the **Filter** menu. Agents can archive and restore items too. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Agents can find which Library item and version a file is. `library-search` takes the file's SHA-256 checksum, and `fleetfrog-cli library-search` takes its path with `--file`. ([#476](https://github.com/jameswyse/fleetfrog/pull/476))
- `history-timeline` takes `prompt` to show one prompt's steps, and how long the model, tools, subagents and waiting for you each took. `history-usage` shows how much of a session's cost was its subagents. ([#432](https://github.com/jameswyse/fleetfrog/pull/432))
- An agent that saves a new Library item is told about items with a similar title in the same project, so it can archive one its work replaces. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))

### Patch Changes

- `history-usage` and `history-timeline` tell agents that a cost may use a price an admin set. ([#430](https://github.com/jameswyse/fleetfrog/pull/430))
- Keep sessions, plan limits and Library items from newer hubs when the CLI sees a new agent or item kind. Suggest updating fleetfrog-cli if it cannot read a reply. ([#550](https://github.com/jameswyse/fleetfrog/pull/550))
- Name a flag that a command does not have, and say `SavedToLibrary` once `library-save` has finished. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))
- Say that a `before` value is wrong, instead of that the hub did not answer. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))
- Searching sessions also finds a session by its title. ([#407](https://github.com/jameswyse/fleetfrog/pull/407))
- Refuse Library files that belong in a `.git` folder. ([#416](https://github.com/jameswyse/fleetfrog/pull/416))
- A patch in a session, its timeline and `history-failures` names the first file it changes and how many more, instead of showing the start of the patch. ([#487](https://github.com/jameswyse/fleetfrog/pull/487))
- Give agents shorter answers. `read` and `locate` leave out linked worktrees, `machines` compares the figures that matter, and `library-read` lists the first 20 files. Each can still return everything.
- Give every tool the same argument names, `project` and `machine`. The old names, `projectId` and `machineId`, still work. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))

## 1.2.0

No changes in this release.

## 1.1.0

### Minor Changes

- A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Searching sessions is much faster with a large history, usually under two seconds. When a search would take longer, it shows what it has found and how far back it looked, and **Search older sessions** carries on. For agents, `history-sessions` and `history-search` return `searchedTo` when that happens. The first start after this update can take several minutes if you have a large history, while the hub rebuilds its search index. ([#282](https://github.com/jameswyse/fleetfrog/pull/282))
- Agents can count how agents work with `history-activity`: which tools and commands fail, time out, are denied or are run again, how agents and models compare, and how often conversations compact. `history-failures` lists the calls that failed, with what each one ran and returned. After the upgrade, the hub prepares your existing sessions in the background, newest first. ([#310](https://github.com/jameswyse/fleetfrog/pull/310))
- Choose what FleetFrog does with each machine. Turn off **Repositories** or **Agent sessions** in a machine's settings, and the machine leaves the pages, columns and lists for that feature. Its collected sessions and saved folders stay. You can also give a machine a purpose, such as Server or Storage. When you add a machine, its purpose turns the features on or off for you. ([#272](https://github.com/jameswyse/fleetfrog/pull/272))
- Add links to a machine, such as its page in Beszel or Proxmox, its router or a runbook. Add them under **Links** in the machine's settings, and open them from the top of its page. Agents see them too. ([#305](https://github.com/jameswyse/fleetfrog/pull/305))
- An agent or script that knows a project's ID can read its decisions, results and problems with `read`. Before, only `locate` returned them. ([#314](https://github.com/jameswyse/fleetfrog/pull/314))
- `history-search` can search what was said between two days, with `from` and `to`. ([#318](https://github.com/jameswyse/fleetfrog/pull/318))
- `history-session` says which tool calls failed and where the agent compacted the conversation. It marks the failures the tool recorded, to tell them from those FleetFrog guessed from the output. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- `fleetfrog-cli --help` lists each command on one line. When a command fails, nothing goes to standard output, and the message says when an ID wasn't found or the hub couldn't be reached. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))
- `history-usage` answers are much shorter, so they use less of an agent's context. `topSessions` is one list instead of two, set `by` to `agent` for the totals that were in `agents`, and pass `series` for each group's tokens and cost over time. ([#326](https://github.com/jameswyse/fleetfrog/pull/326))
- Ask an agent which repos have work that isn't committed or pushed, on every machine. The new `repos` tool and command list those copies, and `read` and `locate` now show the state of each copy. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))
- Search sessions for only what a person, an agent or a tool wrote with `saidBy`. `history-search` in one session now starts from the newest match and gives each match's time. `history-usage` names projects and machines and links to its top sessions, and `machines` shows which version of FleetFrog each one runs. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))
- When T3 Code has copied a conversation, the Timeline tab and `history-timeline` show what each prompt used across every copy, and the total matches Usage. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))

### Patch Changes

- Each command's `--help` lists the values a flag accepts, and an error suggests the flag you may have meant. ([#314](https://github.com/jameswyse/fleetfrog/pull/314))
- `fleetfrog-cli library-save` refuses more than 1,000 files straight away, instead of reading them all first. ([#285](https://github.com/jameswyse/fleetfrog/pull/285))
- The help for each `fleetfrog-cli` command gives the largest `--limit` it accepts. ([#291](https://github.com/jameswyse/fleetfrog/pull/291))
- Links to a message in a session keep working after the session is read again. ([#316](https://github.com/jameswyse/fleetfrog/pull/316))
- You can add a problem without a workaround, and agents can report one before they've found a way past it. In Projects, **Filter** now finds projects with open problems. The filter that was called **Problems** is now **Repo problems**, because it finds repositories that need attention. Update `fleetfrog-cli` along with the hub, because the earlier version can't read a project that has a problem without a workaround. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Search inside an open session, and step through every place the text appears. The count now includes each place, not each message. A search result opened in a new tab, or reloaded, keeps the matching words highlighted, and so does a link an agent gives you to something it found. A session's own page shows its whole title. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- Records, problems and Library versions link to the session that saved them more often. When an agent saves from a script and hides the reply, FleetFrog now finds the session by the text it wrote. Things saved before this update get their links too. When FleetFrog can't tell which session saved a Library item, the item now says so. ([#275](https://github.com/jameswyse/fleetfrog/pull/275))
- `history-usage` says which days and time zone it covered. ([#320](https://github.com/jameswyse/fleetfrog/pull/320))
- In Usage, a session that cost more over its whole life than in the chosen dates shows both amounts. `history-usage` returns the whole cost as `wholeCost`. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

### Minor Changes

- Keep the files your agents finish, such as reports, images and 3D models, in the Library. It keeps every version, links each item to its project and session, and holds deleted items for 30 days. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Let your agents use FleetFrog over [MCP](https://github.com/jameswyse/fleetfrog/blob/main/docs/mcp.md) or with [fleetfrog-cli](https://github.com/jameswyse/fleetfrog/blob/main/docs/cli.md). They can pick up a project's decisions and known problems, search earlier sessions and save files. You choose what each client can see and change, and can revoke it at any time. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Bring a project's repos, folders, services and sessions together, whichever machine or tool the work happened on. Its page shows its repos on each machine, the decisions and results that still apply, open problems, recent sessions and usage. You and your agents can both add to it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Find and read your Codex, Claude Code, DeepSeek Harness and Grok Build sessions from every machine. Search their messages and tool calls, and see where a session's time and cost went and which session started which. The agent hides the credentials it recognises before a session leaves the machine. Collection is on by default. To keep a machine's sessions on it, run `fleetfrog deny sessions` there before you pair it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- See what your agents' work would cost at API list prices by project, machine, model, agent or day, and how much of each Claude, Codex and Grok Build plan you've used. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
