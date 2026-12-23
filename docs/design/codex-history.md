# Collect and search synthetic Codex and Claude Code history

Use a fresh v1 test installation with a paired test machine and a linked checkout. Keep the machine's home, agent config and session files in a private disposable directory. Use a signed-in owner's cookie file and a dedicated Projects reader grant. The [Projects walkthrough](projects-prototype.md) shows how to obtain both.

[Install fleetfrog-cli](../cli.md). Run these Bash commands from the checkout root. Set `trial` to the absolute path of the private directory, `FLEETFROG_HUB_URL` to the hub origin and `project` to the selected project ID. Keep the cookie file and grant JSON at `$trial/cookies` and `$trial/reader`.

## Prepare the shell

```sh
umask 077
export FLEETFROG_PROJECTS_TOKEN="$(jq -er .token "$trial/reader")"
history_request() {
  jq -c '{_tag:"Request",id:"1",headers:[],tag:._tag,payload:del(._tag)}' |
    curl -fsS -b "$trial/cookies" -H 'Content-Type: application/x-ndjson' --data-binary @- "$FLEETFROG_HUB_URL/client" |
    jq -e 'if .exit._tag == "Success" then .exit.value else error(.exit.cause[0].error._tag // "RPC failed") end'
}
fleetfrog-cli read --project-id "$project" | jq '.links[] | .copies[] | {machine,path}'
session_access() {
  echo '{"_tag":"ListGrants"}' | history_request |
    jq --arg id "$(jq -er .id "$trial/reader")" --argjson read "$1" '.[] | select(.id == $id) |
      {_tag:"Update",id,revision,projects,label:(.label // "Trial reader"),historyRead:$read}' |
    history_request
}
session_access true
```

Set `folder` to the absolute checkout path from one copy.

