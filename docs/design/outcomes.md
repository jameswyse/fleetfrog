# Decisions and results

Proposal, 23/12/2026. Nothing here is built. It answers the "Outcomes" question in the [plan](next.md), and needs a yes, a no or a change to each of the [questions](#questions) before any code.

## What you get

A project opens on where it stands: the latest results, the decisions still in force and the questions nobody has answered. An agent that starts work on another machine reads the same list first, so it uses the lid that fitted instead of the newest one.

FleetFrog already holds the sessions where all of this was said. What it can't tell is which sentence mattered, so somebody has to mark it. The proposal is that agents do the marking as they work, and you confirm the few results that only you can judge.

## What gets recorded

A record belongs to one project and is one of three kinds.

| Kind     | Example                                           | Ends when                       |
| -------- | ------------------------------------------------- | ------------------------------- |
| Result   | Lid revision 7 fits the plug with 0.4 mm to spare | A later result replaces it      |
| Decision | Keep 0.4 mm of clearance around the connector     | A later decision replaces it    |
| Question | Does the seal survive a day at 60 °C?             | A decision or result answers it |

Each has a title, an optional explanation, the time, and who recorded it. Records are never edited. A new one names the record it replaces or answers, and the old one stays in the project's history with its reason.

A result also shows the strongest evidence behind it, and the three levels never blur together:

- **Claimed.** An agent said so.
- **Checked.** The record points to a command in a collected session, and FleetFrog shows that command and its output.
- **Confirmed.** You pressed Confirm in the dashboard. No client can do this, whatever its access.

## How a record finds its session

An agent often doesn't know its own session ID, and asking it for one invites wrong answers. FleetFrog doesn't need to ask. Each record has an ID, the agent's call to record it carries that ID, and the call is part of the session that FleetFrog collects a moment later. Finding the ID in the session links the two exactly, for every client FleetFrog collects.

A machine that isn't collected still records. The entry has no session link, and says so.

The session files support this. In the latest 20,000 MCP calls collected from Claude Code and Codex, every call kept its input. A real `record` call still has to be followed from the agent to the project page.

## Who can do what

| Action            | You in the dashboard | Client that can edit | Client that can only read |
| ----------------- | -------------------- | -------------------- | ------------------------- |
| Read records      | Yes                  | Yes                  | Yes                       |
| Record or replace | Yes                  | Yes                  | No                        |
| Confirm a result  | Yes                  | No                   | No                        |
| Delete a record   | Yes                  | No                   | No                        |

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

## Questions

1. **Should agents record without asking you?** I suggest yes, for any client that can edit the project. Asking each time defeats the purpose, and you can delete a bad record.
2. **Should you confirm only results?** I suggest yes. A decision is in force until another replaces it, so confirming it adds nothing.
3. **Is "Where it stands" the right heading for the project page?** It holds decisions, results and questions. "Decisions and results" is plainer but leaves out the questions.
