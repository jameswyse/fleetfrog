# FleetFrog project history

Design proposal, 20/12/2026. History builds on the [projects and resources the owner has chosen](projects.md). Creating a project leaves collection off. CLIProxyAPI stays optional.

Start with one project and one Codex source. Search for a phrase from a past debugging session, open the failing tool call, read the correction and inspect the model usage for that session. Turn the source machine off and repeat the search. Import the same session again from an archive and check that the totals stay the same.

## Privacy and import defaults

- Imported conversations and tool results are private to the importing owner and their permitted clients by default. A client can search all permitted projects in its profile, even when the current task is in a different project.
- Before any historical import, the machine counts matching sessions and measures their size locally. The owner can then import all matches. Include archived sessions in the preview and distinguish them from active ones.

## Who owns the history

Give a project a stable identifier. Link it to any number of repositories and working folders, including none. Keep the folder, repository identity and machine observed at capture separate from the editable project assignment. [Discovery replaces checkout rows](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/catalogue/checkoutStore.ts#L64-L76). A fresh scan, a deleted checkout or a retired machine must leave imported history intact.

Use a signed-in FleetFrog account for private history. Keep the existing open dashboard available for fleet management. [The open dashboard treats anonymous viewers as admins](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/dashboard/rpcs.ts#L39-L49), so an admin check alone would expose conversations. If sign-in is switched off, keep private history inaccessible.

[Pairing identifies a machine](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/pairing/pairingHandlers.ts#L22-L37). Bind an approved local source to an owner when they enable collection. Show the destination hub and account on that machine. The hub derives ownership from this binding for every upload. Other dashboard users cannot claim a source by choosing the same folder.

Check the owner and client grant on the hub before returning search hits, snippets, usage, exports or evaluation examples. Keep private data out of the shared fleet feed. Moving a session must never silently expand who can read it. A hub operator with access to the underlying database or its backups can still read the stored content.

## From a file to a searchable session

1. The machine checks its local collection policy, matches working folders to projects and produces the preview. It holds ambiguous matches locally. Enabling future collection and importing older sessions are separate decisions.
2. The agent reads approved sessions incrementally. It preserves permitted content and source identifiers, strips recognised credentials and omits fields it cannot safely classify. It records gaps without copying the withheld text into diagnostics. Secret detection can miss pasted credentials, so the owner must be able to inspect and purge an import.
3. The Rust agent sends small batches over the existing authenticated connection. Add an operation for history. The existing [reported text type truncates at 4,096 characters](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/packages/protocol/src/domain/reported.ts#L3-L13). A large tool result needs several parts with a visible completion state.
4. The hub checks the source grant and commits events, usage, the search index and the last accepted position together. It acknowledges after commit. A retry after a lost acknowledgement has no further effect. Pause collection on revocation and recheck permission when an offline machine reconnects.
5. The agent catches up from retained files. A file offset helps resume reading. Stable session and record identifiers allow the hub to recognise the same history after a move, compression or copy. Detect rewrites and incomplete final lines. If a source disappears before capture, report the gap where detectable. The hub cannot recover missing content.

## What to keep

The baseline for the [v1 hosting comparison](v1.md#local-and-cloud-hosting) uses the [hub's existing SQLite database](https://github.com/jameswyse/fleetfrog/blob/6c28dfa79118158a75f6cb37d9cbe478d6b988d2/apps/hub/src/persistence/database.ts#L10-L23) and migrations. The search index below describes that option. Any replacement must preserve the import and deletion guarantees and leave collection disabled on upgrade.

Treat a trace as a view of what happened during a task. A conversation can contain many turns. Each turn can call several models and tools or start a child session. Keep the links the source provides, including request, tool call and trace IDs. Leave missing timings and parent links unknown. A future skill evaluation can take the events up to the failing call as its input and use the later correction to judge the result.

| Data               | What to store                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project and source | Stable project ID, folder and repository links, owner, approved machine source, capture settings and import position.                                                                                              |
| Session and events | Native session and parent IDs, ordered messages, tool calls and results, captured instructions, skill evidence, source timestamps and capture version. Keep the permitted fields needed to reinterpret each event. |
| Usage              | Model, request identity, input, cached input, output and reasoning counts where available. Keep reported charges, estimated API prices and subscription limits distinct.                                           |
| Search             | A rebuildable [SQLite FTS5 index](https://www.sqlite.org/fts5.html#external_content_tables) over permitted text. Use ordinary SQL for project filters, timelines and totals.                                       |
| Operational logs   | Keep diagnostic logs local and rotated. Exclude conversation bodies and tool payloads.                                                                                                                             |

Calculate usage centrally. A repeated delivery and a repeated charge are different problems. [Codex can report per-response usage and cumulative counts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/Drivers/codexUsage.ts#L242-L279). [Claude can repeat usage across content blocks](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/Drivers/claudeUsage.ts#L15-L25). Reconcile within the owner's history using reliable source IDs. Show unresolved overlap separately. Search results must never multiply the usage total.

Keep one copy of each permitted event. This lets the hub rebuild search and correct accounting after a laptop retires. A separate archive of compressed, filtered source records would also let the hub rerun a newer parser on the fields those records retained. That adds a second sensitive store to secure, back up and purge. With the proposed design, recovering discarded fields requires an authorised reimport while the originals still exist.

Keep approved history until the owner deletes it. Treat stopping collection and removing past history as separate actions. Purge derived data and prevent the next scan from recreating deleted records. [SQLite deletion settings](https://www.sqlite.org/fts5.html#the_secure_delete_configuration_option) and backup retention affect how long old content remains recoverable.

## What to prove before expanding

Test the Rust agent and hub together against small Codex examples. Include a Claude example before fixing the event format. Test archived and compressed logs, retries, revocation, private search, project reassignment, deletion and restoring a backup. Compare token totals against known examples and use T3 as a cross-check.

Then measure the size of the database and index, search latency, agent heartbeats and dashboard responsiveness during a representative import. One Mac held about 7.7 GB of candidate files including archives. That is an on-disk measurement before project filtering and deduplication. It does not predict database size.

The hub uses [synchronous SQLite calls](https://nodejs.org/api/sqlite.html#class-databasesync). Keep transactions short and yield between batches. If the hub stalls, move indexing off its main thread. A second database file on that thread would still block it. Consider separate storage if measured write contention, backup size or different retention needs justify it.

Add Claude Code next, then link Executor calls using shared identifiers where available. Use [Codex telemetry](https://learn.chatgpt.com/docs/config-file/config-advanced#observability-and-telemetry) and [Claude Code telemetry](https://code.claude.com/docs/en/monitoring-usage) for missing details such as retries and timing. The [OpenTelemetry Collector](https://opentelemetry.io/docs/collector/) can receive, process and forward that data. Make it optional for people who already operate one or need routing to several destinations.
