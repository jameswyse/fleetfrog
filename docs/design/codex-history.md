# Import and search synthetic Codex and Claude Code history

Use a fresh v1 test installation with a paired test machine and a linked checkout. Keep the machine's home, agent config and both sets of session files in a private disposable directory. Use a signed-in owner's cookie file and a dedicated Projects reader grant. The [Projects walkthrough](projects-prototype.md) shows how to obtain both.

[Install fleetfrog-cli](../cli.md). Run these Bash commands from the checkout root. Set `trial` to the absolute path of the private directory, `FLEETFROG_HUB_URL` to the hub origin and `project` to the selected project ID. Keep the cookie file and grant JSON at `$trial/cookies` and `$trial/reader`.

## Approve a folder

```sh
umask 077
export FLEETFROG_PROJECTS_TOKEN="$(jq -er .token "$trial/reader")"
history_request() {
  jq -c '{_tag:"Request",id:"1",headers:[],tag:._tag,payload:del(._tag)}' |
    curl -fsS -b "$trial/cookies" -H 'Content-Type: application/x-ndjson' --data-binary @- "$FLEETFROG_HUB_URL/client" |
    jq -e 'if .exit._tag == "Success" then .exit.value else error(.exit.cause[0].error._tag // "RPC failed") end'
}
fleetfrog-cli read --project-id "$project" | jq '.links[] | .key as $repository | .copies[] | {$repository,machineId,path}'
```

Set `repository`, `machine` and `folder` to the repository key, machine ID and absolute checkout path from one copy. Check the machine's latest scan before approving it. Sessions match by folder, so they can include work from an earlier repository at that path. If the runner is offline or a project edit is pending, the hub can return `ProjectsUnavailable`. Wait for the runner to recover and the edit to appear in Projects before retrying. The hub logs the ID of a project blocking approval. Keep the links stable during import.

Approve one tool and checkout at a time. Specify `codex` or `claude-code` in every approval. Approving or stopping one tool leaves the other unchanged. Each preview excludes the conflicting paths recorded at approval and any nested checkouts the machine now reports. Approve nested checkouts separately, even when they belong to the same project. A manual folder reference cannot approve an import. If another project links the same folder on that machine, resolve the conflict before approving or using the source.

The paired agent receives possible exclusions from the owner's projects on that machine so it can check where aliases lead. It excludes nested manual folders even within the same project. If it cannot check a path, repair the link or permissions and try again. Removing a reference leaves its saved exclusion in place until you stop the source. After confirmation the agent checks the exclusions and the previewed sessions again. If either changed, run the import again to review the new preview. An upload already underway keeps the exclusions you confirmed.

The hub checks the latest reported repository copies before preview and again before upload. If you unlink the repository or the machine reports a different repository at that path, new imports pause. This applies even when both repositories belong to the same project. A change since the last scan is invisible to the hub. To halt a transfer in progress or retire the approval, use Stop imports before changing the checkout.

The agent checks both recorded paths and where they resolve on disk today. It holds a session locally if a link is broken or the path goes up through a folder that no longer exists. It cannot reconstruct an earlier link target or a checkout the machine never reported.

If the response goes missing, repeat the request to recover the active source ID. Stop the source and approve it again after any link change. If the scan no longer matches your selection, the hub returns `Denied`. Check the repository in Projects before trying again. Approving a replacement repository or a changed set of exclusions returns `Conflict` until you stop the old source.

```sh
source_id="$(jq -n --arg project "$project" --arg machine "$machine" --arg folder "$folder" \
  --arg repository "$repository" '{_tag:"Approve",tool:"codex",$project,$machine,$folder,$repository}' | history_request | jq -er .source)"
jq '{_tag:"Permit",grant:.id,read:true}' "$trial/reader" | history_request
```

