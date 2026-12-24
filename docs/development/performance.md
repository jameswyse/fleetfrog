# Measure the agent

People leave the agent running all day, so it should cost next to nothing while nothing changes. Before and after a change to scanning, session collection or the hub connection, build the agent and measure it:

```sh
pnpm --filter @fleetfrog/agent build
pnpm measure:agent
```

To measure another build, such as one of the base branch, add its path: `pnpm measure:agent /path/to/fleetfrog`.

It needs Linux, Docker, Git and `ss`, and takes a few minutes. It starts its own hub and database, and an agent with its own home folder that holds 100 made-up repository copies and 5,110 made-up sessions. It doesn't read your own files or touch an installed agent. `gh`, `claude`, `codex` and `grok` aren't on the agent's `PATH`, so their cost isn't included.

If your temporary folder is held in memory, set `TMPDIR` to a folder on a disk, or "written MB" is always 0.

The agent checks its copies every 30 seconds here instead of every 5 minutes, so an idle minute contains two of those checks and four checks for new session text. The 30 seconds start when a check ends, so a slow build can fit only one. Its "Git runs" are then half what they should be, and you need to measure again. Otherwise "Git runs" and "read MB" barely change between runs. "Fleet open" is a minute with live readings on, so compare it with "idle". The command also prints how many batches of live readings arrived, which is 0 for an agent from before they existed. Processor time depends on what else the machine is doing, so measure both builds close together.
