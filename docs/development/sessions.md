# Sessions

How the agent collects sessions and how the hub stores, matches and titles them. [Usage](usage.md) covers tokens and costs, and [Session formats](session-formats.md) covers what DeepSeek Harness and Grok Build write to disk.

## Collecting

1. The agent checks its own `sessions` permission and which tools the hub has turned on for the machine. Then it lists session files, newest first.
2. It reads each file from where it stopped last time. It leaves out thinking and attachments and replaces credentials it recognises. When it withholds something, it records a gap.
3. It sends `HistoryBatch` requests from the [agent protocol](../../packages/protocol/src/agent/rpcs.ts), one at a time.
4. In one transaction, the hub checks the machine's owner, the tool's switch, whether the session was deleted and the expected position, then saves the events. It confirms the batch after the commit.
5. When a file no longer continues what the hub holds, the agent sends the session again from the start, and the hub overwrites its events in place. The hub refuses a replacement with fewer events.

A machine belongs to the account that created its pairing code, and so do its sessions. When two machines hold the same session, the first to upload it keeps it until that machine is removed.

When you change how the agent reads or filters sessions, raise `PARSER_VERSION` in [`record.rs`](../../apps/agent/src/history/record.rs) so it reads every file again.

## Session IDs

Use a session's FleetFrog ID for every read and deletion. It stays the same after a move or a restore.

- Codex keeps its own ID.
- A Claude Code ID can match a Codex one, so the [hub](../../apps/hub/src/history/historyIngest.ts) hashes `fleetfrog:claude-code:` and the lowercase UUID with SHA-256 and makes a version 8 UUID from the first 16 bytes.
- A subagent's ID hashes `fleetfrog`, the tool, the parent's original ID and the subagent's ID, separated by colons.

## Matching a project

The agent sends the folder and repository a session started in, and the [hub](../../apps/hub/src/history/matchSessions.ts) works out the project. The deepest matching folder in a project's links wins, then the project that links the repository. When projects match equally, the session keeps the project it had, or none.

Sessions are matched again whenever a project's links change, unless the owner moved them. A session and its subagents always share a project.

## Who can read a session

The owner can read all of their sessions. A client needs permission to read sessions, and access to every project the session has been in. The hub checks this before search, paging and totals. A session outside every project is visible only to the owner and to clients with all projects.

Keep private data out of the fleet feed, which everyone on the hub can see.

## Searching

Search matches literal text with a PostgreSQL trigram index. Wildcards in the phrase count as ordinary characters. Words split across two uploaded parts of a result must still match, so the hub joins the parts before it indexes them.

## Tool calls and Executor references

To follow a recording from a result to its call, match the exact call ID within the owner's session. Calls can overlap and finish in any order. The hub links a pair only when the recording contains one call and one later result for that ID. A later import can complete a pair or make it ambiguous. The hub checks the whole session for the IDs on each requested page, without fetching other pages of text.

