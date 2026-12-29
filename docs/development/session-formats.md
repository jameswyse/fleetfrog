# Session formats

What DeepSeek Harness, Grok Build, Pi, OpenCode, Kimi Code, Antigravity and ZCode write to disk, and how FleetFrog reads it. All seven record conversations and token usage locally. DeepSeek, Pi and Kimi Code keep them in the same log, and OpenCode and ZCode each keep every session in one database. Antigravity keeps the conversation in a log and its tokens in a database. [Grok Build](https://x.ai/build) writes separate project transcripts and a run index. Reading them needs no T3 or tool account.

## DeepSeek Harness

The [sample session](../../apps/agent/tests/fixtures/deepseek.jsonl) came from the JSONL writer in dsh 0.3.0-rc.4, with invented events. That version uses version 4 of the [JSONL session store](https://github.com/deepseek-ai/deepseek-harness). Under `$DSH_HOME`, normally `~/.dsh`, the files are `sessions/<folder>/<encoded-id>/session.v4.jsonl.zstd`. The writer appends checksummed Zstandard frames. With compression disabled it writes `session.v4.jsonl`. A format upgrade can leave earlier generations alongside the current one. Read only the supported generation. The separate SQLite backend has a different format.

The recording key keeps a bare lowercase UUID. Other IDs retain their case when hashed. Headless sessions, browser sessions and forks can instead have a `session-<uuid>` ID. The SDK accepts other strings. To fit the wire format without disclosing a custom name, the agent hashes `fleetfrog:dsh:` and the writer's encoded directory name with SHA-256. It uses the first 16 bytes with UUID version 8 and variant bits `10`. The same mapping applies to parent links. The app shows DeepSeek's session ID only when the recording key isn't version 8.

If a crash leaves the last compressed frame incomplete, FleetFrog waits for the file to change before trying again. Earlier frames in that file can stay uncollected until dsh repairs it on resume.

The first row has type `session`, an ID, creation time in Unix milliseconds, optional `cwd`, delegation depth and seed information. Use the recorded folder because the directory name loses information. A session can have setup events and no conversation. A resume continues the same log. A copy with the same ID is the same recording. Forks can inherit events up to the last `session/end-seed`. The header can give a `parentSession` and distinguish a subagent from a side conversation or rewind. Inherited responses belong to the original. No fixed expiry was evident in the file writer.

Read events in file order. Each has a sequence, millisecond time, type and data. A `user/message` can be a prompt or injected context. Its source distinguishes them. The assembled `assistant/message` holds text, the model in `message.source.model` and a message ID. The selected model can change and a selection event need not precede a response. Ignore replay state, reasoning text and streaming copies of the reply. Filter credentials across the whole visible reply. Use the separate `tool/call` with JSON arguments and pair its `callId` with `tool/result` by `message.toolCallId`. Ignore replacement results added during compaction. A `session/title` can change, and the last one is the session's title. The agent ignores a title whose source is `fallback`, which is dsh's own cut of the opening request.

The writer settles each attempt as either an `assistant/message` or an `assistant/attempt`. Use the assembled usage when available, otherwise the last usage sample in the stream. Count retries separately. An attempt without a message ID uses its recording key and event sequence. Leave the model unknown when the writer omits it.

Usage gives ordinary input and output, with cache reads and writes separate. Reasoning, when reported, is part of output. In the sample, every reported total matched the sum of ordinary input, cache reads, cache writes and output. The pi-ai adapter omits zero cache counts. Missing or inconsistent usage gives no estimate.

[DeepSeek's direct API rates](https://api-docs.deepseek.com/quick_start/pricing/) vary by time of day and Chinese public holidays. FleetFrog has no holiday calendar, so direct API usage has no price. The [Fireworks serverless price](https://fireworks.ai/models/deepseek-ai/deepseek-v4p1-flash-1214) on 23/12/2026 for `accounts/fireworks/models/deepseek-v4p1-flash-1214` was US$0.15 per million ordinary input tokens, US$0.003 for cached input and US$0.60 for output. This is the provider and model recorded on each sampled response.

## Grok Build

The `cursor-agent` builds checked on Linux and macOS were 2026.11.22-e9042b2 and 2026.11.24-c48120c. After the unified Grok 2.0.25 update, sessions started through T3 Code still used this layout. FleetFrog collects those sessions and skips terminal sessions saved in `~/.grok/sessions`. Recent ACP runs leave two records under `~/.cursor/projects/<folder>/`. Match them by the exact `agent-<uuid>` in the same project.

- `agent-transcripts/<id>/<id>.jsonl` contains user and assistant messages in file order, with text and tool inputs. The writer can append or replace the transcript. Subagent files can appear under `<id>/subagents/<child>.jsonl`. The sampled rows had no message times, call IDs, results, model, usage or fork markers. An ID retained on resume or copy identifies the same session. Separate IDs alone cannot establish ancestry. No fixed retention period was evident.
- `sdk-agent-store/<hash>/index.db` is a live SQLite database in WAL mode. The `agents` table supplies the ID, title, absolute working folder in `workspace_ref`, creation time and update time. The folder slug loses punctuation. The `run_events` table records each tool call with its ID, arguments and result. The `runs` table records the run ID, agent ID, turn number, status, start and finish times, model, `result` and `usage_json`. Times are ISO timestamps. Each sampled agent had one run. Run times do not date individual messages. In [the published SDK](https://www.npmjs.com/package/@cursor/sdk/v/1.7.0), `startLocalRun` loads the latest checkpoint before `markRunStarting` records the time. A run can also resume or summarise work without a new prompt.

Read the index with a short read-only query that includes committed WAL updates. Select only the fields needed. Exclude `metadata_json`, which contains an encryption key, and leave the separate message blobs in `agents/<id>/store.db` alone. The transcript has no tool results, so FleetFrog takes them from `run_events`. It matches a call to the transcript by what it ran, searched for, read or edited, in order, and puts the results after the message that made the calls. A result shows a command's output, an error or the files a search found. Anything else shows as `[omitted]`, including what a file holds and the lines a text search matched. A transcript without an index entry still supplies prompts and tool inputs. A child transcript inherits the folder and links to its parent. A child has its own checkpoint and inherits neither its parent's answers nor its usage. Changes to the parent's counts cannot block a child update.

### Keeping reasoning private

The [1.5.5](https://www.npmjs.com/package/@cursor/sdk/v/1.5.5) and [1.7.0](https://www.npmjs.com/package/@cursor/sdk/v/1.7.0) SDK writers can combine an answer and private reasoning in one text block. Either can also appear alone. A blank line cannot reliably separate them. In both versions, `finalAssistantText()` reads the last assistant message. The SDK records thinking separately and writes the final answer to `runs.result`. An explicit summary request can put a summary there instead.

Keep prompts, tool inputs and final answers that the index confirms. Before matching, trim surrounding whitespace from the result and reduce three or more consecutive line breaks to two, as the SDK does. Where a transcript block equals that result or starts with that result followed by a blank line, filter the result for credentials and emit only that text. Mark other assistant text as a gap. This omits text between steps. When no block matches a run's result, FleetFrog adds the result at the end of the conversation, with the time the run finished.

### Copies and updates

Match each transcript to its own project first. Across copies of the same session, combine runs by run ID, preferring a reconciled report over a missing one and a finished run over one still in progress. If a store is unreadable, the agent can still collect new sessions. The agent can append to a matching conversation. When the hub still has the last upload, a replacement must retain a known folder and all previously reported runs. The agent saves the accepted position, whether the folder was known, hashes of the run IDs with counts, and the number of the last event in each run. If an index disappears or loses its tool calls, replacement waits until the missing information is available again, even from a different copy.

The hub uses the recorded title when available and still checks the opening request for the session that started it. An explicit app title takes precedence. The agent includes a digest of the selected index fields in its checkpoint. A change in either source makes it read the transcript from the start and compare it with the hub's copy. This picks up a run that finishes after the last message. The [synthetic transcript](../../apps/agent/tests/fixtures/grok-build.jsonl) and [index](../../apps/agent/tests/fixtures/grok-build.sql) exercise this path without a Grok account.

### Token accounting

A user can steer a running task with another message. A run can also start without a new message. The agent puts usage after the session header, in run order, without assigning it to prompts.

Some index rows have no transcript or no usage. FleetFrog skips a row until its transcript appears. Missing usage stays unknown. All runs with counts used `grok-4.7`. The [Grok 4.7 API prices](https://docs.grok.com/developers/models/grok-4.7) on 23/12/2026 were US$2 per million ordinary input tokens, US$0.50 for cached input and US$6 for output. These are standard rates. A run can span many requests, so its total cannot tell us whether any one request reached the long-context rate.

The same model reports input in two ways. Reconcile each run independently. Reasoning is a subset of output. All reported cache writes were zero.

- In most runs, `totalTokens` equals `inputTokens + outputTokens`. Subtract cache reads from input to get ordinary input.
- In the rest, `totalTokens` equals `inputTokens + cacheReadTokens + outputTokens`. Input already excludes cache reads.
- Leave totals that cannot be reconciled unknown. Adding reasoning to output or counting cached input twice overstates usage.

### Other locations

The older ACP folders under `~/.cursor/acp-sessions/<uuid>/` contained only `meta.json` with a version and working folder in the Linux sample. They supply no transcript. Their IDs differ from the newer project records. Older `~/.cursor/chats/<hash>/<uuid>/meta.json` files can include dates and a title. The companion database contains blobs whose order cannot establish conversation order. A last selected model cannot identify the model for each response.

The standalone `grok` 1.0.106 guide at `~/.grok/docs/user-guide/17-sessions.md` describes a separate layout under `$GROK_HOME/sessions/<encoded-folder>/<session>/`. The default home is `~/.grok`. It documents `summary.json` for metadata and parent links, `updates.jsonl` for ordered ACP events and `grok usage <session-id>` for per-turn counts. Totals can include inherited turns. There were no standalone sessions to check. This layout is outside the project reader's scope.

## Pi

The [sample session](../../apps/agent/tests/fixtures/activity/pi.jsonl) came from [Pi Coding Agent](https://pi.dev) 1.11.0, talking to a scripted model. That version writes version 3 of its [session format](https://github.com/earendil-works/pi). Pi rewrites a version 1 or 2 file when someone opens it, so FleetFrog reads only version 3.

Each session is one file, `sessions/--<folder>--/<time>_<id>.jsonl` under `$PI_CODING_AGENT_DIR`, normally `~/.pi/agent`. When `PI_CODING_AGENT_SESSION_DIR` is set, the files go straight into that folder. The agent finds it only if its own environment has the variable. It doesn't read the folder from Pi's settings or from `--session-dir`.

Pi looks an ID up only in the current folder, so two sessions can have the same one when someone uses `--session-id`. The agent identifies a session by a UUID made from a hash of `fleetfrog:pi:` and the file's name without `.jsonl`, so the app doesn't show an ID for Pi. An imported session keeps the name of the file it came from, so the name can be anything.

The first row has the version, ID, time and working folder. Every other row is an entry with an eight-character ID, its parent's ID and a time. Entry IDs are too short to identify anything alone, so FleetFrog always joins one with its time.

FleetFrog keeps prompts, replies, tool calls and results, compaction and branch summaries, and messages that an extension gave the model. Branch summaries, an extension's messages and commands someone ran with `!` appear as setup text, because they aren't prompts. A command run with `!!` is left out, because Pi keeps it from the model. Also left out are reasoning, signatures, images, system prompts, labels and an extension's own data. The last `session_info` in the file holds the session's name, and an empty name removes it.

Pi can save several results at the same time. FleetFrog uses each tool's `durationMs` from its result when that duration fits between the call and the result. Otherwise it uses the result time.

The conversation shows when Pi failed to reply or stopped partway through a reply. The hub reads the turn outcome for that prompt, so a failure is visible even when Pi wrote no text.

### Branches and forks

A file is a tree, because `/tree` can return to an earlier point. Pi still adds each entry to the end, starting with the new prompt, so in file order each reply follows its own prompt. An extension can start a reply on another branch without a prompt, and two Pi processes can write to one file. Those replies appear under the last prompt before them in the file.

A fork or clone is a new file that starts with copied entries. The hub links a fork to the original when the agent identified the source file and the reader can open the original. They keep their IDs and times, so they are older than the new file's first row. The first row names the original in `parentSession`. An extension can also set that for a new session with nothing copied, so the agent reports a fork only when the first entry is a copy. It leaves out the usage of copied entries while the original's file is in the same sessions folder and is version 3. Otherwise the fork sends it, so usage from an original that is gone or skipped still counts.

### Tokens and models

Ordinary input, cache reads and cache writes are separate, and reasoning is part of output. A compaction, a branch summary and a tool result can report usage too. Pi doesn't record which model they used, so they count as tokens with no cost. Pi also adds a `usage` entry for work of its own, such as keeping the prompt cache warm. The agent marks all of these as `background`, which counts them in the session and in Usage, but not under a prompt. Pi's `/session` adds up the same entries. Its total for a fork is higher, because it includes the copied ones.

Pi reaches models through many providers, and several gateways use the maker's own model names. FleetFrog has prices for Anthropic, Fireworks, OpenAI and xAI, so the agent sends a plain model name only for those. Any other provider goes in front of the name, as in `github-copilot/claude-opus-5-6`, which has no price.

## OpenCode

The [sample sessions](../../apps/agent/tests/fixtures/activity/opencode.sql) came from [OpenCode](https://opencode.ai) 2.6.7, talking to a scripted model. FleetFrog reads the tables that OpenCode 2 writes. OpenCode 2 imports the sessions of version 1 the first time it starts, so FleetFrog doesn't read the older tables or JSON files. An imported session with no messages has `-1` in `event_sequence`, and imported tool calls have no `time.ran`.

Every session is in one SQLite database, `opencode.db`, in `$XDG_DATA_HOME/opencode`, normally `~/.local/share/opencode`. `OPENCODE_DB` can name another file, relative to that folder unless it's absolute. The agent reads that file as well, but only if its own environment has the variable.

The same database holds the sign-ins for people's model providers. [`opencode_database.rs`](../../apps/agent/src/history/opencode_database.rs) is the only file that opens it. It opens the database read-only and names every column it reads, from these tables:

| Table             | What FleetFrog takes                                              |
| ----------------- | ----------------------------------------------------------------- |
| `session_v2`      | IDs, parent, original of a fork, folder, title, version and times |
| `event_sequence`  | A number that rises each time the session changes                 |
| `session_message` | Prompts, replies, compactions and other messages, in `seq` order  |
| `session_part`    | The text and tool calls of each reply, since OpenCode 2.2.2       |

Never select anything else, copy the file or put a row in an error. Reasoning stays in the database. SQLite may still create or update the `-wal` and `-shm` files beside the database, which is how readers and writers share it. The agent reads a session in short pages, so it doesn't hold up OpenCode's own writes.

The agent checks the session's `event_sequence` and update time. It reads an active session again when it goes quiet. OpenCode edits a reply in place until its tools finish. The agent waits for the last reply to finish, or for the session to be quiet for 10 minutes.

FleetFrog's recording key is a UUID made from a hash of `fleetfrog:opencode:` and the ID, so the app doesn't show OpenCode's ID. A subagent is a session of its own that names its parent.

Left out are reasoning, data that OpenCode replays to a provider, images and attachments. Text that OpenCode or a skill added appears as setup text. A command someone ran with `!` appears once they send another prompt, because that's when OpenCode adds it to the conversation.

### Undo and forks

Undo deletes messages from the end of a session once someone sends another prompt. FleetFrog keeps the messages it already has and adds the new ones after them. Such a session can't be read again from the start, so from then on the agent always waits for the last reply to finish, however long that takes.

A fork starts with copied messages. They keep their times, so they are older than the fork. The agent leaves out a copied reply's usage while the original session still holds that reply. Otherwise the fork sends it.

### OpenCode's tokens and models

OpenCode stores reasoning apart from output, so the agent adds them together. It marks a compaction's tokens as `background`. `opencode stats` leaves compactions out, so its totals are lower. Neither counts the request that names a session, because OpenCode adds its tokens to the session's total without saying when or with which model.

A model from a provider other than Anthropic, Fireworks, OpenAI or xAI has the provider in front of its name, [as with Pi](#tokens-and-models). The hub looks up the price using the full name. The agent sends no usage for the `claude-agent` provider. It runs Claude Code, whose own log already counts those tokens.

## Kimi Code

The [sample session](../../apps/agent/tests/fixtures/activity/kimi-code.jsonl) is written by hand after sessions that [Kimi Code](https://github.com/MoonshotAI/kimi-code) 2.11.0 recorded while talking to a scripted model. That version writes version 1.5 of its log. FleetFrog reads any log whose `min_protocol_version` is 1.5 or lower, or whose `protocol_version` is when the first is missing.

Each session is a folder, `sessions/<workspace>/<session>` under `$KIMI_CODE_HOME`, normally `~/.kimi-code`. The agent opens two kinds of file in it:

- `state.json` has the working folder and the original of a fork. FleetFrog skips a session without one.
- `agents/<agent>/wire.jsonl` is one agent's log. `main` is the session itself, and any other name is a subagent.

`~/.kimi-code/credentials` holds sign-ins, and a session's `tasks` folder holds the output of its background commands. The agent opens neither.

A session's ID is `session_` or `ses_` and a UUID, and FleetFrog uses the UUID. For any other ID, the recording key is a UUID made from a hash of `fleetfrog:kimi-code:` and the ID. Neither is the whole ID, so the app doesn't show one.

The first row of a log has the format's version, and every other row has a type and usually a time. FleetFrog keeps prompts, replies, tool calls and results, and compaction summaries. Text that Kimi Code added, such as a reminder, a finished background task or a skill's instructions, appears as setup text. So does the text of a skill or plugin command, after a prompt with the command as the person typed it. Reasoning, images, system prompts and the notes that Kimi Code adds to a tool's result for the model are left out.

A provider can reuse a tool call's ID in one session, so the agent identifies each call by the row's own `uuid` when available, otherwise by the call ID.

### Undo, forks and subagents

Undo adds a row and removes nothing, so FleetFrog keeps the messages that were undone.

Resuming a subagent reuses its ID. FleetFrog distinguishes runs by task ID. For swarm runs without a task ID, it uses the subagent ID, parent call and start time.

A fork starts with a copy of the original's rows, with their IDs and times, and then a `forked` row. The agent sends the usage of the copied rows too. A response's key is its step's `uuid` and time, which are the same in both sessions, so the hub counts it once.

### Kimi Code's tokens and models

Ordinary input, cache reads and cache writes are separate, and reasoning is part of output without a count of its own. When Kimi Code writes a reply's usage before its text, the agent holds the usage until the text has gone, so both belong to the same reply. If Kimi Code is killed between the two, that reply's usage arrives only when the session continues. Usage that isn't for a reply, such as a compaction's, is marked as `background`.

[As with Pi](#tokens-and-models), the agent drops the provider prefix for Anthropic, Fireworks, OpenAI and xAI. Models from a Kimi account start with `kimi-code/`. FleetFrog has prices for the ones on Kimi's price list. `kimi-for-coding` has none, because the name covers whichever model Kimi serves.

### Kimi Code's activity

A command can run in the background, so its call has a result before the command ends. The agent then takes the outcome from the `task.terminated` row with the same task ID. Replacing a whole file with `Write` reports no removed lines, because the log doesn't have the earlier text.

## Antigravity

FleetFrog reads the sessions of Antigravity's command line, `agy`, and of the apps that run it, including its editor and T3 Code. Google doesn't publish the format, so FleetFrog's reader follows [SpecStory's description](https://github.com/specstoryai/getspecstory/blob/main/specstory-cli/pkg/providers/antigravitycli/ANTIGRAVITY-FORMAT.md) of the log and the message definitions that [agy-reader](https://github.com/mjacobs/agy-reader) extracted from the program. [ccusage](https://github.com/ccusage/ccusage) and [tokscale](https://github.com/junhoyeo/tokscale) read the tokens from the same fields. The [sample log](../../apps/agent/tests/fixtures/activity/antigravity.jsonl) and [sample database](../../apps/agent/tests/fixtures/activity/antigravity.sql) are written by hand from those descriptions.

Each app keeps its sessions in a folder of its own, with the same files in each:

- `~/.gemini/antigravity-cli` for the command line, `~/.gemini/antigravity` for the editor, and any other folder there named `antigravity-*`, such as `antigravity-insiders`.
- `providers/antigravity/<instance>/antigravity-acp` for T3 Code, under `userdata` or `dev` in `~/.t3` or `T3CODE_HOME`. T3 Code names the folder after the SHA-256 of the instance's ID, so each instance has its own.

A session found in several folders is collected once. The agent looks for these files for each session.

- `brain/<session>/.system_generated/logs/transcript_full.jsonl` has the conversation, one step to a row.
- `brain/<session>/.system_generated/tasks/task-<step_index>.log` has the output of a background command.
- `conversations/<session>.db` has the tokens, the model, the working folder, and the session that started this one or that it was forked from. The values are protocol buffers, and the agent decodes only those fields.

It never opens the sign-ins in these folders. SQLite adds any missing `-wal` or `-shm` file beside a database, even to read it. So when the `-wal` file is missing or empty, the agent opens the database as immutable. When only the `-shm` file is missing, it leaves the session until the app opens the database again. Older versions encrypted the database, as `conversations/<session>.pb`. A session with one of those, or with a database FleetFrog can't read, has its conversation but no tokens or folder. The editor encrypts the messages in its database, but not the tokens, and its versions from about 2.30 also write the log. FleetFrog skips a session with no log.

FleetFrog keeps prompts, replies, tool calls and results, and compaction summaries. A prompt is the text inside `<USER_REQUEST>`. System messages appear as setup text. Reasoning and the time and settings that Antigravity adds to a prompt are left out.

### Matching calls with results

A result doesn't name its call. Results have the step numbers that follow the reply that made the calls, and calls that run together can finish in another order. So the agent matches a result by the kind of tool first, and then by its number. A `GENERIC` result with an `exit_code` belongs to a command. Otherwise the agent matches it to a tool that has no kind of its own. A result can reach the log before its reply. The agent holds it until the reply arrives. If a result's number is past its reply's calls, the agent waits for the next prompt or reply before it matches it.

Antigravity can mark a command's result as `DONE` even when the command failed. The agent checks `exit_code` on both `GENERIC` and `RUN_COMMAND` results. Older logs can give the exit code in the text of a `RUN_COMMAND` result.

For a `RUN_COMMAND` step marked `RUNNING`, the agent adds the task output to the result once the file has been quiet for ten minutes. It keeps up to 8 MiB through the last complete line of a larger file. When a task log changes, the agent checks that conversation again. The output alone can't tell it whether the command succeeded.

### Antigravity's tokens and models

Each row of `gen_metadata` is one response, with the steps it produced. Input, cache reads and cache writes are separate, and reasoning is part of output. Some tokens are only in the metadata of the reply's row in `steps`. When both have them, the agent keeps the larger counts. A retry has its own usage, marked as `background`, but the response's own usage can be the sum of its retries. The agent then sends the retries and leaves the sum out, so each prompt keeps the price for its own size. The database can be saved after the log, so the agent reads a session once more after both files have been quiet for 10 minutes, to put late tokens in their place.

A response without an ID gets a key from its reply's time, step, attempt number and output, which are the same in a fork, so the hub counts it once.

The model is the name people see, such as Gemini 3.8 Flash, without its effort. When that is missing, FleetFrog uses the internal name, also without the effort of a Gemini model.

## ZCode

The [sample database](../../apps/agent/tests/fixtures/activity/zcode.sql) is written by hand from [ZCode's CLI source](https://github.com/zai-org/ZCode/tree/82a618d43999f50b22115cfba5d602ec2c6b9e8b/apps/zcode-cli). FleetFrog reads `~/.zcode/cli/db/db.sqlite` and any database named by `ZCODE_SESSION_DB_PATH` or `ZCODE_SESSION_DB` in the agent's environment. It skips the older JSONL logs.

The agent opens SQLite read-only. It checks update times and the last message sequence. For active sessions it counts requests and completed turns. For quiet sessions it checks the latest request outside a turn, such as an MCP sampling request. ZCode edits replies and tool results in place. The agent waits for the last reply and its tools to finish, or for the session to be quiet for 10 minutes. It reads the messages ZCode still stores, including any it kept after a rewind.

Messages and parts follow `sequence`, with unnumbered rows last. Within a reply, `blockIndex` gives the order of text and calls when every block has one. The agent leaves out reasoning, attachments, system prompts and messages meant only for the model. Launching a workflow counts as a prompt. A compaction leaves a marker without its hidden text.

ZCode replaces call IDs in a fork. FleetFrog identifies a call by the reply and call start times, tool name and position in the reply. The recording key hashes `fleetfrog:zcode:` and the session ID as [OpenCode](#opencode) does. A fork names the original in `parent_id`. For a subagent this field names the parent, and the parent's tool part gives the child's ID in `metadata.childSessionId`.

The agent takes each reply's tokens from the assistant message. Forks keep the times, model and token counts of copied replies, so the hub counts them once. If a request has no message with token counts, the agent takes its counts from `model_usage` and records them separately. This includes compactions and failed attempts. ZCode can include cache reads and writes in the input count or record them separately. FleetFrog checks which sum is closer to the provider's total, using ZCode's computed total when the provider gives none. Output includes reasoning. FleetFrog uses [Z.ai's API prices](https://docs.z.ai/guides/overview/pricing) for listed GLM models from Z.ai, including its coding plans. A GLM model from another provider keeps that provider's name.
