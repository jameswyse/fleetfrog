# Try the Projects prototype

Use a disposable host with synthetic repositories. Keep the dashboard on loopback and use an SSH tunnel for remote access. For an offline trial, use a browser profile that blocks requests outside loopback. The Gravatar setting can send a hash of the test user's email address to Gravatar. A fresh hub allows anonymous administration until you enable sign-in. Never point this experiment at an existing data directory or database.

Give administrator access only to people you trust with every project. An administrator can reset another account's password and sign in as that owner. Changing a password does not revoke client grants. Review the grant list after recovering an account and revoke any access you cannot account for.

This walkthrough sets `FLEETFROG_PROJECTS=memory` for the hub's first start. `FLEETFROG_PROJECTS` defaults to `cluster`, which needs the cluster runner. Restarting the hub loses projects in memory. Postgres keeps the users, grants, dashboard sessions, machine reports and imported history. Only signed-in owners can use Projects. Finish the [history walkthrough](codex-history.md) before restarting. For persistent projects and a restore into a second installation, use the [Cluster drill](projects-cluster.md). Once the hub records a Projects store, keep sign-in on and use the same store.

## Start a private test hub

Create an empty Postgres 17 database and hub role as the [README](../../README.md#develop) describes, and set `FLEETFROG_DATABASE_URL` and `FLEETFROG_DATABASE_PASSWORD` as it shows. Use a database you can discard.

From the checkout root on Linux with pnpm, Rust, Git, curl and jq installed, run the following in Bash. Use free ports for both listeners.

```sh
umask 077
export ALCHEMY_TELEMETRY_DISABLED=1 FLEETFROG_INSTANCE=dev
export trial="$(mktemp -d)"
echo "$trial"
export FLEETFROG_HOST=127.0.0.1
export FLEETFROG_DASHBOARD_PORT=17420 FLEETFROG_AGENT_PORT=17421
export FLEETFROG_HUB_URL=http://127.0.0.1:17420
export FLEETFROG_DATA_DIR="$trial/hub" FLEETFROG_WEB_ROOT="$PWD/apps/web/dist"
unset FLEETFROG_AUTH_MODE FLEETFROG_DEMO FLEETFROG_AGENT_URL FLEETFROG_AGENT_TLS FLEETFROG_TRACE_PORT
pnpm install --frozen-lockfile
pnpm --filter @fleetfrog/agent build
pnpm --filter @fleetfrog/web build
```

To trace project edits and imports, [start the local viewer](references.md#start-the-local-trace-viewer) in a separate terminal and export `FLEETFROG_TRACE_PORT=14318` in the hub shell. Skip this step to keep tracing off.

```sh
FLEETFROG_PROJECTS=memory pnpm exec node apps/hub/src/main.ts
```

Keep the printed temporary path for the other shells. Open the dashboard at the configured origin. In Settings, open Authentication and turn on email and password. Set up a synthetic owner. Projects starts empty. Repos still opens the original grid.

## Pair a disposable machine

In a second shell at the repository root, set `trial` to the temporary path from the first shell. Use a new agent home so discovery sees only the fixtures.

```sh
umask 077
mkdir -p "$trial/machine/Projects"
for repo in backend dashboard other
do
  folder="$trial/machine/Projects/$repo"
  git init -b main "$folder"
  git -C "$folder" -c user.name=Orchard -c user.email=demo@example.test commit --allow-empty -m "$repo"
  git -C "$folder" remote add origin "https://example.test/orchard/$repo.git"
done
git -C "$trial/machine/Projects/backend" worktree add -b release ../backend-release
fleetfrog() {
  env -i PATH="$PATH" HOME="$trial/machine" FLEETFROG_INSTANCE=dev FLEETFROG_CONFIG_DIR="$trial/config" \
    GIT_CONFIG_NOSYSTEM=1 "$PWD/apps/agent/dist/fleetfrog" "$@"
}
```

Open Fleet, choose Add machine and create a pairing code. Run the displayed `fleetfrog pair` command in the second shell using the function above. Run `fleetfrog deny update` and then `fleetfrog run`. Check that Repos finds three repositories. Projects should still be empty.

## Hand Orchard to a fresh client

[Install fleetfrog-cli](../cli.md) from the same release or build it from this checkout.

In Projects, select Create project, enter Orchard and press Enter. Choose Link repositories, select backend and save. In Manage links, edit the link and enter Membership API as its purpose. Check the main checkout and the release worktree, including their paths and observation times. Copy the full project ID.

### Limit a reader to Orchard

1. Open **Settings › Clients** and choose **Create token**.
2. Enter a name you can recognise. The default shares all current and future projects. It also shares every machine's hostname, operating system, hardware, online status and latest reading, plus active repository keys and labels across the fleet. Choose **Selected projects** and tick Orchard. An ID appears beside names that repeat.
3. Check that only Orchard is ticked. The reader can see Orchard's references, linked folders and every reported copy of a linked repository, including archived copies. It can also see the hostname, operating system, hardware, online status and latest reading of each machine that has one of these.
4. Choose **Create token**, then **Show token**. Save the token in the client's private environment as `FLEETFROG_PROJECTS_TOKEN`. Choose **Done**. The list should show **Can’t read sessions** for this reader. You cannot reveal the token again. If the reply goes missing, choose **Revoke** for the reader and match its client ID to the one in the notice. Revoke it before trying again. Names can repeat.
5. Create another project. Run the CLI or MCP `list` command with the reader token. Only Orchard should appear. New projects stay private until you change the selection.
6. To share conversations and token counts, choose **Edit** for this reader. Select **Allow reading sessions**, check the project list and choose **Save access**. The same token can now read eligible [history](codex-history.md) from both tools. Every agent using the token shares this access.
7. Choose **Revoke** for the reader. Check the name and ID, then choose **Revoke access**. Repeat `list` and expect `Denied`. The projects and recordings stay on the hub.

### Try a reader and an editor across all projects

Use a third Bash shell at the repository root with the same `trial` path. The following commands create two separate clients with access to all current and future projects, inventory keys and machine labels. The editor can also change projects. History starts off for both clients. Keep cookies and grant files private.

```sh
umask 077
export FLEETFROG_HUB_URL=http://127.0.0.1:17420
read -r -p 'Owner email: ' email
read -r -s -p 'Password: ' password
printf '%s' "$password" | jq -Rs --arg email "$email" '{email:$email,password:.}' |
  curl -fsS -c "$trial/cookies" -o /dev/null --json @- "$FLEETFROG_HUB_URL/auth/login"
unset password
grant() {
  jq -c '{_tag:"Request",id:"1",headers:[],tag:._tag,payload:del(._tag)}' |
    curl -fsS -b "$trial/cookies" -H 'Content-Type: application/x-ndjson' --data-binary @- "$FLEETFROG_HUB_URL/client" |
    jq -e 'if .exit._tag == "Success" then .exit.value else error(.exit.cause[0].error._tag // "RPC failed") end'
}
echo '{"_tag":"IssueGrant","access":"read"}' | grant > "$trial/reader"
echo '{"_tag":"IssueGrant","access":"edit"}' | grant > "$trial/editor"
echo '{"_tag":"ListGrants"}' | grant
```

The list returns each client's ID, name, revision, project selection and permissions. The dashboard shows clients created by these commands as **Unnamed client** until you name them. Match each ID against the grant file. Editors always cover all projects. To limit an editor, revoke it and create a token.

The hub issues each token once. Use the reader token to start a stdio server from your MCP client. Pass the hub URL and reader token through the environment.

```sh
FLEETFROG_PROJECTS_TOKEN="$(jq -er .token "$trial/reader")" fleetfrog-cli mcp
```

Call `list` with `{"name":"Orchard"}`, then `read` with the selected `projectId`. Never pick a project by name alone when multiple IDs match. Check both copies. In another shell with the same `trial` path and hub URL, use the editor grant to add the second repository.

```sh
export FLEETFROG_PROJECTS_TOKEN="$(jq -er .token "$trial/editor")"
read -r -p 'Project ID: ' project
fleetfrog-cli link --project-id "$project" \
  --key remote:example.test/orchard/dashboard --purpose Dashboard
fleetfrog-cli read --project-id "$project"
```

Read the project immediately through MCP. Expect two links. The dashboard receives changes as a stream while Projects is open. Select the Manage groups button beside the group filters to add, edit and reorder groups. Select the icon beside a project name to edit its name, icon and group. Drag a project onto a group in the sidebar to move it. Deleting a group keeps its projects. The unrelated repository stays in Repos.

### Find a project by folder

Use the CLI to look up `backend-release/src` on the test machine. Expect Orchard, its Membership API link and the release worktree. The main checkout is a different copy. The parent `Projects` folder alone should match nothing.

In the shell where you ran `link` and `read`, use the machine ID from `list` to make the same query.

```sh
fleetfrog-cli list | jq '.machines'
read -r -p 'Machine ID: ' machine
fleetfrog-cli locate --machine-id "$machine" \
  --path "$trial/machine/Projects/backend-release/src"
```

Call `locate` through MCP with `machineId` and `path`. Each client checks the owner's project list for linked folders and checkout paths that equal or contain the supplied path on that machine. Leave out `machineId` to look on every machine. Use an absolute path with the same capitalisation and spaces. Leave out trailing slashes and `.` or `..` segments. The client keeps the query path out of hub requests. It doesn't inspect the filesystem, resolve aliases or confirm where an agent ran a command.

Check a copy's observation time and archive status before using it. A stored folder can still match after the machine is removed. The dashboard marks it Unavailable, and its `machineId` is missing from `list`.

If another project links the backend, both projects appear in `matches`, each with its own ID and purpose. To try this before importing history, remove the extra link afterwards. Use `unlink` with the second project's ID and the link's ID and revision from `read`. History approval requires a checkout linked to only one project.

### Find a project by remote or Jira issue

`locate` also takes a Git remote URL or a Jira key instead of a path. Give it one of the three.

```sh
fleetfrog-cli locate --remote "$(git config --get remote.origin.url)"
fleetfrog-cli locate --jira SHOP-123
```

A remote matches every project that links its repository, whichever form the URL takes. Use the address as Git stores it, because `git remote get-url` applies any `insteadOf` rule and the agent does not. The client compares it on your computer and leaves it out of hub requests and results. A Jira issue matches projects with a reference to its Jira project, not ones that only reference a board. Two Jira sites can use the same key, so check the `site` of each reference returned.

### Check the project references

In Projects, add a reference to a working folder on the test machine. Use the label Design notes, an absolute path such as `$trial/machine/Projects/notes` with the value of `trial` filled in, and a purpose such as Read the decision log. This records the path even if the folder doesn't exist. It leaves the files alone. Only a repository copy can be approved for history. If you link a folder inside an approved copy, the importer holds sessions that use it, even within the same project. After removing the folder reference, stop and approve the source again to clear any exclusion saved at approval.

Use the editor grant to record a Jira board. Supply just the lowercase hostname for the site. Use strings for IDs to preserve long project IDs and AWS account numbers that start with zero.

```sh
fleetfrog-cli add-reference --project-id "$project" \
  --target '{"_tag":"JiraBoard","site":"orchard.example.test","boardId":"70242"}' \
  --label 'Release board' --resource Backend --environment staging \
  --purpose 'Triage deployment notes'
fleetfrog-cli read --project-id "$project" | jq '.references'
```

Repeat `add-reference` for Sentry and AWS. Change the target, label and purpose each time. The CLI accepts a JSON string for `--target`. Pass the object itself as `target` to MCP.

| Kind           | Example target                                                                      |
| -------------- | ----------------------------------------------------------------------------------- |
| Working folder | `{"_tag":"Folder","machineId":"<machine ID>","path":"/home/demo/Projects/notes"}`   |
| Sentry project | `{"_tag":"SentryProject","organization":"orchard","projectId":"90123456789012345"}` |
| AWS account    | `{"_tag":"AwsAccount","accountId":"012345678901","region":"ap-southeast-2"}`        |

Read Orchard again in the original MCP client. Check the label, resource, environment and purpose before choosing a destination. If two references fit, ask the owner which one to use. FleetFrog stores the references without contacting those providers. Keep service credentials out of all fields.

To change or remove a reference, use `edit-reference` or `remove-reference` with `--project-id`, `--link-id` and `--revision`. Use the reference's `revision` from `read`, which can differ from the project revision. Editing replaces the reference. Include any optional fields you want to keep. If another client has edited the reference, read it again and compare the changes before retrying.

### Revoke access

To [try the history dashboard](codex-history.md), keep the reader grant and both linked copies until the end of that walkthrough. When you finish, in the shell that owns the grant function, revoke both grants and call `read` again in the same MCP process. Expect `Denied`.

```sh
for file in "$trial/reader" "$trial/editor"; do
  echo '{"_tag":"ListGrants"}' | grant |
    jq -c --arg id "$(jq -er .id "$file")" '.[] | select(.id == $id) | {_tag:"Revoke",id,revision}' |
    grant
done
```

Stop the agent. Offline copies should keep their timestamps. Change the synthetic backend's origin with `git -C "$trial/machine/Projects/backend" remote set-url origin https://example.test/moved/backend.git` and restart the agent. The old key now has no matches. Use Edit link to select the new key. The link ID and purpose should survive. Stop the processes and discard the disposable environment and its database when finished.

## Check failures and traces

With Docker running, run `pnpm --filter @fleetfrog/hub test:unit src/projects src/client src/hubTracing.test.ts` and `pnpm test:unit --filter @fleetfrog/client-tests`. The tests cover the Domain story, concurrent links, recovery after a lost reply, command replay, revocation during live reads, owner isolation, malformed requests, offline and changed copies, and the CLI and MCP transports.

Every MCP write needs a fresh lowercase UUID for `commandId`. Creating a project also needs one for `projectId`, and linking a repository or adding a reference needs one for `linkId`. Keep them before sending the request. The CLI generates missing IDs and writes them to standard error before creating a project or adding a reference. For an operation that must survive a stopped process, supply the IDs yourself and record them privately. Never reuse a command ID with different input.

A Saved receipt means the hub recorded the result. Unchanged means the operation left existing data alone. Only Delete can return CatchingUp. The project has left the list, but the runner has yet to confirm erasure. Retry the same request to check for Saved. An interrupted reply leaves the outcome unknown. Retry in the same mounted route, or repeat the CLI command with its original input and IDs, including `--command-id`, `--project-id` and, for a repository link or reference, `--link-id`. Reloading the page drops a pending retry. If the owner revoked access before the automatic retry, the client reports Denied and an unknown outcome. Check the original project ID from the signed-in dashboard before repeating the work.

The trace test captures actual OTLP JSON on loopback and checks for private input on both accepted and failed requests. If you enabled the [local viewer](references.md#start-the-local-trace-viewer) before creating Orchard, search under `fleetfrog-hub` for `Projects.view`. This excludes dashboard refreshes. Open a result and look for `Projects.operation`, `Projects.authorize`, `Projects.commit`, `Domain.send Project.CreateProject` and `Projects.view` in one trace. The last two spans measure the call to the runner and the hub's Postgres transaction. They do not measure database work inside the runner. Export is off by default.