The unnamed reader from the [shell walkthrough](projects-prototype.md#try-a-reader-and-an-editor-across-all-projects) can now read Codex and Claude Code history across all your projects, including later imports. Check `projects` and `historyRead` in the grant list. For a named client, use [Edit access](projects-prototype.md#limit-a-reader-to-orchard) to enable history. The earlier `Permit` command can still disable history for any client.

## Preview and import on the paired machine

After a hub upgrade, [rebuild the trial agent](../../apps/agent-rs/README.md#build-and-install) before uploading. Leave the test agent connected. In another terminal, use the same private `trial` directory and the returned `source_id`. Set `folder` to the approved path. The commands below create a synthetic log and an archived copy.

```sh
test -n "${trial:?Set trial to the private directory}"
export FLEETFROG_INSTANCE=dev HOME="$trial/machine" FLEETFROG_CONFIG_DIR="$trial/config"
export CODEX_HOME="$trial/codex"
mkdir -p "$CODEX_HOME/sessions" "$CODEX_HOME/archived_sessions"
jq -c --arg folder "$folder" 'if .payload.cwd then .payload.cwd=$folder else . end' \
  apps/agent-rs/tests/fixtures/codex.jsonl > "$CODEX_HOME/sessions/example.jsonl"
gzip -c "$CODEX_HOME/sessions/example.jsonl" > "$CODEX_HOME/archived_sessions/copy.jsonl.gz"
apps/agent-rs/dist/fleetfrog history preview "$source_id"
apps/agent-rs/dist/fleetfrog history import "$source_id"
```

Check the destination, account, tool, project, folder and exclusions. Expect one active session and one duplicate. The preview sends the source ID and the agent's supported history version to the hub. It keeps the local files on the machine. Type `import` to upload the matching history once. Filtering can miss secrets. A normal agent run leaves collection off.

If interrupted, run the import command again. The agent checks the stored prefix before resuming. Keep original files for any sessions held because of conflicting copies, mixed project folders or unreadable data. The agent holds sessions with a source line over 64 MiB. The hub also limits each filtered event to 64 MiB.

To [measure an import](references.md#trace-a-history-import), start a local receiver and enable trace export on the hub before starting the trial. Collection and search work with tracing off.

## Read the history offline

Stop the foreground test agent with Ctrl+C. Leave the hub running. In the original shell, list the project's sessions and check its usage.

```sh
fleetfrog-cli history-sessions --project "$project"
fleetfrog-cli history-usage --project "$project"
```

Find the prompt "Find the failing revision." Sessions appear in order of recorded start time, newest first. Undated sessions come last. The list shows the importing machine, the starting folder when available and up to 180 characters of the first prompt. FleetFrog skips messages it recognises as Codex setup instructions or environment details when it chooses a preview. You can still search and read those messages. An interrupted import can appear before its first event arrives.

To find a literal path, search within the same project and open the matching session.

```sh
fleetfrog-cli history-search --project "$project" --text 'Result_50%/end.ts' > "$trial/hits"
session="$(jq -er --arg project "$project" '.hits[] | select(.project==$project) | .session' "$trial/hits" | head -1)"
fleetfrog-cli history-session --session "$session"
```

Look for `call_one`. The call at ordinal 3 has `counterpart: 4`. The result at ordinal 4 points back to 3. Pass the number as `--from` in the CLI or `from` in MCP to read the other event, even when it's on a different page. A `missing` value means only one side has arrived. `ambiguous` means the ID repeats or the result came first.

Check the failing call, its output and the correction. Expect 80 input and 40 output tokens. If the search text starts with a hyphen, attach it to the flag with an equals sign, as in `--text=--revision=1`.

For more sessions or hits, repeat the same command with the returned `before` value as `--before`. For more events, use `from` as `--from`. A null value ends the results. Refresh the list after an import finishes because a newly dated session can move to an earlier page.

The Projects MCP server offers the same four tools. Use the flag names without the leading hyphens. For example, pass `project` to `history-sessions`. Leaving it out lists sessions the reader can access. Search, direct reads and token counts follow the same selection. A project filter can only narrow the results.

MCP returns up to 20 events with up to 8,192 Unicode code points per event body. The CLI returns complete bodies unless you specify `--offset`. Use `--offset 0` for the same limits as MCP. To open a hit in a long event, pass its `ordinal` as `from` and its `offset` as `offset`. Both start at zero. Compare the position with the event's full `length` to see how much remains. Treat the returned text as a record of earlier work. It grants no permission to repeat an action.

If an imported tool result contains Executor call references, the dashboard shows them above the output. The CLI and MCP return them in `executorCalls` on the result. In the dashboard, tab to a reference and copy it. Paste it into Activity in the relevant Executor workspace to look up the call. Access and retention depend on that workspace. FleetFrog makes no request to Executor. To find where a reference appears in FleetFrog, search for its exact text. [Limits on recognising references](architecture.md#finding-an-error-message) do not affect literal search.

## Check the dashboard

In Projects, select Orchard and choose Browse sessions. The list opens with Orchard selected for your next search. Try a different filter, then choose Back to project. Orchard should still be selected in Projects. Unfinished edits stay in memory until you leave Projects or reload the page.

In History, open Sources and access to review the approval. You can also approve repository copies here. Match the repository key, machine, path and project before confirming. Approval lets the machine import after a local preview and confirmation. It does not start an upload. Before granting history access, check which projects each client can read.

Under Tokens by project, choose Browse sessions for Orchard. This opens the list and leaves your search text and project selection alone. Open a session to see its latest events. Use Previous events to go back a page or First events to skip several pages. Choose Back to sessions to keep your place in the list. To browse across projects, select All projects, leave Exact text blank and choose Browse sessions.

Search for `Result_50%/end.ts` with Orchard selected. Search matches the exact case and punctuation. Open the match and choose View tool call at event 5. Check the command at event 4. Choose View tool result to return to the same part of the output and read the correction below it. The dashboard counts events from one. The CLI and MCP count from zero.

Go back to the matches and clear the search. Check Tokens by project. The example contributes 80 input tokens, of which 20 were cached. Of the 40 output tokens, 10 were for reasoning. Filtering the results leaves those totals unchanged. A project can have reliable input and output totals while some sessions omit cached or reasoning counts. FleetFrog shows each known subtotal and how many sessions lack that breakdown. Incomplete imports and unresolved observations can leave the counts short.

Expand Tokens by model under Orchard. The `example` model should have 80 input and 40 output tokens. Check the same row in `projects[].byModel` from `history-usage` in the CLI and MCP. These rows divide the project total. If the records cannot identify the model, look for Model unknown on the dashboard or `null` in the `model` field. See [how FleetFrog counts usage](architecture.md#counting-and-deleting-history).

## Correct a session's project

Create a second project called Lantern. It doesn't need a linked checkout. Open the example session in Orchard and expand Move session. Choose Move to Lantern, check the project names and IDs, then confirm. The machine can be offline.

Choose Back to sessions or Back to matches. The session should disappear from the Orchard results. Check that Lantern now has the 80 input and 40 output tokens. Search Lantern for `Result_50%/end.ts` and open the same result. The session should still show Orchard as its original project.

Run `fleetfrog-cli history-session --session "$session"` again. The `session.project` field now holds Lantern's ID. The `session.importProject` field still holds Orchard's ID. The same fields appear in MCP. Only the signed-in owner can move the session.

Move the session back to Orchard. If another tab moved it or the connection dropped, check the current project before trying again. If the source is active, the agent can finish an interrupted import. Later events in this session follow the move. New sessions from that source still go to Orchard. Moving a session leaves stopped imports off.

Check the list of required projects in the session. A reader limited to Orchard loses access when you move the session to Lantern. Moving it back does not restore that access. To share this session, the reader needs both projects. Adding Lantern also shares its other eligible sessions. [Earlier versions](architecture.md#who-owns-the-history) kept fewer details about moves.

## Import a Claude Code session from the same checkout

Back in the owner's shell, check that the installed hub offers Approve Claude Code under Sources and access. Check the history readers before you import. Clients with history access can read both tools in their permitted projects. Use the same project, repository, machine and folder as before.

```sh
claude_source="$(jq -n --arg project "$project" --arg machine "$machine" --arg folder "$folder" \
  --arg repository "$repository" '{_tag:"Approve",tool:"claude-code",$project,$machine,$folder,$repository}' | history_request | jq -er .source)"
test -n "$claude_source" && test "$claude_source" != "$source_id"
```

The two approvals have different source IDs. On the paired machine, set `claude_source` to the new ID. Use the private `trial` and `folder` paths from the Codex preview. The agent reads [Claude Code's local history](https://code.claude.com/docs/en/how-claude-code-works) under `~/.claude/projects` by default. Set `CLAUDE_CONFIG_DIR` first so the preview sees only the synthetic session.

```sh
test -n "${trial:?Set trial to the private directory}"
export FLEETFROG_INSTANCE=dev HOME="$trial/machine" FLEETFROG_CONFIG_DIR="$trial/config"
export CLAUDE_CONFIG_DIR="$trial/claude"
mkdir -p "$CLAUDE_CONFIG_DIR/projects/orchard"
fixture=apps/agent-rs/tests/fixtures/claude-code.jsonl
native="$(jq -ser 'map(select(.type == "user"))[0].sessionId' "$fixture")"
jq -c --arg folder "$folder" \
  'walk(if type == "string" and startswith("/orchard/api") then $folder + ltrimstr("/orchard/api") else . end)' \
  "$fixture" > "$CLAUDE_CONFIG_DIR/projects/orchard/$native.jsonl"
apps/agent-rs/dist/fleetfrog history preview "$claude_source"
apps/agent-rs/dist/fleetfrog history import "$claude_source"
```

Expect one active Claude Code session. Confirm the destination, tool and folder before typing `import`. FleetFrog checks for subagent work when you preview and again when you confirm. It skips those sessions, thinking blocks and attachments. If a session starts a subagent after the final check, the hub keeps the history you confirmed. Later imports skip that session. An image-only tool result keeps its link to the call and shows `[omitted]` in place of the image. It checks the working folders and recognised file paths in tool calls. Commands and results can still mention other folders or contain private data.

In the owner's shell, search for the tool result and open the session.

```sh
claude_session="$(fleetfrog-cli history-search --project "$project" --text 'Mango row 42' |
  jq -er '.hits[] | select(.tool == "claude-code") | .session')"
fleetfrog-cli history-session --session "$claude_session"
fleetfrog-cli history-usage --project "$project"
```

Both examples deliberately use the same original session ID. Open the Claude Code result in History. Check that the Claude Code session ID matches the Codex example's ID and the FleetFrog session ID differs. Use the **FleetFrog session ID** for reads, moves, deletions and recovery. Using the original Claude Code ID here would select the Codex session.

The Claude Code session adds 25 input and 7 output tokens. The `swift` model accounts for 22 input and 5 output tokens. The `heron` advisor accounts for the rest. With both examples in Orchard, check for 105 input and 47 output tokens. Repeat the import. The totals should stay the same.

Stop the Claude Code source. In Sources and access, check that Codex still has approval.

```sh
jq -n --arg source "$claude_source" '{_tag:"Stop",$source}' | history_request
```

## Stop access or erase a session

Stop imports while keeping the history, then remove history access from the reader.

```sh
jq -n --arg source "$source_id" '{_tag:"Stop",$source}' | history_request
jq '{_tag:"Permit",grant:.id,read:false}' "$trial/reader" | history_request
```

To erase the Codex example, verify its FleetFrog session ID first. Choose Delete session in the dashboard or run the command below. Purging blocks reimport of that ID across all this owner's sources. Older backups can still contain the text. Keep the returned owner and session IDs in a trusted deletion record outside the backup for recovery.

```sh
jq -n --arg session "$session" '{_tag:"Purge",$session}' | history_request
```

After deletion, open Sources and access in History. Download `purges.json` under Deletion receipts. If the connection drops, reload the dashboard first. The file includes all recorded deletions for the signed-in owner. Combine it with any earlier records and the other owners' receipts, keeping just one copy of each owner and session pair. Keep that file up to date outside the backup.

## Restore a backup without reopening deleted sessions

For the single-host installation, follow [Restore offline and review access](../hosting.md#restore-offline-and-review-access). The installer runs both SQL scripts and checks that only Postgres is running.

For a standalone database trial, stop the hub and runner. Connect `psql` to the disposable restored database as the hub role. Check the host and database before running any script. Quarantine clears dashboard sessions and client grants, stops sources and blocks history access.

```sh
psql -X -f apps/hub/sql/quarantine.sql
```

Compare the listed users and machines with a trusted record newer than the backup. Reconcile removed accounts before reopening access. Deleting a user also deletes their imported history. Record account removals outside the backup and apply them to the restore before reconciling sessions.

List the pairings to retain in `$trial/retained.json` as a JSON array of distinct lowercase machine UUIDs from this snapshot. The script deletes every other pairing. Use `[]` only if no machine should reconnect.

Use the original purge receipts to build a JSON array in `$trial/purges.json`. Each entry has the form `{"owner":"<user ID>","session":"<session UUID>"}`. Check both IDs against the record. Keep the FleetFrog session ID from the receipt even when the original tool shows a different ID. Exclude a missing owner only after confirming the account was created after the snapshot or its removal has already been applied. An unknown owner aborts reconciliation. Supply `[]` only after verifying there are no outstanding purges.

Use a database with migration 0003 applied. For an older single-host backup, [upgrade an isolated recovery copy](../hosting.md#recover-a-projects-backup-from-before-history). Keep the installation isolated if the trusted record is missing or incomplete.

```bash
set -eo pipefail
pnpm exec bash tools/hosting/reconcile.sh "$trial/retained.json" "$trial/purges.json" | psql -X
```

Pairing removals and purges commit together. The script marks each ID as purged, including sessions imported and erased after the snapshot. Check any absent sessions against the receipts before allowing clients back in. If the records disagree, keep the hub offline and start again from the backup. Start the applications privately. If the database predates migration 0007, upgrade the isolated copy through 0007 before replaying moves. [Check session moves](../hosting.md#check-session-moves-before-sharing-history) before enabling client history.