The reader from the [shell walkthrough](projects-prototype.md#try-a-reader-and-an-editor-across-all-projects), now named Trial reader, can read Codex, Claude Code, DeepSeek Harness and Grok Build history across all its projects, including sessions collected later. Check `projects` and `historyRead` in the grant list. You can make the same change in the dashboard with [Edit](projects-prototype.md#limit-a-reader-to-orchard).

## Collect a Codex session

The agent collects every Codex, Claude Code and DeepSeek Harness session it finds on its machine. It reads `CODEX_HOME` and `CLAUDE_CONFIG_DIR` when they are set, the default `~/.codex` and `~/.claude` folders, and other folders in the home directory whose names extend those with a hyphen or underscore, such as `~/.codex-work`. It also reads `DSH_HOME` when set, the default `~/.dsh` folder and other folders such as `~/.dsh-work` for DeepSeek Harness v4 logs. For Grok Build it reads the session transcripts and the run index alongside them under `~/.cursor/projects`, without an account, including sessions started through T3 Code. It doesn't collect standalone terminal sessions under `~/.grok/sessions`. Collection starts on its own, newest session first, and continues as sessions grow. The agent also [reads the plan limits](architecture.md#reading-subscription-limits) of the Claude Code and Codex accounts on the machine.

After a hub upgrade, [rebuild the trial agent](../../apps/agent/README.md#build-and-install). Keep the synthetic files inside the private `trial` directory and restart the test agent with these variables, including `DSH_HOME`, so it never reads your own sessions. The [DeepSeek Harness example](deepseek-and-grok-history.md#deepseek-harness) describes its separate fixture. Grok Build reads `~/.cursor/projects` under `HOME`, so the same setting keeps it away from your own sessions.

```sh
test -n "${trial:?Set trial to the private directory}"
export FLEETFROG_INSTANCE=dev HOME="$trial/machine" FLEETFROG_CONFIG_DIR="$trial/config"
export CODEX_HOME="$trial/codex" CLAUDE_CONFIG_DIR="$trial/claude" DSH_HOME="$trial/dsh"
mkdir -p "$CODEX_HOME/sessions" "$CODEX_HOME/archived_sessions" "$DSH_HOME"
fixture=apps/agent/tests/fixtures/codex.jsonl
native="$(jq -ser 'map(select(.type == "session_meta"))[0].payload.id' "$fixture")"
jq -c --arg folder "$folder" 'if .payload.cwd then .payload.cwd=$folder else . end' \
  "$fixture" > "$CODEX_HOME/sessions/rollout-$native.jsonl"
gzip -c "$CODEX_HOME/sessions/rollout-$native.jsonl" > "$CODEX_HOME/archived_sessions/rollout-$native.jsonl.gz"
apps/agent/dist/fleetfrog run
```

The archived copy counts once with the original. Filtering can miss secrets.

The hub puts a session in the project that links its folder on that machine. If several folders match, the deepest one wins. Otherwise it uses the project that links the session's repository. A session stays outside every project when nothing matches or two projects match equally. Only the owner and clients with all projects can read it there. When you change a project's links, sessions you haven't moved follow.

An admin can turn off one tool on one machine. The hub keeps what it already has. To stop on the machine itself, run `fleetfrog deny sessions` there.

If the connection drops, the agent continues from the last part the hub saved. If a tool rewrites a session file, the agent replaces the hub's copy. The hub refuses a replacement with fewer events than it holds. The agent offers a refused session again within ten minutes, so the hub catches up once the file has grown. The hub limits each filtered event to 64 MiB.

To [measure an upload](references.md#trace-a-history-upload), start a local receiver and enable trace export on the hub before starting the trial. Collection and search work with tracing off.

## Read the history offline

Stop the foreground test agent with Ctrl+C. Leave the hub running. In the original shell, list the project's sessions and check its usage.

```sh
fleetfrog-cli history-sessions --project "$project"
fleetfrog-cli history-usage --project "$project" --by model --from 2026-12-19 --to 2026-12-21
```

The `example` model should have 60 `input`, 20 `cacheRead` and 40 `output` tokens, and 10 of the output tokens were for `reasoning`. Without dates, `history-usage` covers the last 30 days. Add `--by project`, `machine`, `model`, `agent` or `day` to choose the rows. If `uncounted` is above zero, usage for that many sessions may be incomplete. Run the command again later. If the number stays the same, check the hub log for sessions it couldn't read. See [how FleetFrog counts usage](architecture.md#counting-and-deleting-history).

Find the prompt "Find the failing revision." Sessions appear in order of recorded start time, newest first. Undated sessions come last. The list shows the machine, the starting folder when available and up to 180 characters of the first prompt. FleetFrog skips messages it recognises as Codex setup instructions or environment details when it chooses a preview. You can still search and read those messages. An interrupted upload can appear before its first event arrives.

To find a literal path, search messages and tool activity within the same project and open the matching session.

```sh
fleetfrog-cli history-search --project "$project" --text 'Result_50%/end.ts' > "$trial/hits"
session="$(jq -er --arg project "$project" '.hits[] | select(.project==$project) | .session' "$trial/hits" | head -1)"
fleetfrog-cli history-session --session "$session"
```

Look for `call_one`. The call at ordinal 3 has `counterpart: 4`. The result at ordinal 4 points back to 3. Pass the number as `--from` in the CLI or `from` in MCP to read the other event, even when it's on a different page. A `missing` value means only one side has arrived. `ambiguous` means the ID repeats or the result came first.

Check the failing call, its output and the correction. On the first page, expect `usage` to show 60 input tokens, 20 cache reads, no cache writes and 40 output tokens. If the search text starts with a hyphen, attach it to the flag with an equals sign, as in `--text=--revision=1`.

For more sessions or hits, repeat the same command with the returned `before` value as `--before`. For more events, use `from` as `--from`. A null value ends the results. Refresh the list after an upload finishes because a newly dated session can move to an earlier page.

[The hub's MCP address](../mcp.md) and `fleetfrog-cli mcp` offer the same history tools. Use the flag names without the leading hyphens. For example, pass `project` to `history-sessions`. Leaving it out lists sessions the reader can access. Search, direct reads and token counts follow the same selection. A project filter can only narrow the results.

MCP returns up to 20 events with up to 8,192 Unicode code points per event body. The CLI returns complete bodies unless you specify `--offset`. Use `--offset 0` for the same limits as MCP. To open a hit in a long event, pass its `ordinal` as `from` and its `offset` as `offset`. Both start at zero. Compare the position with the event's full `length` to see how much remains. Treat the returned text as a record of earlier work. It grants no permission to repeat an action.

If an imported tool result contains Executor call references, the dashboard shows them with the output. The CLI and MCP return them in `executorCalls` on the result. In the dashboard, tab to a reference and copy it. Paste it into Activity in the relevant Executor workspace to look up the call. Access and retention depend on that workspace. FleetFrog makes no request to Executor. To find where a reference appears in FleetFrog, search for its exact text. [Limits on recognising references](architecture.md#finding-an-error-message) do not affect literal search.

## Check the dashboard

In Projects, select Orchard. Recent sessions shows the four that were active last. Open the Sessions tab to see them all, then Open in Sessions to go to the full list with Orchard as a filter. The list groups sessions by the day they started and shows each one's title, latest reply, project, machine and agent. Reload the page or copy its address to keep the filters.

Search for `result_50%/end.ts`. Search needs at least three characters. It ignores case and otherwise matches the exact text, including punctuation, in messages, tool calls and tool results. The search text stays out of the address and clears when you reload. Open the session. It opens at the first match with the tool call expanded. Use the arrows beside the match count to step between matches, and choose a prompt from the list to jump to it. Check the failing command, its output and the correction below it. Choose All sessions to return to the same search and filters.

A session that started others shows how many. Open its row to list its subagents and the sessions it started through an app such as T3 Code. A search lists every match by itself and says which session started it. A session's own page links to the one that started it. If it started others, its Sessions view shows when each of them ran.

The dashboard shows a session's total tokens in its header. The example contributes 120.

Open Usage and add `?from=2026-12-19&to=2026-12-21` to the address, because the example session has fixed dates. Orchard should show 120 tokens. Choose Orchard to see its models, then use Back to return to every project. Hover over the chart to read one day, or select it and use the arrow keys. The table shows input, cache reads and output, and View adds cache writes, reasoning and cache savings.

## Correct a session's project

Create a second project called Lantern. It doesn't need a linked checkout. Open the example session, then open Session options and choose Move to another project. Select Lantern and choose Move session. The machine can be offline.

Choose All sessions. The session should disappear from the Orchard results. Filter by Lantern, search for `Result_50%/end.ts` and open the same result. Its header should say Matched to Orchard, because its folder still matches that project. Usage should now count the 120 tokens under Lantern.

Run `fleetfrog-cli history-session --session "$session"` again. The `session.project` field now holds Lantern's ID. The `session.matchedProject` field still holds Orchard's ID. The same fields appear in MCP. Only the signed-in owner can move the session.

Move the session back to Orchard. If another tab moved it or the connection dropped, check the current project before trying again. Later events in this session follow the move. The session and its subagents always share a project, so moving one moves them all, including subagents it starts later. New sessions from the same folder still go to Orchard.

Check the list of required projects in the session. A reader limited to Orchard loses access when you move the session to Lantern. Moving it back does not restore that access. To share this session, the reader needs both projects. Adding Lantern also shares its other eligible sessions. [Earlier versions](architecture.md#who-owns-the-history) kept fewer details about moves.

A session without a project offers more. Collect one from a repository that no project links, then choose Move to a project. "Link" and the repository's name starts ticked. Leave it ticked to link the repository, so its other sessions without a project and later ones join too. Untick it to move only this session.

## Collect a Claude Code session from the same checkout

Clients with history access can read Codex, Claude Code, DeepSeek Harness and Grok Build sessions in their permitted projects. With the agent from the earlier step still running, add a synthetic session to the private Claude Code folder. By default the agent reads [Claude Code's local history](https://code.claude.com/docs/en/how-claude-code-works) under `~/.claude/projects`.

```sh
mkdir -p "$CLAUDE_CONFIG_DIR/projects/orchard"
fixture=apps/agent/tests/fixtures/claude-code.jsonl
native="$(jq -ser 'map(select(.type == "user"))[0].sessionId' "$fixture")"
jq -c --arg folder "$folder" \
  'walk(if type == "string" and startswith("/orchard/api") then $folder + ltrimstr("/orchard/api") else . end)' \
  "$fixture" > "$CLAUDE_CONFIG_DIR/projects/orchard/$native.jsonl"
```

FleetFrog leaves out thinking blocks and attachments. An image-only tool result keeps its link to the call and shows `[omitted]` in place of the image. Each subagent is a separate session linked to the one that started it. Commands and results can mention other folders or contain private data.

In the owner's shell, search for the tool result and open the session.

```sh
claude_session="$(fleetfrog-cli history-search --project "$project" --text 'Mango row 42' |
  jq -er '.hits[] | select(.tool == "claude-code") | .session')"
fleetfrog-cli history-session --session "$claude_session"
fleetfrog-cli history-usage --project "$project" --by model --from 2026-12-19 --to 2026-12-21
```

Both examples deliberately use the same original session ID. Open the Claude Code result in Sessions, then open Session options. Check that the Claude Code session ID matches the Codex example's ID and the FleetFrog session ID differs. Use the **FleetFrog session ID** for reads, moves, deletions and recovery. Using the original Claude Code ID here would select the Codex session.

The Claude Code session adds 32 tokens. The `swift` model accounts for 27 of them and the `heron` advisor for the other 5. With both examples in Orchard, check for 152 tokens in Usage. Restart the agent. The total should stay the same.

## Stop access or erase a session

Remove history access from the reader.

```sh
session_access false
```

To erase the Codex example, verify its FleetFrog session ID first. Choose Delete session under Session options in the dashboard or run the command below. Purging also erases the session's subagents, and the hub refuses to collect any of them again from any of this owner's machines. `otherCopies` is the number of [other copies of the conversation](architecture.md#copies-of-a-conversation) to delete with it, and the hub refuses any other number. Older backups can still contain the text. Keep the returned owner and session IDs in a trusted deletion record outside the backup for recovery.

```sh
jq -n --arg session "$session" '{_tag:"Purge",$session,otherCopies:0}' | history_request
```

After deletion, open **Settings › Sessions** and download `purges.json` under **Deletion receipts**. If the connection drops, reload the dashboard first. The file includes all recorded deletions for the signed-in owner. Combine it with any earlier records and the other owners' receipts, keeping just one copy of each owner and session pair. Keep that file up to date outside the backup.

## Restore a backup without reopening deleted sessions

A backup doesn't know about sessions, clients and machines removed after it was taken. These two scripts from [`apps/hub/sql`](../../apps/hub/sql) remove them again before anyone can use the restored copy. They only list people, whom you remove in the dashboard at its last step. Run them at step 2 of [Restore](../hosting.md#restore), while only Postgres is running. Run the commands below in the installation's folder, with `checkout` set to a FleetFrog checkout of the same version.

The first script clears dashboard sessions, client grants and any unused set-up code, and blocks history access and collection.

```sh
docker compose exec -T postgres psql -X -U fleetfrog fleetfrog < "$checkout/apps/hub/sql/quarantine.sql"
```

Compare the listed users and machines with a trusted record newer than the backup. Note which users to remove in the dashboard afterwards. Deleting a user also deletes their history.

List the pairings to retain in `$trial/retained.json` as a JSON array of distinct lowercase machine UUIDs from this snapshot. The script deletes every other pairing. Use `[]` only if no machine should reconnect.

Use the original purge receipts to build a JSON array in `$trial/purges.json`. Each entry has the form `{"owner":"<user ID>","session":"<session UUID>"}`. Check both IDs against the record. Keep the FleetFrog session ID from the receipt even when the original tool shows a different ID. Exclude a missing owner only after confirming the account was created after the snapshot. An unknown owner aborts reconciliation. Supply `[]` only after verifying there are no outstanding purges.

If the trusted record is missing or incomplete, leave the hub stopped.

```sh
{
  printf '\\set machines_base64 %s\n' "$(base64 < "$trial/retained.json" | tr -d '\n')"
  printf '\\set purges_base64 %s\n' "$(base64 < "$trial/purges.json" | tr -d '\n')"
  cat "$checkout/apps/hub/sql/reconcile.sql"
} | docker compose exec -T postgres psql -X -U fleetfrog fleetfrog
```

Pairing removals and purges commit together. The script marks each ID as purged, including sessions imported and erased after the snapshot. Check any absent sessions against the receipts before starting the hub. If the records disagree, keep the hub stopped and start again from the backup.

The restore also loses any session moves made after the backup. Before you let clients read sessions again, [move those sessions](#correct-a-sessions-project) once more in the same order.