The [hub](../../apps/hub/src/history/executorCalls.ts) also looks for [Executor call references](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/apps/docs/content/activity.md#look-up-a-call-reference) in completed tool results. A call ID in a recording pairs a request with its result. One such result can contain several Executor references, even when the matching request is missing. A saved copy of a result can contain the same references. They identify calls to look up in Executor. They do not verify who made a call.

The hub checks the complete cleaned result when reading a page, including when the reader opens a later part of that result. It recognises [completed responses](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/packages/mcp/src/contracts/execute.ts#L202-L257) up to 512 KiB with at most 100 tool calls. This limits the extra text the hub reads from Postgres to 10 MiB per 20-event page. It skips the [Codex timing header](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/tools/context.rs#L240-L259) when reading the response. The recording and search offsets stay unchanged.

The hub reads references from unsuccessful calls and the error's call log. It ignores the returned value, approval links and diagnostic trace IDs. The agent redacts a whole result that holds a private key, including its references, before upload.

## Titles and what started a session

The hub works out each session's title and starter once, when events arrive, and every list, search and client reads the saved answer. The [session describer](../../apps/hub/src/history/sessionDescriber.ts) checks every two seconds for sessions with events it hasn't read. A title can be missing or out of date until the describer reaches it. It reads the most recently active sessions first.

A title is the opening of the first request, after removing the text an app or tool put in front of it. A title an agent gives its own session through an app replaces it.

A session can start another in two ways. `parent` is the link a tool records for its own subagents. `started_by` is a session the hub matched because an app such as T3 Code passed on the prompt. Lists nest both. Everything that follows `parent` ignores `started_by`: a session's cost and usage include its subagents only, and moving, sharing and purging a session leave the sessions it started through an app alone.

A prompt can name any thread, so the hub treats the name as a claim to check. It saves the claimed thread as the session's `sender`. A session proves which thread it ran in when the result of an app's own tool names exactly one thread as the caller's. Codex can call tools from a script, and its result holds everything the script printed. The hub therefore reads a tool from a script only when the script names it once, outside strings, templates and comments. The hub links the two only when all of these hold:

- Both sessions belong to the same owner.
- Exactly one of the thread's sessions had already responded before the new session started, and was still active then. Copies of a conversation can share a thread, so more than one can qualify.
- The starter responded strictly earlier than the new session began, which rules out loops.

Otherwise the session stays at the top level with `startedBy.session` set to null. A later upload can supply the missing evidence. Someone who can't read the starter sees the same null, so a link never reveals a session or its title.

Each app's wording is behind [`SessionApp`](../../apps/hub/src/history/apps/sessionApp.ts), which removes a prompt's wrapper and reads a thread ID or title from a tool call. To support another app, add a file beside `t3Code.ts` and list it in `sessionApps.ts`. If the rules for titles or starters change, add a migration that sets `read_events` to 0 so the hub reads every session again.

## What a session saved

The hub links a record, a problem report or a Library version to the session that saved it. The proof is the receipt in the save's reply, which [`receiptSources.ts`](../../apps/hub/src/history/receiptSources.ts) reads from tool results as they arrive.

An agent that saves from a script often prints only part of the reply, so no session holds the receipt. Then [`saveWriters.ts`](../../apps/hub/src/history/saveWriters.ts) looks for the tool call that wrote what was saved:

- The call ran between 10 minutes before the save and 30 seconds after it, which allows for clocks that differ. A call with no time never counts, so Grok Build sessions aren't linked this way.
- It contains the title of a record, a new problem or a new Library item, or the workaround of a repeated problem report. For a new version of an existing item, it contains the item's ID and an expected version, because a call that only reads the item has no expected version.
- Backslashes and quotes are ignored on both sides, so text escaped inside JSON or a program still matches. Text shorter than 16 characters proves too little and never matches.

Something saved in the dashboard has no session, so it's never matched. Neither is a fix, because nothing shows the session that made it.

Two passes find these calls, and either order of arrival works. When the hub reads a session's new events, it compares them with what was saved while the session ran. Every two seconds, it also searches the collected calls once for each new save, then sets `writer_searched`. Each match is stored beside the receipts in `history_events.record_receipts`, so deleting a session or sending it again treats both alike.

The link itself is worked out on each read. A receipt always beats matching text, copies of one conversation count once and link the earliest that holds the proof, and more than one conversation means no link. A link can still be wrong when another session wrote the same text in those 10 minutes and the session that saved it wasn't collected, or didn't write the text itself, such as when one agent writes a file that another saves.

## Copies of a conversation

An app can carry a conversation on in a copy. T3 Code prepares the compaction of a long Claude conversation in a fork, then switches to it, so one thread can leave dozens of sessions with the same start. FleetFrog shows them as one session, with the latest in front.

The [copy finder](../../apps/hub/src/history/copies/copyFinder.ts) checks every two seconds for sessions whose events it hasn't compared. A session is an earlier copy of another when all of these hold:

- They have the same owner, agent, machine and start time, to the millisecond, and neither is a subagent.
- Their first dated reply or tool call is the same.
- The later one has every reply and every tool call of the earlier one. Replies match by text, counting repeats, and calls by ID.

A reply or call of its own makes a session a fork, and it keeps its own row. A prompt, notice or tool result of its own doesn't, because an app can interrupt a prompt or trim a result as it switches. The hub saves which session is the latest in `copy_of`, and the positions of the entries the latest doesn't have in `unshared`. An earlier copy always points straight at the latest. When a session gets more events, the hub compares it again, so a copy that someone continues separately becomes a fork. When a new copy takes the front, the hub compares every earlier copy with it, and one it no longer covers gets its own row. An entry leaves `unshared` once the latest copy has it too, such as a prompt sent again.

Codex gives a fork new times, so its forks never match this way.

- **Lists, counts and search.** The latest copy stands for the conversation. An earlier copy appears only for text in its `unshared` entries, once. Search within one session covers all of it.
- **Links.** A link to an earlier copy opens that copy, with a link to the latest. The latest links to every earlier copy and to what only that copy holds, and `history-timeline` returns their IDs as `earlierCopies`.
- **Access.** The hub hides an earlier copy only from someone who can read the latest one. Anyone else sees each copy they can read as its own session, and nothing says that another exists.
- **What it started.** Sessions started from any copy sit beneath the conversation.
- **Cost.** The header, a started session's row and the top sessions in Usage add up the copies the reader can see. The timeline covers one copy, so what an earlier prompt cost can be in an earlier copy's timeline. The header also counts copies that are still waiting for comparison.
- **Moving and deleting.** Both apply to every copy, with their subagents. A deletion says how many copies it covers, and the hub refuses it if the number has changed. It includes forks that started with the conversation and haven't been compared with it yet, along with their own copies. One can finish uploading before the session it came from. When someone has moved a session, a new copy of it goes to the same project as its first events arrive. Otherwise its own folder or repository decides. Claude Code records a real fork the same way, so that follows a move too. Codex forks don't.

Someone who deletes a conversation that is still going won't see it return, because each new copy names the session it came from and the hub refuses forks of a purged session. The exception is a copy of a copy that arrives first, after a machine was offline while an app made both.

## Deleting

The code calls a deletion a purge. It removes the session's events and everything worked out from them, and leaves a marker with no text so the session isn't collected again. It covers the session's subagents, and the hub refuses later subagents and forks of it. Restoring an older backup brings a purged session back.
