# FleetFrog project history

Design proposal, 20/12/2026. History builds on the [projects and resources the owner has chosen](projects.md). Agents collect every session on their machines unless the owner turns a tool off. CLIProxyAPI stays optional.

Search for a phrase from a past debugging session, open the failing tool call, read the correction and inspect the model usage for that session. Turn the source machine off and repeat the search. Add an archived copy of the same session and check that the totals stay the same.

## Privacy and import defaults

- Imported conversations and tool results are private to the importing owner and their permitted clients by default. A client can search all permitted projects in its profile, even when the current task is in a different project.
- Collection is on for every tool on every machine. The owner can turn off one tool on one machine from the dashboard, or all collection on a machine with its `sessions` policy tier. Turning collection off keeps what the hub already has.

## Who owns the history

Give a project a stable identifier. Link it to any number of repositories and working folders, including none. Keep the folder, repository identity and machine observed at capture separate from the editable project assignment. [Discovery replaces checkout rows](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/catalogue/checkoutStore.ts#L64-L76). A fresh scan, a deleted checkout or a retired machine must leave imported history intact.

Use a signed-in FleetFrog account for history. Keep sign-in enabled once the installation holds private data. The [open dashboard](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/dashboard/rpcs.ts#L39-L49) treats anonymous viewers as admins. Only trusted administrators should manage an installation where they can reset other users' passwords. A dashboard admin role alone must never pass a history permission check.

[Pairing identifies a machine](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/pairing/pairingHandlers.ts#L22-L37). A machine belongs to the account that created its pairing offer, and the hub gives that account every session the machine uploads. [Migration 0024](../../apps/hub/src/persistence/migrations/0024_sessionCollection.ts) gives machines paired earlier to the first admin.

Check the owner and client grant on the hub before returning search hits, snippets, usage, exports or evaluation examples. Keep private data out of the shared fleet feed. Moving a session must never silently expand who can read it. A hub operator with access to the underlying database or its backups can still read the stored content.

[Migration 0005](../../apps/hub/src/persistence/migrations/0005_session_projects.ts) keeps the matched project on the session and records a separate assignment when the [owner moves it](codex-history.md#correct-a-sessions-project). Lists, search, the session reader and token totals use the current project. Moving back clears the assignment. A purge clears both project IDs.

The hub checks the destination against the owner's projects and applies the move only if the current project still matches the one the owner saw. A repeat request for the current destination succeeds. A different assignment returns a conflict. The check compares project IDs, so it cannot tell whether another tab moved the session away and back.

[Migration 0006](../../apps/hub/src/persistence/migrations/0006_history_tools.ts) gave each tool its own approval for a checkout. Migration 0024 removed approvals. The agent now sends each session's starting folder and repository, and the [hub](../../apps/hub/src/history/matchSessions.ts) works out the project. The deepest matching folder in a project's links wins, then the project that links the repository. When projects match equally, a session keeps the project it already had, or none. Sessions the owner hasn't moved are matched again whenever a project's links change. A session outside every project is visible only to the owner and clients with all projects.

[Migration 0007](../../apps/hub/src/persistence/migrations/0007_client_projects.ts) preserves existing grants, including their history permissions. A new reader can have all current and future projects or a fixed set of project IDs. History starts off. Enabling it shares eligible sessions from both tools. The hub checks the grant revision when the owner saves or revokes access in the dashboard. A stale tab has to reload the current grant.

The hub records each project a session visits because the same recording can continue after a move. A reader needs all those projects to see any part of the session. This rule applies before search, pagination and usage totals. A purge clears the project list. For sessions moved before this upgrade, the hub knows only the original and current projects at upgrade. It cannot recover intermediate projects.

A [Claude Code session ID](https://code.claude.com/docs/en/cli-reference) can be supplied by the caller. It can match a Codex ID, so FleetFrog keeps the original ID and gives the Claude Code session a separate, stable ID. The [hub](../../apps/hub/src/history/historyIngest.ts) takes the first 16 bytes of SHA-256 over `fleetfrog:claude-code:` and the lowercase UUID, then sets the UUID version to 8 and the variant bits to `10`. Codex keeps its original ID. An existing row for a different recording blocks the write. A subagent's ID hashes `fleetfrog:`, the tool, the parent's original ID and the subagent's ID, separated by colons. A session's FleetFrog ID stays the same after a move or a restore. Use it for every read and deletion receipt.

For each position request and batch, the hub checks that the paired machine has an owner and that the tool is turned on for it. When two machines hold the same session, the first one to upload it keeps it until that machine is removed.

## From a file to a searchable session

1. The machine checks its `sessions` policy and which tools the hub has turned on, then lists session files from newest to oldest.
2. The agent reads sessions incrementally. It preserves permitted content and source identifiers, strips recognised credentials and omits fields it cannot safely classify. It records gaps without copying the withheld text into diagnostics. Secret detection can miss pasted credentials, so the owner must be able to inspect and purge a session.
3. Add a history batch operation to the [agent protocol](../../packages/protocol/src/agent/rpcs.ts). Start with one batch in flight per source over the existing authenticated connection. Cap encoded bytes, give heartbeats priority between batches and split large results. The [reported text type truncates at 4,096 characters](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/domain/reported.ts#L3-L13). Keep incomplete parts identifiable and out of completed search hits. Test on a slow link. A stalled frame must not cause the same batch to starve every reconnect.
4. Read and validate the bounded request before authorising the write. In one transaction lock the machine row, check its owner, the tool's switch, purge marker and expected position, then commit events, usage, search data and progress. Acknowledge after commit. Check permission again before returning a saved acknowledgement. A revocation that commits first must prevent the upload. Pause collection on denial and recheck when a machine reconnects.
5. The agent catches up from retained files. A file offset helps resume reading. Stable session identifiers allow the hub to recognise the same history after a move, compression or copy. When a file no longer continues what the hub holds, the agent sends the session again from the start and the hub overwrites its events in place, so an interrupted replacement loses nothing. The hub refuses a replacement with fewer events. If a source disappears before capture, report the gap where detectable. The hub cannot recover missing content.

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

## Counting and deleting history

Calculate usage centrally. A repeated delivery and a repeated charge are different problems. Codex can report per-response usage and cumulative counts. Claude can repeat usage across content blocks. Reconcile within the owner's history using reliable source IDs. Show unresolved overlap separately. Search results must never multiply the usage total.

A Codex session can switch models. FleetFrog uses the model recorded for a response when it counts a new request directly, or when the last response explains the increase in both cumulative counts. Any known cache and reasoning counts must also fit. A repeated counter adds nothing. A larger jump can include earlier responses from another model, so the hub leaves that increase unattributed. If later counts contradict a partial breakdown, the affected tokens return to the unattributed total.

Only the first record for a request ID can earn a model's share. Conflicting counts or model names on a repeat remove that attribution. When a response has neither an ID nor cumulative counts, a later response in that session with the same input and output counts could be a repeat. FleetFrog leaves those amounts unattributed. This can understate a model's share when two unrelated responses use the same number of tokens.

For Claude Code, the [agent](../../apps/agent/src/history/claude.rs) records each usage report as it arrives. The agent preserves each count separately so a later block can add output without repeating the input. The [hub](../../apps/hub/src/history/claudeResponses.ts) takes the highest reported count for each component of a response within a session. It matches the message and request IDs and counts each advisor iteration separately by its position. A single ID is enough unless a fuller record shares it. In that case the hub counts the fuller record and flags the partial report as unresolved. It also flags reports without either ID or usable counts. If a repeat omits the model, the one named model keeps the tokens. Conflicting names put them in Model unknown.

[Claude input](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) includes ordinary input, cache writes and cache reads. Only reads count towards cached input. The session reader distinguishes an unreported cache count from a reported zero. The [two examples](codex-history.md#import-a-claude-code-session-from-the-same-checkout) share an original ID and contribute separate charges.

The project report lists the accepted input and output counts in model name order. A final row with `model: null` holds any remainder. Sessions with no reported usage contribute to the project's unknown session count. They add no tokens to any row. Model names come from each tool's log. These counts cannot tell you which subscription paid for the work.

The [project usage query](../../apps/hub/src/history/projectUsage.ts) reads the owner's sessions in one database snapshot. It reuses each session's saved counts and calculates missing ones from the usage events in order. Progress and project membership come from the session on every read. The hub saves up to 10,000 new summaries per request, skipping sessions that another transaction has locked, changed or deleted. The response still counts every matching session.

[Migration 0004](../../apps/hub/src/persistence/migrations/0004_history_usage.ts) adds the counts to the session row. Completing an event or purging the session clears them, including when an operator reapplies a deletion receipt after a restore. If the accounting rules change, increment `usageVersion` alongside [`reconcileUsage`](../../apps/hub/src/history/reconcileUsage.ts) so the next read rebuilds [the affected totals](history-trial.md#project-token-counts).

Keep one copy of each permitted event. This lets the hub rebuild search and correct accounting after a laptop retires. A separate archive of compressed, filtered source records would also let the hub rerun a newer parser on the fields those records retained. That adds a second sensitive store to secure, back up and purge. With the proposed design, recovering discarded fields requires an authorised reimport while the originals still exist.

Keep history until the owner purges it or an administrator deletes the account. Warn the administrator that older backups can still contain the history. Record account removals separately and apply them before reopening a restored hub. Stopping collection keeps existing history. For a purge, use the same stable identity as collection, serialise it with writers across all copies, delete derived rows and keep a marker with no conversation text. A purge covers the session's subagents, and the hub refuses later subagents and forks of a purged session. A missing native ID or uncertain match must surface for reconciliation. A changed file path cannot prove that a purged session is new. The [restore procedure](v1.md#fresh-installs-and-recovery) must account for deletions after the snapshot before making a restored hub accessible.

## What to prove before expanding

Test the Rust agent and hub together against the [Codex and Claude Code examples](codex-history.md). Test archived and compressed logs, retries, revocation, private search, project reassignment, deletion and restoring a backup. Compare token totals against known examples.

Measure disk use, search time, the [agent authentication lookup](../../apps/hub/src/agents/agentAuthenticationLive.ts), heartbeat gaps and dashboard latency while importing over an actual agent connection. The database trial tested a synthetic lookup separately. It did not exercise message decoding, the socket or competition for hub connections. One Mac held about 7.7 GB of candidate files including archives. This was before project filtering and deduplication. It does not predict database size.

Use [Codex telemetry](https://learn.chatgpt.com/docs/config-file/config-advanced#observability-and-telemetry) and [Claude Code telemetry](https://code.claude.com/docs/en/monitoring-usage) for missing details such as retries and timing. The [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) can receive, process and forward that data. Make it optional for people who already operate one or need routing to several destinations.
