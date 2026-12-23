# Decisions, results and problems

Agreed on 23/12/2026. It answers the "Outcomes" question in the [plan](next.md). Decisions and results are built. So is the dashboard side of [problems](#problems), and the CLI and MCP tools that report them come next. The rest waits for a trial.

## What you get

A project opens on where it stands: the latest results, the decisions still in force and the questions nobody has answered. An agent that starts work on another machine reads the same list first, so it uses the lid that fitted instead of the newest one.

FleetFrog already holds the sessions where all of this was said. What it can't tell is which sentence mattered, so somebody has to mark it. Agents do the marking as they work, and you confirm the few results that only you can judge.

## What gets recorded

A record belongs to one project and is one of four kinds.

| Kind     | Example                                           | Ends when                       |
| -------- | ------------------------------------------------- | ------------------------------- |
| Result   | Lid revision 7 fits the plug with 0.4 mm to spare | A later result replaces it      |
| Decision | Keep 0.4 mm of clearance around the connector     | A later decision replaces it    |
| Problem  | The print script fails unless the spool is loaded | It's fixed or not worth fixing  |
| Question | Does the seal survive a day at 60 °C?             | A decision or result answers it |

Each has a title, an optional explanation, the time, and who recorded it. Records are never edited. A new one names the record it replaces or answers, and the old one stays in the project's history with its reason.

A result also shows the strongest evidence behind it, and the three levels never blur together:

- **Claimed.** An agent said so.
- **Checked.** The record points to a command in a collected session, and FleetFrog shows that command and its output.
- **Confirmed.** You pressed Confirm in the dashboard. No client can do this, whatever its access.

## Problems

Agents often hit something broken in a project, work around it and move on without saying so. The next agent then loses the same time. A problem is something in the project itself that the next agent would hit too, such as a broken script, a misleading guide, a flaky test or a missing step. It isn't the agent's own mistake, and it never holds secrets or private data.

A report says what went wrong, how the agent got around it and, in a few words, what it cost. An agent that hits a known problem adds a report to it instead of making another, and can give a better workaround, which replaces the last one shown. The project page lists the most reported problems first.

Each report is a record of its own, in the same series as the first. FleetFrog counts the reports instead of keeping a total, so two agents reporting at once both count and a retry adds nothing. Each report can also link to its own session. Closing a problem adds a record to the series too.

| Closed as        | By whom                        | When it's reported again       |
| ---------------- | ------------------------------ | ------------------------------ |
| Fixed            | You, or a client that can edit | It reopens                     |
| Not worth fixing | You                            | It stays closed, but it counts |

Only an open problem can be closed, so an agent can't overturn your decision that something isn't worth fixing. Undo removes the closing record and brings back what was there before, but a fix can't be undone once the problem has been reported again. A problem that came back after a fix says so.

Once the agent tools ship, an agent that looks up a project will get the problems it would still hit, with their workarounds. That includes the ones not worth fixing, after the open ones, because those will happen again. It will also be able to read the rest, including fixed ones, to check whether a problem is already known.

Two limits come with this. Someone working from a copy without the fix can reopen a fixed problem. Two agents can also describe the same problem in different words, and then it appears twice until you delete one.

## How a record finds its session

An agent often doesn't know its session ID. The hub gives it a receipt with the project, command and record IDs when it saves a record. FleetFrog looks for that complete `Recorded` reply in collected tool results. A mention of the ID or an `Unchanged` reply from a retry doesn't count.

FleetFrog links the record when one session has the receipt and you can read that session. Two unrelated sessions with the same receipt leave the link blank. If the only collected copy is a tool printing a saved reply, the link can point to that copy.

A fork can upload its parent's replies before the parent catches up. FleetFrog only credits the fork for records made after its first upload. A machine with collection off can still record decisions and results.

## Who can do what

| Action                               | You in the dashboard | Client that can edit | Client that can only read |
| ------------------------------------ | -------------------- | -------------------- | ------------------------- |
| Read records                         | Yes                  | Yes                  | Yes                       |
| Record or replace                    | Yes                  | Yes                  | No                        |
| Confirm a result                     | Yes                  | No                   | No                        |
| Report a problem or mark it as fixed | Yes                  | Yes                  | No                        |
| Mark a problem as not worth fixing   | Yes                  | No                   | No                        |
| Delete a record, or undo a closing   | Yes                  | No                   | No                        |

A client limited to some projects sees only their records. A link to a session follows that session's own access rules, so a record never opens a conversation its reader can't see.

## What could go wrong

- **Too many records.** An agent that records every step makes the list useless. The tool's description asks for a record only when the next person would otherwise get it wrong. The project page shows a handful, and the rest sit in the history.
- **Nobody records anything.** Agents follow tool descriptions unevenly. If a trial week on real projects produces almost nothing, stop there.
- **Confirming becomes a chore.** A result works without confirmation. Confirm appears beside it and never as a badge, a count or a reminder.

## First step

1. Add `record` to the command line and MCP tools, for decisions and results. Return the ones in force from `locate`, which agents already call first.
2. Show them at the top of the project page, with Confirm, and the replaced ones behind "Show earlier".
3. Link each record to its session once the session is collected.

Questions, the check evidence and marks in the session reader come after a trial shows that agents record useful things.

## Decided

1. **Agents record without asking you**, for any client that can edit the project. Asking each time defeats the purpose, and you can delete a bad record.
2. **You confirm only results.** A decision is in force until another replaces it, so confirming it adds nothing.
3. **Agents can mark a problem as fixed** with a short note, because a repeat reopens it and the history stays. Only you can say it isn't worth fixing.
4. **"Where it stands" is the heading on the project page.** It holds decisions and results now, and questions later. Problems have their own list below it, and a project without any shows nothing.
