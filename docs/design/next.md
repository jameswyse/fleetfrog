# What to build next

Written 22/12/2026, after Fleet, Projects, Sessions and Usage reached `v1`. It turns the [product vision](vision.md) and three architecture reviews into an ordered list. Each numbered item is one pull request into `v1`, with its own tests and review.

The vision sets the test: replace your coding tool tomorrow, open another computer, and still have the decisions, files, usage history and instructions that matter. FleetFrog now has the history and the usage. A project doesn't bring them together yet, and an agent can't find its way to one without knowing a folder on a particular machine.

## 1. Protect what is saved

Done.

1. **Project edits and usage counting** ([#123](https://github.com/jameswyse/fleetfrog/pull/123)). A project edit could deadlock with the usage counter and report a failure for a change that was saved. Every write that moves sessions now takes the owner's history lock. Two indexes stop reads of a long session from going through all of it.
2. **Checks that didn't check** ([#125](https://github.com/jameswyse/fleetfrog/pull/125)). The project invariants job searched two commands deep, but breaking a rule takes three, so it passed on broken code. Session events had no shared examples between Rust and TypeScript, so a renamed field would have stopped collection without an error or a log line.

## 2. Picking up a project

1. **Projects from repositories.** Done in [#124](https://github.com/jameswyse/fleetfrog/pull/124). Most collected sessions belong to repositories that aren't in a project. Choose several and each becomes a project that its sessions join.
2. **An agent finds the session.** Done in [#126](https://github.com/jameswyse/fleetfrog/pull/126). The command line and MCP filter sessions by machine, tool, dates and text, and return when each was last active.
3. **An agent finds the project** ([#127](https://github.com/jameswyse/fleetfrog/pull/127)). `locate` needed a machine ID and an absolute path, and an agent doesn't know its machine ID. It now starts from a path, a repository's remote or a Jira key, and returns every match with what matched.
4. **A project opens on its work.** The project page starts with repositories. Put its five latest sessions first, each linked to the reader. A project without any says how sessions join it.
5. **A session without a project.** From a session in the reader, add its repository to a project, so it and later sessions join. The menu says that the repository's other unassigned sessions join too.

Done when an agent in a fresh checkout on a second machine can name the project, find the last session about a topic and read it, using only FleetFrog's tools.

## 3. Repairs from the reviews

1. **Dashboard refreshes.** A failed background refresh replaces a page you're reading with an error. Keep the data and say it's out of date. Stop refetching what was just fetched, and stop polling lists nobody can see.
2. **One way to do each thing in the hub.** Send history requests without tagging, untagging and tagging them again. Fetch provider icons with Effect's HTTP client. Remove what the reviews found unused.

## Decisions to make first

These change what FleetFrog is, or are hard to take back, so they need a decision and usually a concept before any code.

- **Outcomes.** The vision opens a project on confirmed results, decisions and open questions, and keeps an agent's claim, a passing check and your confirmation apart. Who records them, and is it worth the effort of confirming? My suggestion is to let agents record a decision or a result against a session through MCP, and to ask you to confirm only results.
- **Library.** Versions of published files need storage, limits and deletion rules. Outcomes could link to files that stay where they are, which postpones all three.
- **Skills.** Comparing skills across machines needs the agent to read skill folders, which widens what it collects. Start with names and content hashes.
- **Work running now.** Collection reports finished lines, so it can say when a session was last active, but not that it's waiting for you.
- **Export.** A project's links, references, sessions and usage, written by the command line. A documented format is a promise to the people who build on it, so agree on its shape first.
- **Repos by activity and usage.** Each cell in the Repos grid shows Git state today. It could also show when a session last ran there and what it cost. Both come from collected sessions, but they need a control and two cell designs.
- **Shared toolbar controls and saved views.** Sessions, Usage, Projects and Fleet each define their own toolbar controls, date ranges and saved views. Sharing them changes how the pages look.

## Left out

- An inbox of suggested projects. The vision says nothing needs sorting before you can start.
- Parent projects, until someone needs one.
- Importing from other clients. Codex and Claude Code cover the machines in use.
