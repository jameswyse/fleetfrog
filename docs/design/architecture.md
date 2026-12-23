# FleetFrog project history

Design proposal, 20/12/2026. History builds on the [projects and resources the owner has chosen](projects.md). Agents collect every session on their machines unless the owner turns a tool off. CLIProxyAPI stays optional.

Search for a phrase from a past debugging session, open the failing tool call, read the correction and inspect the model usage for that session. Turn the source machine off and repeat the search. Add an archived copy of the same session and check that the totals stay the same.

## Privacy and import defaults

- Imported conversations and tool results are private to the importing owner and their permitted clients by default. A client can search all permitted projects in its profile, even when the current task is in a different project.
- Collection is on for every tool on every machine. An admin can turn off one tool on one machine from the dashboard. Running `fleetfrog deny sessions` on a machine stops all collection there. Turning collection off keeps what the hub already has.

## Who owns the history

Give a project a stable identifier. Link it to any number of repositories and working folders, including none. Keep the folder, repository identity and machine observed at capture separate from the editable project assignment. [Discovery replaces checkout rows](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/catalogue/checkoutStore.ts#L64-L76). A fresh scan, a deleted checkout or a retired machine must leave imported history intact.

Use a signed-in FleetFrog account for history. Keep sign-in enabled once the installation holds private data. The [open dashboard](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/dashboard/rpcs.ts#L39-L49) treats anonymous viewers as admins. Only trusted administrators should manage an installation where they can reset other users' passwords. A dashboard admin role alone must never pass a history permission check.

[Pairing identifies a machine](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/pairing/pairingHandlers.ts#L22-L37). A machine belongs to the account that created its pairing offer, and the hub gives that account every session the machine uploads. [Migration 0024](../../apps/hub/src/persistence/migrations/0024_sessionCollection.ts) gives machines paired earlier to the first admin.

Check the owner and client grant on the hub before returning search hits, snippets, usage, exports or evaluation examples. Keep private data out of the shared fleet feed. Moving a session must never silently expand who can read it. A hub operator with access to the underlying database or its backups can still read the stored content.

[Migration 0005](../../apps/hub/src/persistence/migrations/0005_session_projects.ts) keeps the matched project on the session and records a separate assignment when the [owner moves it](codex-history.md#correct-a-sessions-project). A session and its subagents always share a project, so moving one moves them all. Lists, search, the session reader and token totals use the current project. Moving back clears the assignment. A purge clears both project IDs.

The hub checks the destination against the owner's projects and applies the move only if the current project still matches the one the owner saw. A repeat request for the current destination succeeds. A different assignment returns a conflict. The check compares project IDs, so it cannot tell whether another tab moved the session away and back.

[Migration 0006](../../apps/hub/src/persistence/migrations/0006_history_tools.ts) gave each tool its own approval for a checkout. Migration 0024 removed approvals. The agent now sends each session's starting folder and repository, and the [hub](../../apps/hub/src/history/matchSessions.ts) works out the project. The deepest matching folder in a project's links wins, then the project that links the repository. When projects match equally, a session keeps the project it already had, or none. Sessions the owner hasn't moved are matched again whenever a project's links change. A session outside every project is visible only to the owner and clients with all projects.

[Migration 0007](../../apps/hub/src/persistence/migrations/0007_client_projects.ts) preserves existing grants, including their history permissions. A new reader can have all current and future projects or a fixed set of project IDs. Session access is off by default. Enabling it shares eligible sessions from both tools. The hub checks the grant revision when the owner saves or revokes access in the dashboard. A stale tab has to reload the current grant.

The hub records each project a session visits because the same recording can continue after a move. A reader needs all those projects to see any part of the session. This rule applies before search, pagination and usage totals. A purge clears the project list. For sessions moved before this upgrade, the hub knows only the original and current projects at upgrade. It cannot recover intermediate projects.

A [Claude Code session ID](https://code.claude.com/docs/en/cli-reference) can be supplied by the caller. It can match a Codex ID, so FleetFrog keeps the original ID and gives the Claude Code session a separate, stable ID. The [hub](../../apps/hub/src/history/historyIngest.ts) takes the first 16 bytes of SHA-256 over `fleetfrog:claude-code:` and the lowercase UUID, then sets the UUID version to 8 and the variant bits to `10`. Codex keeps its original ID. An existing row for a different recording blocks the write. A subagent's ID hashes `fleetfrog:`, the tool, the parent's original ID and the subagent's ID, separated by colons. A session's FleetFrog ID stays the same after a move or a restore. Use it for every read and deletion receipt.

For each position request and batch, the hub checks that the paired machine has an owner and that the tool is turned on for it. When two machines hold the same session, the first one to upload it keeps it until that machine is removed. The next machine that asks about the session then takes it over, so a machine you pair again carries on with its own sessions.

## From a file to a searchable session

1. The machine checks its `sessions` policy and which tools the hub has turned on, then lists session files from newest to oldest.
2. The agent reads sessions incrementally. It preserves permitted content and source identifiers, strips recognised credentials and omits fields it cannot safely classify. It records gaps without copying the withheld text into diagnostics. Secret detection can miss pasted credentials, so the owner must be able to inspect and purge a session.
3. Add a history batch operation to the [agent protocol](../../packages/protocol/src/agent/rpcs.ts). Start with one batch in flight per source over the existing authenticated connection. Cap encoded bytes, give heartbeats priority between batches and split large results. The [reported text type truncates at 4,096 characters](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/domain/reported.ts#L3-L13). Keep incomplete parts identifiable and out of completed search hits. Test on a slow link. A stalled frame must not cause the same batch to starve every reconnect.
4. Read and validate the bounded request before authorising the write. In one transaction lock the machine row, check its owner, the tool's switch, purge marker and expected position, then commit events, usage, search data and progress. Acknowledge after commit. Check permission again before returning a saved acknowledgement. A revocation that commits first must prevent the upload. Pause collection on denial and recheck when a machine reconnects.
5. The agent catches up from retained files. A file offset helps resume reading. Stable session identifiers allow the hub to recognise the same history after a move, compression or copy. When a file no longer continues what the hub holds, the agent sends the session again from the start and the hub overwrites its events in place. An interrupted replacement continues on the next upload. Until then, an event whose position changed can be missing, and it stays missing if the file disappears first. The hub refuses a replacement with fewer events. If a source disappears before capture, report the gap where detectable. The hub cannot recover missing content.

## What to keep

Use PostgreSQL for a new v1 installation. The [history trial](history-trial.md) compares it with SQLite, the [current hub database](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/persistence/database.ts#L10-L23). Start with an empty catalogue. Leave the old volume and machine files alone. Existing agent credentials still belong to the old hub.

Treat a trace as a view of what happened during a task. A conversation can contain many turns. Each turn can call several models and tools or start a child session. Keep the links the source provides, including request, tool call and trace IDs. Leave missing timings and parent links unknown. A future skill evaluation can take the events up to the failing call as its input and use the later correction to judge the result.

| Data               | What to store                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project and source | Stable project ID, folder and repository links, machine owner, collection switches and upload position.                                                                                                            |
| Session and events | Native session and parent IDs, ordered messages, tool calls and results, captured instructions, skill evidence, source timestamps and capture version. Keep the permitted fields needed to reinterpret each event. |
| Usage              | Model, request identity, input, cached input, output and reasoning counts where available. Keep reported charges, estimated API prices and subscription limits distinct.                                           |
| Search             | A trigram index over permitted text for literal search. Keep SQL filters on the owner, project and session. Indexes can be rebuilt.                                                                                |
| Operational logs   | Keep diagnostic logs local and rotated. Exclude conversation bodies and tool payloads.                                                                                                                             |

## Finding an error message

Start with literal text, including spaces, paths and punctuation. In the [storage trial](history-trial.md#literal-search), positional word search missed a phrase at the end of a repetitive log. Use a parameterised substring query with wildcard and escape characters treated literally. PostgreSQL's [trigram index](https://www.postgresql.org/docs/17/pgtrgm.html) can accelerate this query. For short strings or punctuation without an indexable trigram, page through the authorised scope with a visible continuation. Never silently stop at the latest page and report no matches.

Transport boundaries must not change search results. Reassemble the approved text for a completed result before indexing it. Test a phrase across two network frames. If storage later splits an event, the index and result viewer must still handle matches across the split. Keep word search as a separate option if the product needs it. A full-text vector for one large tool result can exceed the database limit and abort the import.

To follow a recording from a result to its call, match the exact call ID within the owner's session. Calls can overlap and finish in any order. The hub links a pair only when the recording contains one call and one later result for that ID. A later import can complete a pair or make it ambiguous. The hub checks the whole session for the IDs on each requested page, without fetching other pages of text.

The [hub](../../apps/hub/src/history/executorCalls.ts) also looks for [Executor call references](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/apps/docs/content/activity.md#look-up-a-call-reference) in completed tool results. A call ID in a recording pairs a request with its result. One such result can contain several Executor references, even when the matching request is missing. A saved copy of a result can contain the same references. They identify calls to look up in Executor. They do not verify who made a call.

The hub checks the complete cleaned result when reading a page, including when the reader opens a later part of that result. It recognises [completed responses](https://github.com/UsefulSoftwareCo/executor/blob/82cc06225e2a56a38892c08d249442578b7a91c6/packages/mcp/src/contracts/execute.ts#L202-L257) up to 512 KiB with at most 100 tool calls. This limits the extra text the hub reads from Postgres to 10 MiB per 20-event page. It skips the [Codex timing header](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/tools/context.rs#L240-L259) when reading the response. The recording and search offsets stay unchanged.

The hub reads references from unsuccessful calls and the error's call log. It ignores the returned value, approval links and diagnostic trace IDs. Existing recordings need no new import. The agent can redact a whole line, including its references, before upload.

## Titles and what started a session

The hub works out each session's title and starter once, when events arrive, and every list, search and client reads the saved answer. The [session describer](../../apps/hub/src/history/sessionDescriber.ts) checks every two seconds for sessions with events it hasn't read. [Migration 0033](../../apps/hub/src/persistence/migrations/0033_sessionLineage.ts) marks every existing session as unread, so they get titles and starters without another upload. A title can be missing or out of date until the describer reaches it. It reads the most recently active sessions first.

A title is the opening of the first request, after removing the text an app or tool put in front of it. A title an agent gives its own session through an app replaces it.

A session can start another in two ways. `parent` is the link a tool records for its own subagents. `started_by` is a session the hub matched because an app such as T3 Code passed on the prompt. Lists nest both. Everything that follows `parent` ignores `started_by`: a session's cost and usage include its subagents only, and moving, sharing and purging a session leave the sessions it started through an app alone.

A prompt can name any thread, so the hub treats the name as a claim to check. It saves the claimed thread as the session's `sender`. A session proves which thread it ran in when the result of an app's own tool names exactly one thread as the caller's. Codex can call tools from a script, and its result holds everything the script printed. The hub therefore reads a tool from a script only when the script names it once, outside strings, templates and comments. The hub links the two only when all of these hold:

- Both sessions belong to the same owner.
- Exactly one of the thread's sessions had already responded before the new session started, and was still active then. Copies of a conversation can share a thread, so more than one can qualify.
- The starter responded strictly earlier than the new session began, which rules out loops.

Otherwise the session stays at the top level with `startedBy.session` set to null. A later upload can supply the missing evidence. Someone who can't read the starter sees the same null, so a link never reveals a session or its title.

Each app's wording is behind [`SessionApp`](../../apps/hub/src/history/apps/sessionApp.ts), which removes a prompt's wrapper and reads a thread ID or title from a tool call. To support another app, add a file beside `t3Code.ts` and list it in `sessionApps.ts`. If the rules for titles or starters change, add a migration that sets `read_events` to 0 so the hub reads every session again.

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

## Counting and deleting history

The hub calculates usage from the usage events in collected sessions, and the agent keeps no separate count. A repeated delivery and a repeated charge are different problems. Codex reports a running total with each response. Claude repeats usage across content blocks. Both copy earlier responses into a session that you fork or resume. [`modelResponses`](../../apps/hub/src/usage/modelResponses.ts) turns one session's events into responses, and the [usage counter](../../apps/hub/src/usage/usageCounter.ts) counts each response once across all of the owner's sessions.

For Codex, a response is the rise in the running total since the previous one, or the last response's own counts after the total resets. A repeated total adds nothing. The hub credits the recorded model when that response explains the whole rise. A larger rise can include responses from another model, so its model stays unknown. The turn and running total identify the response when another session holds a copy. Reports without a running total can't be told apart from repeats, so the hub leaves them out.

For Claude Code, the [agent](../../apps/agent/src/history/claude.rs) records each usage report as it arrives and keeps each count separate, so a later block can add output without repeating the input. The hub matches reports by message ID, request ID and advisor position, then takes the highest count for each part. It leaves out reports with neither ID, or with no input or output count.

When several sessions hold the same response, the earliest copy counts and the others add nothing. A subagent can copy a response before it finishes, so when copies share a time, the one with the most output counts. A response with no time takes the time of the dated response before it. Responses at the start of a session take the first time recorded after them. A session with no times adds no usage, because it has no day to belong to.

Purging the session that counted a response passes it to the next session that holds a copy. The agent doesn't send usage for responses Claude Code marks as copied from the session it forked, so those count only through the original. Their tokens are missing when the original is purged, or when Claude Code deleted it before the agent could collect it.

Someone who can read only some of the sessions sees a response in Usage only when they can read the session that counts it. If a session's own total is higher than its share of Usage, they can tell that another session holds a copy, but not which one.

[Claude input](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) splits into ordinary input, cache writes and cache reads. Usage keeps those three apart for both tools and adds them to output for the total. Codex counts cache reads and writes as part of its input, so the hub takes both out. Reasoning is already part of output. It shows as not reported when none of the responses gave a count, which is different from zero. Model names come from each tool's log. These counts can't tell you which subscription paid for the work.

The hub saves each session's responses in 15-minute steps by model, speed and prompt size, so the Usage page doesn't read events. Every time zone's days start on one of those steps. The hub checks for changed sessions every two seconds and recounts each one in its own transaction. New events, a replaced file and a purge all change `history_sessions.chain`, and a session waits for a recount whenever `counted_chain` differs from it. Usage reports how many sessions are waiting. A purge deletes the session's events at once. Its response IDs, times and token counts stay in the database until the next recount, which also passes its responses to other copies. Usage never reads the purged session's rows in the meantime. [Reading usage](../../apps/hub/src/usage/readUsage.ts) applies the same access rules as reading sessions, using the session's current project.

If the counting rules change, add a migration that sets `counted_chain` to null so the hub counts every session again. [Migration 0025](../../apps/hub/src/persistence/migrations/0025_usage.ts) did this when it replaced the counts saved on each session.

Keep one copy of each permitted event. This lets the hub rebuild search and correct accounting after a laptop retires. A separate archive of compressed, filtered source records would also let the hub rerun a newer parser on the fields those records retained. That adds a second sensitive store to secure, back up and purge. With the proposed design, recovering discarded fields requires an authorised reimport while the originals still exist.

Keep history until the owner purges it or an administrator deletes the account. Warn the administrator that older backups can still contain the history. Record account removals separately and apply them before reopening a restored hub. Stopping collection keeps existing history. For a purge, use the same stable identity as collection, serialise it with writers across all copies, delete derived rows and keep a marker with no conversation text. A purge covers the session's subagents, and the hub refuses later subagents and forks of a purged session. A missing native ID or uncertain match must surface for reconciliation. A changed file path cannot prove that a purged session is new. The [restore procedure](v1.md#fresh-installs-and-recovery) must account for deletions after the snapshot before making a restored hub accessible.

### Timing the steps of a prompt

A session's timeline shows one prompt at a time. `PromptTotals` gives how long each prompt took and what it cost, and `PromptSteps` gives one prompt's replies, tool calls and subagents. The [hub works both out](../../apps/hub/src/history/timeline) from the stored events when someone opens the timeline, and saves nothing extra. The [usage format for each agent](../../apps/hub/src/history/usageFormats.ts) determines whether the timeline can assign reports to prompts.

- A reply starts when the step before it ends, because agents record only when a reply finishes. A tool's time runs from its call to its result, so it includes any wait for approval.
- A time that is missing, or earlier than the one it follows, stays unknown. So does the start of a reply that follows a step with an unknown end. When the prompt itself has no time, none of its steps do.
- A subagent belongs to the prompt that was running when it started. A prompt lasts until its last subagent finishes, even when that is after the next prompt. Sessions that an app started aren't included, because their cost isn't in the header either.
- Costs come from the same responses and prices as [usage](#counting-and-deleting-history). A reply whose response was copied from another session shows that its cost is counted there, so it contributes to the cost only once. When all reports belong to prompts, their costs add up to the total in the session header, unless the conversation has [earlier copies](#copies-of-a-conversation), whose costs the header includes.
- Codex and Claude Code report a reply's tokens after its tool calls. DeepSeek reports them before the calls. So once a prompt has a report with `response` counts, the calls after it belong to the reply it covers. Grok Build uses the same counts as DeepSeek, but a run can span several prompts. Its reports follow the session header and count only towards the session total. They don't start replies or assign costs, tokens or times to prompts.
- A step's `ordinal` is its first text or call, because the conversation doesn't show usage reports. A reply with neither keeps the ordinal of its report.
- A tool call counts as failed only when its output starts or ends with a non-zero exit code or a failure in the form the agent itself writes. A command that prints "error:" and exits with 0 hasn't failed.
- An open timeline follows a running session through its `Outline`. `eventsWithSubagents` counts the events of the session and the subagents the reader can see, and `counted` says whether the hub has counted all of their usage. The timeline reads its prompts again when either changes, or when the cost does. The cost alone isn't enough, because one prompt without a price keeps the session's cost incomplete after the rest is counted.

### Comparing the sessions a session started

The Sessions view of a session's page has a row for each session it started directly, as a subagent or through an app. `StartedTotals` gives each one's title, agent, machine, start, last activity and cost, and how many sessions it started in turn. The browser puts them on a time scale.

- A row's cost comes from the query behind the header of that session's own page, so the two match. It includes the session's own subagents. A subagent's cost is already in the header of the session that started it. The cost of a session that an app started isn't.
- A row's time runs from its start to its last activity, so it includes any wait between its prompts.
- Some Codex subagents recorded the same time for every event. Their rows mark when they started and show their time as unknown, and so does the timeline of the session itself.
- A subagent can begin with a copy of its parent's conversation, and the copied events keep their original times. Its row starts at the last response it shares with its parent, because its own work follows that one.
- Rows share a scale until no started session has run for five minutes, then a new group starts. A session can start others over several days, and one scale for all of them would leave most bars too short to see. The session's own work doesn't hold a group open, because a long prompt that starts many short sessions would have the same effect.
- The session's own row shows when it was working, within each group. It uses `ownDuration` from `PromptTotals`, which ends at the prompt's last event in the session itself. `duration` also covers subagents that keep running after the session has replied.

### Estimating cost

Cost is an estimate of what the tokens would cost through each provider's API at its list prices, in US dollars. It isn't a charge, and it says nothing about what a subscription costs. The prices are in [`prices.ts`](../../apps/hub/src/usage/prices.ts), copied from the [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [OpenAI](https://developers.openai.com/api/docs/pricing) price lists. The hub applies them when it reads usage and saves no cost, so adding or correcting a price also changes past days. It keeps one price for each model, so after a provider changes a price, earlier days show the new one.

A price depends on the model, its speed, the size of the prompt and how long a cache write lasts:

- A response with no recorded speed gets the standard price.
- Some models charge more for the whole response once its prompt passes 100,000 or 272,000 tokens. The hub saves the highest of those steps each prompt passed, even for a model without a long-prompt price.
- Claude cache writes cost 1.25 times the input price when they last five minutes and twice the input price when they last an hour. Logs that don't split the two get the five-minute price. Codex cache writes cost 1.25 times the input price, which is OpenAI's price for a 30-minute write, because the logs don't say how long each lasts.

Cache savings compare cache reads with the input price, less the extra paid for cache writes, so they can be negative.

Tokens have no price when the model isn't in the list, when its speed has no listed price, or when a Codex rise covers several responses and its model is unknown. Usage reports those tokens as unpriced and leaves them out of the cost. A group with no priced tokens has no cost, which is different from zero.

Fleet and Projects show each machine's and project's cost for the last 30 days, and a machine's or project's own page charts it by model. They read the same report as the Usage page, so the figures agree. Fleet and Projects stop reading it when the Cost column is hidden and the list isn't sorted by cost.

To price a new model, add it to `prices.ts`. The hub doesn't need to count sessions again unless the model charges by a prompt size other than those two steps, which needs a new step and a migration that sets `counted_chain` to null.

## Reading subscription limits

No provider has a public API for a subscription's limits, so the agent asks the program that is already signed in, as [T3 Code](https://github.com/pingdotgg/t3code) does. It runs `claude` with JSON input and sends a `get_usage` request, runs `codex app-server` and calls `account/rateLimits/read`, or runs `grok usage --json`. None of them starts a model turn. The program keeps its own sign-in, so the agent never reads, stores or sends a token. Each read starts the program, which writes the same files as whenever it starts and may refresh its own sign-in. Anthropic doesn't document `get_usage`, so the agent treats every field as optional and sends nothing it can't read. Codex includes the account's credits and available limit resets in the same reply, and the agent only reads them. It never sends the request that spends a reset. Claude Code and Grok Build don't report resets. The code is in [`apps/agent/src/limits`](../../apps/agent/src/limits/mod.rs).

Codex sells credits, which are a balance. Claude Code and Grok Build charge money for extra use, so their readings have `payAsYouGo` with the amount spent, any spending limit and the currency. It appears only for a Claude account that turned usage credits on, and a Grok account whose reply includes the spending.

Grok answers from a background service, and each `grok usage` starts its own and stops it before exiting. It has its own socket, so it doesn't touch a Grok session in use, and it stops at once if the agent gives up on the read. One read took 6 to 12 seconds, up to 4 seconds of processor time and about 350 MB of memory on Linux and macOS with Grok 2.0.25. Its limit covers a week or a month, so each account is read once an hour instead of every 10 minutes. The agent runs `grok whoami` first, which takes under a second, and goes no further when nobody is signed in.

The agent checks each Codex or Claude Code folder that had a session in the last week. Grok Build's sessions through T3 Code and the Cursor CLI are under `~/.cursor`, but its sign-in is in `$GROK_HOME` or `~/.grok`. When there was a session in the last week, the agent reads the limit of the account signed in there. It leaves out a folder with no plan limits, such as one that uses an API key, whose program is missing or signed out, or whose limits a team manages. A failed read keeps the last reading, and the agent logs the first failure until a read works again. Limits belong to session collection: turning off a tool for a machine, or running `fleetfrog deny sessions` there, stops them too.

An installed service searches the `PATH` it was given when it was installed. If `claude`, `codex` or `grok` moved since then, run `fleetfrog service install` again. The service doesn't inherit `GROK_HOME` from your shell, so it reads the account in `~/.grok` unless the service sets the variable.

A limit belongs to an account, not a machine. People in one workspace can each have their own limits, so the agent matches folders by workspace ID and email address together, or by user ID and email address for Grok. It sends the hub a SHA-256 hash of the two, never the address itself. A folder whose program doesn't report both is treated as an account of its own. Folders that share an account take turns 10 minutes apart, or an hour for Grok, and a machine that is offline doesn't hold its place in the queue. A folder whose read failed rests for 20 minutes, doubling to an hour, while the others carry on. A Grok folder already waits an hour.

The hub keeps this schedule and the agent keeps none, so reconnecting never brings a read forward. The agent reports each folder with the result of any read it just made. The hub answers with one folder to read now, or how long to wait before asking again. It saves the turn as it gives it, holding a lock for the owner, so two machines never get the same turn. The hub doesn't know a folder's account until its first read, so that read can come close to another machine's.

Refresh on the Usage page reads every account shown before it's due. For each account the hub picks one machine that is online and whose agent can refresh. It prefers a machine whose last read worked, then the one with the newest reading. The hub marks that folder on the machine's row and tells the agent to ask for its turn. The mark lasts two minutes and stops the account's other machines from reading it meanwhile. A turn the hub has given lasts one minute. Pressing Refresh again during either, or within a minute of the last read, starts nothing. The page shows ages in whole minutes, so an earlier read would still say "just now". A refreshed account's next scheduled read counts from the refresh. The hub sends the request only to agents that say they understand it.

The hub names the tools whose limits it can store when it configures an agent, because it rejects a whole report that names a tool it doesn't know. An agent whose hub names none sends only Codex and Claude Code.

The hub refuses limits wherever it refuses sessions, such as for a tool that is turned off or from a machine without an owner. The hub keeps the latest reading for each folder on its machine's row, and [reading limits](../../apps/hub/src/limits/machineLimits.ts) returns the newest one for each account from the last week. Agents send the provider's own name for a plan, and the hub [turns it into the public name](../../apps/hub/src/limits/planName.ts), so a new name doesn't need an agent update. Only the machine's owner can read the full report, including machine IDs and folder paths. Clients that can read sessions in all projects can use [`plan-limits`](../cli.md#run-a-command) to read the limits without those details.

Limits never mix with cost. A percentage of a plan says nothing about dollars, and an estimated cost says nothing about how much of a plan is left.

## What to prove before expanding

Test the Rust agent and hub together against the [Codex and Claude Code examples](codex-history.md). Test archived and compressed logs, retries, revocation, private search, project reassignment, deletion and restoring a backup. Compare token totals against known examples.

Measure disk use, search time, the [agent authentication lookup](../../apps/hub/src/agents/agentAuthenticationLive.ts), heartbeat gaps and dashboard latency while importing over an actual agent connection. The database trial tested a synthetic lookup separately. It did not exercise message decoding, the socket or competition for hub connections. One Mac held about 7.7 GB of candidate files including archives. This was before project filtering and deduplication. It does not predict database size.

Use [Codex telemetry](https://learn.chatgpt.com/docs/config-file/config-advanced#observability-and-telemetry) and [Claude Code telemetry](https://code.claude.com/docs/en/monitoring-usage) for missing details such as retries and timing. The [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) can receive, process and forward that data. Make it optional for people who already operate one or need routing to several destinations.
