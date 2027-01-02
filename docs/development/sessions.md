# Sessions

How the agent collects sessions and how the hub stores, matches and titles them. [Usage](usage.md) covers tokens and costs, and [Session formats](session-formats.md) covers what DeepSeek Harness, Grok Build, Pi, OpenCode, Kimi Code, Antigravity and ZCode write to disk.

## Collecting

1. The agent checks its own `sessions` permission and which tools the hub has turned on for the machine. Then it lists session files, sends what they gained and waits a minute before it does that again. While a dashboard is on screen it waits 5 seconds, or up to 15 when the last round took over half a second. Files that changed in the last 10 minutes go first, then the rest, newest first.
2. It checks the file's inode, size, modification time and change time before reusing the transcript or the list of folders the session visited. A rewrite can restore the modification time, but the file system sets the change time. It checks files with recent or future change times again on the next pass. When a log grows, the agent can continue from where it stopped. It leaves out thinking and attachments and replaces credentials it recognises. When it withholds something, it records a gap. It keeps the beginning of a text over 8 MB and says how much it omitted.
3. It sends `HistoryBatch` requests from the [agent protocol](../../packages/protocol/src/agent/rpcs.ts), one at a time. The [pace](../../apps/agent/src/history/pace.rs) sets each batch's size from how long the last reply took, so an upload never holds up the connection for long. When the hub says it can read compressed messages, the agent compresses them with [zstd](https://github.com/facebook/zstd), so each batch holds more text. After 15 seconds, a long upload stops at the end of a batch so the agent can list files again. It carries on from the last batch the hub confirmed.
4. In one transaction, the hub checks the machine's owner, the tool's switch, whether the session was deleted and the expected position, then saves the events. It confirms the batch after the commit.
5. When a file no longer continues what the hub holds, the agent sends the session again from the start. The hub refuses a replacement with fewer events, and keeps the transcript it has until the [new one has arrived](#replacing-a-transcript). After an append or a pause in an active log, the agent compares the last 64 KiB it read. It reads the whole log again after ten quiet minutes to find earlier edits. With private folders, it also checks a digest of every row already screened for folder names before it continues. [`worked_folders.rs`](../../apps/agent/src/history/worked_folders.rs) finds the folders that each tool records for a session and its commands. When you make it recognise another one, have `PrivateSessions::load` read the affected tools' files again, as it does for `checked_commands`. As it prepares a batch, it stops if a row names a folder it has not checked yet. On a file system with coarse timestamps, it checks recently changed rows again before sending a batch.

For Claude Code, the agent checks each project's session logs and looks through every level of a session's `subagents` folder. It skips the `tool-results` folder beside `subagents`, where Claude Code saves large tool outputs.

A machine belongs to the account that created its pairing code, and so do its sessions. When two machines hold the same session, the first to upload it keeps it until that machine is removed. The hub logs the number of sessions it refuses for this reason in each position request or initial upload, with the requesting machine and tool.

When you change how the agent reads or filters sessions, raise [`parser_version`](../../apps/agent/src/history/transcript.rs) for the affected tools so it reads their files again. It sends only the sessions whose events changed.

When you add an event kind or field that an older hub would refuse, raise `eventVersion` in [`history.ts`](../../packages/protocol/src/agent/history.ts). The hub sends it with the positions it holds, and [`EventForm`](../../apps/agent/src/history/transcript.rs) writes events in a form that hub can read. After the hub is updated, the agent sends the sessions that differ.

### Logs that disappear

A log can be deleted before the hub has all of it, such as when a tool clears out old sessions. The hub then holds fewer events than `target`, and nothing more can arrive.

A hub that closes these sessions sends `missingSessionSeconds` in `Configure`. The agent sends `ReportMissingSessions` for each tool six times in that period, and the hub replies with the recordings from that machine it still waits for. The [agent](../../apps/agent/src/history/missing.rs) reports a recording once its log has been absent from every listing for the whole period. The period starts when the agent first finds the log absent, and starts again each time the agent connects to the hub. It reports only in a pass that read all of the tool's session folders: at least one exists, none of them or the folders above them failed to open, and every folder inside was listed. So a folder that isn't mounted or can't be read is never taken for a deleted log, and the agent's log says once that it can't tell which of that tool's sessions were deleted. The agent compares with every log it finds, including those in private folders, so leaving a folder out of collection doesn't end its sessions. It checks only Codex, Claude Code, DeepSeek Harness and Pi, where each session is one log file.

The [hub](../../apps/hub/src/history/closeMissingSessions.ts) sets `ended_short` and keeps `target`. The copy finder and Insights treat a session that ended short like a complete one, through [`isFinished`](../../apps/hub/src/history/sessionProgress.ts). The next batch for the session clears `ended_short`, so a log that comes back is collected as usual. Readers get both `incomplete` and `endedShort`.

### Locks during collection

The hub checks sign-in and locks the user row before it waits for history. Position requests, first batches, activity and titles take the [owner's history lock](../../apps/hub/src/history/lockHistory.ts). A continuation skips that lock. The hub locks the existing session rows the report targets before it [locks the machine row](../../apps/hub/src/history/lockCollectionOwner.ts) and checks the owner and collection switches again.

A machine can report its status or stop collecting while an upload waits for those history locks. Once the hub accepts the upload, the checks hold until the transaction ends. Status updates can still wait while the hub writes the report or updates related sessions, such as copies and subagents.

The owner lock protects decisions that can affect several sessions. Two machines can try to claim the same session before it has a row. Deleting or replacing a session can change its copies, project, usage and the threads linked to other sessions. A title or activity update can tell the hub to read a session again while it is working out those links. The hub makes these changes one at a time for each owner.

The timeline and prompt totals read a [repeatable read snapshot](../../apps/hub/src/history/historyHandlers.ts). They can read the last committed recording while an upload changes it. The hub still locks the client's grant when it checks access. Reads that can see a different version of the recording on each query also [lock the session](../../apps/hub/src/history/openSession.ts) so the events match the session the hub checked.

## Replacing a transcript

The hub saves a transcript sent again in `history_replacements` and its tables, where nothing reads it. An interrupted upload continues there. Once every event has arrived, the [transcript replacer](../../apps/hub/src/history/replacements/transcriptReplacer.ts) swaps it in with one transaction, which also marks the session's title and copies to be worked out again, and asks the agent for its activity again. Until that arrives, the activity the hub has moves with the events it describes. If the new transcript doesn't have those events at their new places, the hub stops using that activity. The hub makes one swap at a time. The upload waits up to 15 seconds for its swap, which carries on after that. A replacement that gets nothing for a day is removed.

New events can push later ones along. The swap compares the two transcripts and saves [how far each part moved](../../apps/hub/src/history/replacements/findMoves.ts) in `history_sessions.moves`, a list with an entry for each time events moved. Its length is the session's `numbering`. A link includes the numbering it was made with, and [`currentOrdinal`](../../packages/protocol/src/domain/eventMoves.ts) turns its position into the current one. A link without a numbering uses the first.

## Activity

Beside the transcript, the agent reads how the coding agent worked: turns, responses, tool outcomes, compactions, subagents, settings and queued messages. [`sessionActivity.ts`](../../packages/protocol/src/domain/sessionActivity.ts) lists each kind of row, and [`activity`](../../apps/agent/src/history/activity) has a reader for each tool.

- **Rows.** A row has a kind and a key from the log, such as a call ID, so sending it again replaces it. `event` points at the transcript event it describes. The agent sends a row once its facts are final.
- **What has no row.** A row holds only what the transcript doesn't. A successful call needs no row if the transcript already gives its result and finish time and there are no extra details. When the log doesn't say how a call went, the agent sends a row without an outcome.
- **Lines.** A changed file's `line` is where an edit began in the file, which numbers its lines in the dashboard. A reader sends it only when the log proves it, because a wrong number is worse than none.
- **Position.** The agent and hub agree on how many transcript events the activity covers, how many rows have been sent and a hash of them. A row can only join the transcript the hub holds, so activity waits until the transcript is up to date.
- **Rewritten logs.** When a session's transcript starts again, the agent sends its activity again from the start. [Replacing a transcript](#replacing-a-transcript) explains what happens to the earlier rows. When the hub stops using a row, it removes `event`, because the same call ID could now name a different call.
- **Rereading.** When you change what a reader records, raise the version for the affected tools in [`activity/mod.rs`](../../apps/agent/src/history/activity/mod.rs). The agent rereads a few logs at a time and sends only their activity. If a log is already gone, the hub keeps its old activity. The [hub applies each batch](../../apps/hub/src/history/activity/saveActivity.ts) as it arrives. It keeps earlier rows and the results they cover until the last batch, then removes any rows the agent didn't send again.
- **New row types.** A row type the reader doesn't know becomes an `unread` row with its name and the tool's version, and nothing else from it.

Conversation, Timeline and the `history` tools ask activity whether a call failed. A call without a row succeeded when activity covers its result. Otherwise, or when its row has no outcome, the hub [guesses from the result's text](../../apps/hub/src/history/toolFailure.ts). `recorded` on a failure tells the two apart.

The summary a compaction leaves is a `compaction` event, which never counts as a prompt. Older agents send it as `user`, and it stops counting as a prompt when its activity arrives.

`insights-show` and `insights-failures` read calls from `history_tool_calls`, which the hub [prepares in the background](../../apps/hub/src/history/activity/callPreparer.ts) from the transcript and its activity. For Insights, the same pass records call durations and fills in the model, time in tools and usage on each turn in `history_activity`. When either input changes, the answer leaves the session out and counts it in `uncounted` until it's prepared again. During a partial activity reread, call and skill reports keep using the last rows prepared for the same transcript. The rows don't say who can read them or which calls are copies. Each question decides both, so nobody learns that a session they can't open exists. For tool counts, a shell command contributes only the [programs and subcommands in it](../../apps/hub/src/history/activity/shellPrograms.ts) that are in fixed lists, because anything else could be private. `reason` is [why a call didn't succeed](../../apps/hub/src/history/activity/failureReason.ts), or null when nothing in its exit code, error, result or programs says. The same pass records recognised skill loads in `history_skill_loads`, including names from `SKILL.md` paths, character counts and repeat status. It keeps no extra copy of the instructions. When you change the program lists, failure reasons, skill recognition or what a row holds, add a migration that clears `calls_prepared_from`. Bump the [report versions](../../apps/hub/src/history/insights/storedInsights.ts) for any Insights figures that change.

When the hub advertises event version 3 or later, the agent uses activity reader 4 for Claude Code. It rereads available logs, including older sessions, and sends sizes without the skill text. Pi, Kimi Code and Antigravity use reader 4 regardless of the hub version. The remaining tools use reader 3.

When a request mentions a skill partway through, Claude Code can record the command and its arguments first, then put the full request and skill instructions in a linked `isMeta` row. The agent takes the request from the first block. It sends the command name and the character count of the second block as skill activity, so Insights can count the load without the instruction text. If the file ends with the command, the next scan checks again for that row. A plain slash command keeps its original form.

A hash of the tool call ID links a size to a successful launch. A slash command needs both a command message and the following skill instructions. Each entry in an `invoked_skills` attachment supplies its own recorded length and counts separately from launches.

## Session IDs

Use a session's FleetFrog ID for every read and deletion. It stays the same after a move or a restore.

- Codex keeps its own ID.
- A Claude Code ID can match a Codex one, so the [hub](../../apps/hub/src/history/historyIngest.ts) hashes `fleetfrog:claude-code:` and the lowercase UUID with SHA-256 and makes a version 8 UUID from the first 16 bytes.
- When a tool gives a recording a separate subagent key, the hub hashes `fleetfrog`, the tool, the recording ID and the subagent key, separated by colons.

## Matching a project

The agent sends the folder and repository a session started in, and the [hub](../../apps/hub/src/history/matchSessions.ts) works out the project. The deepest matching folder in a project's links wins, then the project that links the repository. When projects match equally, the session keeps the project it had, or none.

Sessions are matched again whenever a project's links change, unless the owner moved them. A session and its subagents always share a project.

## Who can read a session

The owner can read all of their sessions. A client needs permission to read sessions, and access to every project the session has been in. The hub checks this before search, paging and totals. A session outside every project is visible only to the owner and to clients with all projects.

Keep private data out of the fleet feed, which everyone on the hub can see.

## Searching

Search matches literal text with a PostgreSQL trigram index. Wildcards count as ordinary characters. After a complete search with no results, the hub can try two to eight distinct words in any order in the same entry. At least one word must have a trigram the index can use. That word sets the snippet and link. The next page keeps the same search mode. Words split across two uploaded parts of a result must still match, so the hub joins the parts before it indexes them.

The index covers each event's session as well as its text. The [hub](../../apps/hub/src/history/newestMatches.ts) searches sessions in the order they're listed, a group at a time, and stops once it has a page. If the first group has no matches, the hub can try the text index across the whole history. If that takes too long, it resumes with the next group. A search that runs long returns what it has found so far, with `searchedTo` saying how far back it got and `before` to carry on from there.

Adding text to the index is the slowest part of storing it, and adding a lot at once costs little more than adding a little. PostgreSQL keeps new text in a list beside the index and reads that list on every search, so an event can be found as soon as it's stored. The [search indexer](../../apps/hub/src/history/searchIndexer.ts) moves the list into the index after every 3 MB of uploads, and once an upload pauses. The upload that reaches 3 MB waits for that to finish. Otherwise the list would keep growing, and each search would take longer to read it.

## Tool calls and Executor references

To follow a recording from a result to its call, match the exact call ID within the owner's session. Calls can overlap and finish in any order. The hub links a pair only when the recording contains one call and one later result for that ID. A later import can complete a pair or make it ambiguous. The hub checks the whole session for the IDs on each requested page, without fetching other pages of text.

The [hub](../../apps/hub/src/history/executorCalls.ts) also looks for [Executor call references](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/apps/docs/content/activity.md#look-up-a-call-reference) in completed tool results. A call ID in a recording pairs a request with its result. One such result can contain several Executor references, even when the matching request is missing. A saved copy of a result can contain the same references. They identify calls to look up in Executor. They do not verify who made a call.

The hub checks the complete cleaned result when reading a page, including when the reader opens a later part of that result. It recognises [completed responses](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/packages/mcp/src/contracts/execute.ts#L202-L257) up to 512 KiB with at most 100 tool calls. This limits the extra text the hub reads from Postgres to 10 MiB per 20-event page. It skips the [Codex timing header](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/tools/context.rs#L240-L259) when reading the response. The recording and search offsets stay unchanged.

The hub reads references from unsuccessful calls and the error's call log. It ignores the returned value, approval links and diagnostic trace IDs. The agent removes a private key from a result and keeps the text around it, including any references.

## Titles, starters and working time

The hub works out each session's title, starter and working time once, when events arrive, and every list, search and client reads the saved answer. The [session describer](../../apps/hub/src/history/sessionDescriber.ts) checks every two seconds for sessions with events it hasn't read. They can be missing or out of date until the describer reaches that session. It reads the most recently active sessions first.

A title is the opening of the first request, after removing the text an app or tool put around it. A title an agent gives its own session through an app replaces it. So does the name a tool recorded, unless an app made that name up from its own ID, as T3 Code does for Grok Build.

Codex, Claude Code, DeepSeek Harness and Pi can name or rename a session at any time, so the agent sends their titles apart from the transcript, in `ReportSessionTitles`. It sends a title once the hub has the whole session, and again when the title changes or the agent reconnects. It reads the title while it reads the session's file, so a session collected by an older agent gets its title after its file next changes, or once that file has then been quiet for ten minutes if the title came before the point that agent had read to. Codex keeps its names in one file, `session_index.jsonl`, so those arrive straight away. These titles rank with the names other tools record, below a title given through an app. A hub that knows the request says so with `savesSessionTitles` in `Configure`.

The title a [T3 Code thread](#t3-code-threads) has now replaces all of these.

A session can start another in several ways. `parent` is the link a tool records for its own subagents. `started_by` is a session the hub matched because an app such as T3 Code passed on the prompt. Lists nest both. Everything that follows `parent` ignores `started_by`: a session's cost and usage include its subagents only, and moving, sharing and purging a session leave the sessions it started through an app alone.

A session in a Claude Code scratchpad can also have a starter. Its path must name a Claude Code session on the same machine and match that session's encoded folder. The session must have responded before the new one began. An explicit folder link or repository takes precedence over the starter's project. The two sessions keep separate usage and deletion controls. Deleting the starter leaves the scratch session in its last inherited project.

For T3 Code, the sender is the thread ID in the app's opening notice. Extra sentences inside the notice, such as the name of the machine receiving a message, are left out of the request.

A prompt can name any thread, so the hub saves that claim as the session's `sender` and checks it. A session proves which thread it ran in when an app's tool result names the caller's thread or a handoff names it. Codex scripts can print as much or as little of a result as they like. The hub reads a result only when the script names the tool once and the result names one thread.

The hub can also link a session directly to the one that sent its opening request, even without a notice. It compares the text passed to the app with the first prompt. The whole shorter text must match the end of the longer one. This covers an introduction added by the app and a Claude Code log that starts partway through a request, at a slash command.

The hub prefers a send that appears in full over one that matches only by its tail. It skips messages under 64 characters, calls without a time or result, failed calls, steering messages and calls made at or after the new session began. Repeated sends from one session count once. Two possible starters or conflicting thread names leave the message unmatched. A copied call with the same ID, machine, tool and session start counts once.

[`history_thread_evidence`](../../apps/hub/src/history/threadEvidence.ts) holds the calls, thread names and request hashes. `history_thread_messages` stores the text once per owner and hash until the last copy disappears. The hub indexes up to 512 bytes of each request, reading from the end. This makes a shared ending a common prefix. Each prefix covers a range of possible longer strings, so a PostgreSQL range index can find matches in either direction. Equal hashes match directly. For different hashes the hub compares each pair of requests once before checking the copies of each send. When a session arrives, changes or disappears, the hub checks the affected senders again. A background pass takes up to 25 sessions and budgets 25,000 events for rereads. A larger session gets a pass of its own.

The hub collects the matching request hashes in an array so PostgreSQL can use the `message_evidence` index to find every copy, including copies outside the batch. A failure recorded on any copy rules out that call. The same checks determine the first successful send and which session started a thread.

When a matching request names a thread, the send also identifies a session that ran in that thread. That can identify the starter of other sessions that name the same thread. The hub looks up the candidates once per thread in a batch, then checks each session's start time separately. When a message is the only evidence, the view shows the T3 title and link only to readers with access to all projects. `historyReader` sets `fleetfrog.history_owner` for that transaction. Without it the view falls back to the session's own title. The hub links them only when all of these hold:

- Both sessions belong to the same owner.
- The starter responded strictly earlier than the new session began, which rules out loops.
- It was the thread's only session still active when the new one began. When none was, because an app can take a while to start a session, it was the last one active.
- No other session ties with it. Copies and forks of a conversation start at the same moment, so they count as one, and the hub links the original.

Otherwise `startedBy.session` is null and the session stays at the top level. Sessions also tie when a thread returns to a provider it used before. If they all still belong to that thread, the list puts the new session beneath the one that was active last. A later upload can supply the missing evidence. Someone who can't read the starter sees the same null, so a link never reveals a session or its title.

Each app's wording is behind [`SessionApp`](../../apps/hub/src/history/apps/sessionApp.ts), which removes a prompt's wrapper, such as T3 Code's `<user_request>` tags with or without a block of instructions, and reads a thread ID or title from a tool call. To support another app, add a file beside `t3Code.ts` and list it in `sessionApps.ts`. If the rules for titles or starters change, add a migration that sets `read_events` to 0 for affected sessions so the hub reads them again in the background.

## T3 Code threads

`t3 thread show <id> --json --messages 0` gives a thread's title and its link in T3 Code. The agent runs it on the machine that recorded the session, so FleetFrog holds no T3 sign-in and reads none of T3's files.

1. While the agent is connected, it sends `ReportT3Code` with T3's version, or null when there's no `t3` command. A hub that knows the request says so with `readsT3Threads` in `Configure`.
2. The hub replies with the [next thread to read](../../apps/hub/src/history/apps/t3CodeThreads.ts), or how long to wait. It chooses from sessions the machine sent, the most recently active first.
3. The [agent](../../apps/agent/src/t3_code.rs) checks that the ID looks like a thread's, runs the command and sends the title and link with its next `ReportT3Code`. It drops everything else in the output, which can include messages. It reads threads only while it may collect sessions, and checks that again right before each read.

Each read starts T3's command, which takes about a second of processor time, so the agent rests for 40 times as long as the read took. The hub asks again after 15 minutes, or after as long as the thread had been quiet when it last asked, whichever is longer, and at least once every 30 days. After a failure the hub waits an hour, then doubles the wait up to 256 hours.

`history_threads` holds the threads a session proved it ran in. A session can move to another thread, so [`placeThreads`](../../apps/hub/src/history/currentThreads.ts) marks one as `current`, from the latest call that named the session's own thread. The hub checks changed sessions and the other sessions in each affected thread. A fork's transcript includes the calls its original made, and those don't count for the fork when the hub also holds the original. Without a current thread, a session has no button and keeps its own title. A [copy](#copies-of-a-conversation) without one takes the thread of another copy, but only when everyone who can read the session can read that copy too.

A thread gets a new session when it moves to another provider, so [`groupThreads`](../../apps/hub/src/history/threadGroups.ts) puts the most recently active one in front and the others beneath it. `listed_under` holds each session's place in the list. `starter` still says what started it, and the header and timeline use that. The session in front takes the place of the thread's first session, so a thread that another agent launched stays beneath that agent. It never takes its own starter's place, because two threads that message each other would then each hide the other. `place_evidence` names the sessions that a place depends on, such as the first session of a launched thread or the sessions that tied. Someone who can't read all of them sees the session in its own row. The copy finder groups a thread again when a copy joins a conversation, and deleting a session makes the hub read the rest of its thread again.

The hub keeps a link only when it's on `app.t3.codes`, where a page offers T3's desktop app, mobile app or website. When T3 no longer has the thread, the hub removes the link and keeps the last title. The button also needs the machine's agent to have found T3 when it last looked.

Stop T3's command with SIGTERM, then wait for it. It signs in for each read and removes that sign-in as it exits, so SIGKILL can leave one behind.

## What a session saved

The hub links a problem report or a Library version to the session whose tool result holds the save's receipt. An agent that saves from a script often hides the receipt, so [`saveWriters.ts`](../../apps/hub/src/history/saveWriters.ts) also looks for a tool call that wrote the same text just before the save. `source.from` is the place of that result or call in the session, and `sessions-show` takes it as `from`. The view `client_saves` says what text to look for.

The hub adds receipt keys directly to the `history_records` index. The hub looks up receipts for each save in a list. A pending list of recent keys would make every lookup scan that list.

A problem keeps a link to the latest readable session that reported it. If a later report has no readable session, `source.earlierReport` is true. Use `reportedBy` and `reportedOrigin` for the latest reporter and keep the session link for the earlier report. This rule also applies separately to each merged problem.

Keep `reportedOrigin` separate from `source`. When no session matches, readers with history access across all projects can see the app name from MCP `clientInfo` and the machine matched at CLI sign-in or renewal. The CLI hashes its sign-in challenge followed by the paired machine ID with SHA-256. On renewal it uses the base64url-encoded SHA-256 digest of the refresh token as the challenge. This lets the hub match its own machines even when the agent and dashboard use different addresses, without disclosing the ID to another hub. The hub stores the app and machine with each save, archive or problem report. The first renewal that identifies a machine also fills in missing machines on that client's entries since sign-in. A later change of machine applies only to new entries. Neither value identifies a session or grants access. The authenticated client ID still identifies who acted.

A wrong link is worse than none, so keep the evidence strict. An ID alone isn't enough, because later sessions read the same item or problem, so a match on an ID also needs a word that only the saving call has. A call with no recorded time never matches, which leaves out Grok Build.

Sessions and saves arrive in either order, so the hub looks for matches when either arrives. It checks new events in one query per batch of sessions. Each session keeps its own time window and range of unread events. The hub also searches collected calls once for each save. If you change what matches, add a migration that sets `writer_searched` to false so the hub searches for earlier saves again. The link is chosen on each read, because a session that arrives later can show that a match proves nothing.

[`sessionSaves.ts`](../../apps/hub/src/history/sessionSaves.ts) reads the same links from the other end, for the **Saved** view of a session. It finds the saves whose keys the session, its earlier copies or its subagents hold, then keeps the ones that `readableSource` links to one of them. So a save is listed only when the save itself links back, and an ambiguous one isn't listed anywhere.

## Reply outcomes and forks

The [outline](../../apps/hub/src/history/readConversation.ts) matches a failed or interrupted turn to the prompt its log names. Codex marks the start of a turn with a notice, so the outline uses the last prompt before the turn ends or the next turn starts. Without the notice, both the turn ID and the recorded time range must match. DeepSeek Harness also ends turns at fork boundaries and token limits. Only explicit errors and interruptions mark a reply. Kimi Code activity before reader 4 combined blocked turns and failures. The agent reads its activity again, and the outline waits for that update before labelling a failure. Turn reports keep the recorded outcomes until the agent refreshes them.

The hub keeps the original session ID when the agent starts or replaces a recording. DeepSeek Harness records this ID for side conversations and some older forks. The outline links to that session only if the reader can open it and it belongs to a different conversation.

## Copies of a conversation

An app can carry a conversation on in a copy. T3 Code prepares the compaction of a long Claude conversation in a fork, then switches to it, so one thread can leave dozens of sessions with the same start. FleetFrog shows them as one session, with the latest in front.

The [copy finder](../../apps/hub/src/history/copies/copyFinder.ts) checks every two seconds for sessions whose events it hasn't compared. A session is an earlier copy of another when all of these hold:

- They have the same owner, agent, machine and start time, to the millisecond, and neither is a subagent.
- Their first dated reply or tool call is the same.
- The later one has every reply and every tool call of the earlier one. Replies match by text, counting repeats, and calls by ID.

A reply or call of its own makes a session a fork, and it keeps its own row. A prompt, notice or tool result of its own doesn't, because an app can interrupt a prompt or trim a result as it switches. The hub saves which session is the latest in `copy_of`, and the positions of the entries the latest doesn't have in `unshared`. An earlier copy always points straight at the latest. When a session gets more events, the hub compares it again, so a copy that someone continues separately becomes a fork. When a new copy takes the front, the hub compares every earlier copy with it, and one it no longer covers gets its own row. An entry leaves `unshared` once the latest copy has it too, such as a prompt sent again.

Codex can give copied messages new times. When a fork names its source, the hub can also compare it with that session and other forks connected through recorded sources on the same machine and in the same project. For these forks the sequence of prompts, replies, instructions, compactions, tool calls and results must match in full, ignoring timestamps and turn IDs. When either session grows or changes project, the hub compares them again. This includes project changes from moving a session, linking a folder or deleting a project that someone moved the sessions into.

- **Lists, counts and search.** The latest copy stands for the conversation. An earlier copy appears only for text in its `unshared` entries, once. Search within one session covers all of it.
- **Links.** A link to an earlier copy opens that copy, with a link to the latest. The latest links to every earlier copy and to what only that copy holds. `sessions-timeline` for an earlier copy names the latest.
- **Access.** The hub hides an earlier copy only from someone who can read the latest one. Anyone else sees each copy they can read as its own session, and nothing says that another exists.
- **What it started.** Sessions started from any copy sit beneath the conversation.
- **Cost.** The header, a started session's row and the top sessions in Usage add up the copies the reader can see. The latest copy's timeline matches prompts across copies by time. For full Codex forks, it matches prompts by position. The hub uses the times in the copy that started a subagent to find which prompt to charge. A prompt that only an earlier copy holds isn't listed there, and what it used counts in the total alone. The timeline of an earlier copy covers only that copy. The header also counts copies that are still waiting for comparison.
- **Moving and deleting.** Both apply to every copy, with their subagents. A deletion says how many copies it covers, and the hub refuses it if the number has changed. It includes forks that started with the conversation and haven't been compared with it yet, along with their own copies. One can finish uploading before the session it came from. When someone has moved a session, a new copy of it goes to the same project as its first events arrive. Otherwise its own folder or repository decides. Claude Code records a real fork the same way, so that follows a move too. Codex forks don't.

Someone who deletes a conversation that is still going won't see it return, because each new copy names the session it came from and the hub refuses forks of a purged session. The exception is a copy of a copy that arrives first, after a machine was offline while an app made both.

## Deleting

The code calls a deletion a purge. It removes the session's events and everything worked out from them, and leaves a marker with no text so the session isn't collected again. It covers the session's subagents, and the hub refuses later subagents and forks of it. Restoring an older backup brings a purged session back.
