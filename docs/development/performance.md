# Measure the agent

People leave the agent running all day, so it should cost next to nothing while nothing changes. Before and after a change to scanning, session collection or the hub connection, build the agent and measure it:

```sh
pnpm build --filter=@fleetfrog/agent
pnpm measure:agent
```

To measure another build, such as one of the base branch, add its path: `pnpm measure:agent /path/to/fleetfrog`.

The made-up machine has 100 repository copies and 5,000 Claude Code sessions, plus about 2% as many from Grok Build. To try another size, add `--checkouts 1000` or `--sessions 500`. The second table counts the Git commands that each phase ran.

It needs Linux, Docker, Git and `ss`, and takes a few minutes. It starts its own hub and database, and an agent with its own home folder that holds the made-up repositories and sessions. It doesn't read your own files or touch an installed agent. `gh`, `claude`, `codex` and `grok` aren't on the agent's `PATH`, so their cost isn't included.

If your temporary folder is held in memory, set `TMPDIR` to a folder on a disk, or "written MB" is always 0.

The agent checks its copies every 30 seconds here instead of every 5 minutes, so an idle minute contains two of those checks and one check for new session text. The 30 seconds start when a check ends, so a slow build can fit only one. Before you compare two builds, check that they ran `status` equally often. If they didn't, divide each build's Git numbers by its own `status` count. Otherwise "Git runs" and "read MB" barely change between runs. "Fleet open" is a minute with live readings on, so compare it with "idle". The command also prints how many batches of live readings arrived, which is 0 for an agent from before they existed. "search again" is the full search that runs every half hour. Processor time depends on what else the machine is doing, so measure both builds close together.

Memory depends on how the agent was built. Released Linux agents use musl's allocator, which can hold much less than the glibc one in the agent that `pnpm build` makes, so compare builds made the same way.
