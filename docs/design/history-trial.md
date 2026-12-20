# Searching a synthetic history import

On 20/12/2026, SQLite imported the most events per second. PostgreSQL with a trigram index found literal error messages that word-based phrase search missed. It also kept a second connection responsive during a million-event import. A [follow-up on Postgres 17](#postgres-17-with-the-runner-active) measured signed-in searches with the hub and Cluster runner sharing a database.

## The workload

Two runs per configuration used the same 2,000 synthetic sessions, 200,000 events and 102.4 MiB of text. No real conversations, accounts or machines took part. The driver ran on Apple silicon with Node 26.13.1, SQLite 3.54.1 and PostgreSQL 18.6 over a private Unix socket. The separate Swarm prototype used Postgres 17.

Each of four owners had ten projects with 50 sessions each. A session contained 25 turns, each with a user message, shell call, tool result and assistant response. One result per session exceeded 4,096 characters. The test stored it whole. Each response carried a unique request ID and synthetic input and output counts.

The driver generated and committed one session at a time. It checked the source grant and deletion marker, inserted the events and advanced the source position in the same transaction. SQLite used prepared inserts with WAL and full synchronisation. Postgres used arrays and one insert per batch with synchronous commits. Both indexed the owner, project and descending event ID.

Every 20 batches the driver searched for a distinctive phrase from a recent tool failure. Import time includes generation and those interleaved queries. After import and a statistics refresh it ran ten warm-up queries and 100 measured searches per phrase type. Each search checked the newest 20 matching IDs or all matches if fewer, within one owner's project. The common phrase was `checksum mismatch`. The selective phrase combined `revision` and a case identifier.

## Results

Each range gives the lower and higher result across two runs. The 95th percentile is the time within which 95% of the queries in that run completed.

| Store and index                   | Events per second | Selective during import, p95 | Selective after import, p95 | Common after import, p95 | Data and indexes |
| --------------------------------- | ----------------: | ---------------------------: | --------------------------: | -----------------------: | ---------------: |
| SQLite FTS5 with external content |  28,043 to 28,059 |              0.23 to 0.29 ms |             0.23 to 0.25 ms |        19.10 to 19.18 ms |          166 MiB |
| Postgres GIN on an expression     |  11,159 to 11,467 |          119.21 to 121.11 ms |             2.03 to 2.20 ms |        29.15 to 29.25 ms |          145 MiB |
| Postgres GIN on a stored vector   |  16,830 to 17,665 |              1.52 to 1.57 ms |             1.20 to 1.81 ms |          4.25 to 5.28 ms |   220 to 221 MiB |
| Postgres GIN on trigrams          |  10,631 to 11,024 |              4.14 to 4.34 ms |             2.24 to 2.36 ms |          0.35 to 6.76 ms |          196 MiB |

The first two Postgres variants used the `simple` configuration and `phraseto_tsquery`. During import, one query plan used the timeline index and parsed over 4,000 candidate bodies for one result. A [stored generated vector](https://www.postgresql.org/docs/17/textsearch-tables.html) lets Postgres reuse the parsed terms even when it chooses that index. It cost about 75 MiB more here.

The follow-up used a fresh Postgres instance, `pg_trgm` alone and a case-sensitive `LIKE` substring with escaped wildcards. It included the concurrent lookup described below. All four configurations returned the expected IDs for the timed inputs. They differ in search semantics, write paths and background work. These timings compare complete choices for this fixture. They do not isolate the cost of each index.

Sizes cover the checkpointed SQLite database or the Postgres events table including its indexes and out-of-line storage. They exclude write-ahead logs, backups and the rest of FleetFrog. The small Postgres grant, deletion and position tables are also excluded. These figures cannot predict disk use from the size of a compressed archive.

## A million events

Two larger trials each used 10,000 sessions, 250,000 model requests and 512.7 MiB of text. Each configuration ran once.

| Measurement                         | Stored vector | Trigrams |
| ----------------------------------- | ------------: | -------: |
| Import time                         |       65.25 s |  93.80 s |
| Events per second                   |        15,325 |   10,661 |
| Data and indexes                    |     1,090 MiB |  945 MiB |
| Batch commit, p95                   |       6.03 ms | 40.33 ms |
| Slowest batch                       |      1,296 ms |   164 ms |
| Selective search during import, p95 |       6.91 ms |  7.43 ms |
| Selective search after import, p95  |       2.08 ms |  7.58 ms |
| Common search after import, p95     |      20.71 ms |  0.43 ms |
| Concurrent token lookups            |           649 |      933 |
| Token lookup, p95                   |       0.26 ms |  0.46 ms |
| Slowest lookup                      |       1.44 ms |  8.66 ms |

A second connection queried an indexed synthetic machine token every 100 ms against 10,000 rows. All lookups returned the expected row. This measured query time from dispatch. The server logged frequent checkpoints. The test did not establish the cause of the slowest batch or exercise actual Rust heartbeats, the dashboard, a Cluster runner or network delays.

## Literal search

Postgres missed `retry deadline` after 350 repetitions of `retry`, and `cli startup` after 20,000 repetitions of `line`. Both strings were present. Full-text search has [limits on word positions](https://www.postgresql.org/docs/17/textsearch-limitations.html). A phrase search can lose matches even on a short, repetitive log.

Checking the original text found both phrases. In a separate warm run across one owner's projects, a rare literal took 84.82 ms at p95 with a substring scan. An extra [trigram index](https://www.postgresql.org/docs/17/pgtrgm.html) took 56 MiB and reduced that to 2.27 ms with a substring pattern. A common literal was already fast with a scan at 0.27 ms. These measurements used the smaller Postgres dataset after deleting one session. The extra index was built afterwards, so the import figures exclude its write cost.

An additional fixture contained 80,000 distinct hexadecimal strings and a path ending in `Result_50%/end.ts`. The 2,640,022-byte result exceeded the limit for a single search vector. The trigram-backed table accepted the text. Literal matching found that path, both repetitive examples and a phrase spanning the 32 KiB offset. A separate check confirmed that [escaping pattern characters](https://www.postgresql.org/docs/17/functions-matching.html) distinguished a literal underscore and percent sign from wildcards. This test used complete text in a single row. A [separate run](#a-large-session-through-the-rust-agent) exercised reassembly from Rust uploads.

## Integrity and recovery

- An injected abort before commit left zero events and no source position. Replaying every twentieth session left 50,000 requests, 29,975,000 input tokens and 4,974,600 output tokens in each small run.
- A revoked source could not retry. With two live Postgres transactions, an upload waiting on a revocation saw the denial after commit. In the opposite order, revocation waited for the upload to finish, then denied the retry.
- Deleting one session and attempting to import it again left 199,900 events and 49,975 requests. Its search hit stayed gone. Another owner could still find the corresponding phrase.
- After revoking a second source, a logical dump of each small Postgres trial with a stored vector or trigrams restored into a fresh database on the same server. An ordered export of the retained events had the same SHA-256 digest. Search results, grants, source positions, deletion markers and usage totals also matched. The trigram restore required the extension in the new database.
- Two test roles could read their own tables. The runner role could create a table in its own schema and could not read history. The hub role could not read the runner's table. The [hosting trial](hosting-trial.md) checked the roles after Cluster created its tables.

This trial assumed stable session, event and request identities. It did not resolve rewritten records, cumulative usage, partial files or overlap between providers. A database restore on the same machine covers only part of the [v1 recovery test](v1.md#local-and-cloud-hosting).

## Postgres 17 with the runner active

On 20/12/2026, a private Linux Swarm ran the v1 hub and a separate Cluster runner against Postgres 17.12 with Node 26.13.1. The hub used the history tables and trigram index from migration 0003. The same hub and runner served each complete run.

The driver used ten project IDs for each of four synthetic owners. Each session added a header and 25 turns. Each turn had four searchable messages and a separate usage event. The driver wrote one session per transaction through the Effect SQL client. It checked the active source and retried every twentieth session. The rates include data generation, those retries and signed-in HTTP searches during import. They exclude Rust parsing and transport.

| Sessions | Messages per second | Session write p95 | Search during import p95 | Rare search after p95 | Common search after p95 | Event storage |
| -------: | ------------------: | ----------------: | -----------------------: | --------------------: | ----------------------: | ------------: |
|    2,000 |               3,966 |          49.72 ms |                 24.53 ms |              17.26 ms |                44.56 ms |       264 MiB |
|    2,000 |               4,113 |          47.12 ms |                 23.93 ms |              19.28 ms |                37.43 ms |       264 MiB |
|   10,000 |               4,081 |          45.84 ms |                 28.03 ms |              28.20 ms |                33.41 ms |     1,295 MiB |

Each interleaved query looked for a recent result with a literal underscore and percent sign. After updating database statistics, the driver discarded ten warm-up requests and measured 100 per phrase. A rare search had to return exactly the right session, ordinal and snippet. For `checksum mismatch`, the hub had to return the latest 50 results in order and a cursor for the next page. Each run checked that another owner's session was absent from search, verified the token counts for one session and tried to reimport it after deletion. The session stayed deleted.

The largest run stored 1,000,000 messages, 250,000 usage events and 10,000 headers in 245.04 seconds. Event storage includes the indexes on `history_events`. It excludes the other tables and backups. While this ran, 2,452 indexed lookups against 10,000 synthetic identifiers took 2.37 ms at p95 and at most 30.59 ms. The 82 requests for the owner's project list took 26.64 ms at p95 and at most 40.69 ms.

The earlier trials timed direct database searches on different hardware and returned fewer rows. These figures include the hub's permission checks and HTTP response. They cannot establish the cost of changing Postgres versions.

## A large session through the Rust agent

A separate Linux run used the v1 Rust importer, Postgres 17 and the in-process Projects service. The larger of two eligible synthetic files was 67,105,186 bytes. Preview identified an archived duplicate and held a path alias for review. One upload was interrupted and the next lost a reply. The retry completed, and a further replay sent only 1,120 bytes including connection setup. Each session still counted 80 input and 40 output tokens.

Two concurrent readers fetched every page of the larger session. The digest of the ordered events and usage matched the first complete read in both cases. Both finished in 3,440 ms. The hub's peak resident memory up to that point was 881,092 KiB, about 860 MiB. This is the peak for the process, including import and earlier reads. The trial did not establish a safe limit on concurrent readers.

## Project token counts

On 20/12/2026, a signed-in client requested usage from the Linux hub over HTTP. The hub used Postgres 17 and the in-process Projects service. Each run started with a fresh database and the same synthetic workload. One owner had 9,000 sessions in one project and 1,000 in another. Each session held a header, a prompt and 26 usage events with distinct request IDs within the session.

| Request                                     | Recalculate every session | Reuse saved counts |
| ------------------------------------------- | ------------------------: | -----------------: |
| First read of both projects                 |                  3,646 ms |           2,457 ms |
| Smaller project after the first read        |                    546 ms |              29 ms |
| After one new event in each of 100 sessions |                  3,116 ms |             188 ms |
| After a change to import progress alone     |                  3,110 ms |             140 ms |
| After deleting one session                  |                  3,292 ms |             134 ms |

These are individual requests on a disposable database in memory. They include permission checks and saving newly calculated counts. Three more reads of the unchanged projects took 127, 112 and 150 ms with saved counts. The driver checked the totals and incomplete session counts after each change. The figures exclude importing the files and rendering the dashboard.

A separate run counted 10,050 sessions in the first response and saved 10,000 summaries. The next read returned the same totals and saved the remaining 50. While a writer held a session lock, the hub calculated that session's counts and saved them on a later read.

A fresh Postgres database restored 50 summaries from a backup. Quarantine blocked access to usage. Reapplying one later deletion receipt twice left 49 summaries and an empty deletion marker. The owner's counts matched the live database after deletion. The old session and client grant stayed revoked.
