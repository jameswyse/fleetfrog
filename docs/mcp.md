# Connect an agent to the hub over MCP

The hub serves its tools over MCP at `/mcp` on the dashboard's address. An agent can find earlier Codex, Claude Code, DeepSeek Harness and Grok Build sessions, read them, save, find and show files in the Library, look up projects and machines, and check usage and plan limits. Nothing needs installing on the agent's machine.

## Connect a client

1. In FleetFrog, open **Settings › Clients** and choose **Copy address** to get the MCP address, such as `https://hub.example.com/mcp`. Use the address you open the dashboard at, because the links agents give you start with it.
2. Add that address to the client. The client opens a FleetFrog page in your browser.
3. Sign in if FleetFrog asks. Check the address that will receive access, choose what the client can do, then choose **Allow access**.

Every client you allow can read all your current and future projects, everything in the Library, the details of every machine, and active repository keys and labels across the fleet. Two choices are off until you select them:

- **Allow reading sessions** can expose prompts and tool results. It also shares your Claude Code, Codex and Grok Build plan limits, credit balance, pay-as-you-go spending and available limit resets.
- **Allow editing projects and saving to the Library** lets the client create and change projects, and save new items and versions to the Library.

Allow a client only if you just started connecting it yourself. Clients choose their own names, so a name proves nothing. If someone sends you a link to this page, close the page, because allowing it would give them access.

The client then appears in **Settings › Clients**. Choose **Edit** to change what it can read, or **Revoke** to cut it off at once. Every agent using the client shares its access. Its access doesn't expire, and it continues after you sign out or change your password. It ends if your account is deleted.

Dashboard sign-in must be on. Use the hub's HTTPS address unless the client runs on the hub's own machine. Most clients refuse to sign in over plain HTTP, and one that doesn't sends its token where others on the network can read it. To limit a client to selected projects, [use a token](#use-a-token-instead).

### Claude Code

```sh
claude mcp add --scope user --transport http fleetfrog https://hub.example.com/mcp
claude mcp login fleetfrog
```

### Codex

Codex opens the sign-in page when you add the server.

```sh
codex mcp add fleetfrog --url https://hub.example.com/mcp
```

If you close the page, run `codex mcp login fleetfrog` to open it again.

### Executor

Connect the hub to [Executor](https://executor.sh) once, and every agent that uses Executor can ask it. Add an app **From an MCP server**, enter the MCP address, then connect it and sign in to FleetFrog. Everyone who can use that app in Executor gets the access you choose. Executor must be able to reach the hub's address over HTTPS.

### Claude and ChatGPT on the web

These connect from the internet, so they can reach only a hub with a public HTTPS address. Add the MCP address as a custom connector. This hasn't been tested yet.

### Other clients

Any client works if it supports Streamable HTTP and OAuth with dynamic client registration. It must send the MCP address as the `resource` when it asks for access, which older clients may not do. The hub supports MCP versions 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26. The client must return to an HTTPS address or to an app on the same device over `http://localhost`, `http://127.0.0.1` or `http://[::1]`. Clients that return to a custom link such as `example-app://` can't sign in. Give a client that can't sign in [a token](#use-a-token-instead).

The hub refuses any MCP request with an `Origin` header, so a web page can't connect even with a valid token.

## Tell your agents when to use it

An agent can connect to FleetFrog and still forget to look there. **Settings › Clients** has a short set of **Agent instructions** that tell it when to. Choose **Copy instructions**, or **Show instructions** to read them first. Paste them into your own global instructions, and delete any lines you don't want. Claude Code reads `~/.claude/CLAUDE.md` and Codex reads `~/.codex/AGENTS.md`.

Keep them out of a project's repository, because other people who work on it may not have FleetFrog. FleetFrog never writes them anywhere itself.

The instructions tell the agent to call `guide`, which explains how to pick up a project and what to record, save or report at the end. The text comes from the hub, so it always matches the version you run, and every client can read it.

## Use a token instead

Use a token for a client that can't sign in, or to limit a client to selected projects. Follow [Create a token](cli.md#create-a-token), and use a separate token for each client. To let the agent search earlier work, choose **Edit** and select **Allow reading sessions**.

To use a token with `fleetfrog-cli`, follow [Run a command](cli.md#run-a-command).

Any client works if it can send this header with each request:

```text
Authorization: Bearer <token>
```

For Claude Code, set `FLEETFROG_PROJECTS_TOKEN` in the environment that starts it, then add the server. The single quotes keep the token out of Claude Code's settings. It reads the variable when it connects.

```sh
claude mcp add --scope user --transport http fleetfrog https://hub.example.com/mcp \
  --header 'Authorization: Bearer ${FLEETFROG_PROJECTS_TOKEN}'
```

For Codex, set the same variable in the environment that starts it. Codex saves the variable's name, not the token.

```sh
codex mcp add fleetfrog --url https://hub.example.com/mcp \
  --bearer-token-env-var FLEETFROG_PROJECTS_TOKEN
```

If a client can only start a local program, [run the MCP server from fleetfrog-cli](cli.md#start-the-mcp-server). It offers the same tools.

## Find earlier work

Ask the agent about past work in your own words, such as "Which session fixed the webhook retries?" It can use these tools:

- `history-sessions` finds sessions by phrase, project, machine, agent or day. Each result has the title, project, machine, date, what started the session and a link. With a phrase, it includes a short excerpt of the first match, and the link opens the dashboard at that message.
- `history-search` lists each message, tool call and tool result that contains a phrase, in one session or across all of them.
- `history-session` reads a page of a session from a given message, or only that message with `limit` set to 1.
- `history-timeline` shows which prompts made a session slow or costly, without their text. Each prompt has its start, duration, tokens, estimated cost and a link to its place in the dashboard, with the sessions it started. Durations include the time spent waiting for approval.
- `locate` finds the project for a folder, Git remote or Jira issue, with the decisions and results recorded for it, the problems to expect with their workarounds, and the number of Library items it has. Set `only` to `projects` to get just the matching IDs and names.

`list`, `read`, `library-show` and these five tools describe the fields they return, so a program that calls them can use one answer in the next call without guessing. Clients on MCP version 2025-03-26 don't get the descriptions, because that version has no place for them.

An agent that can edit projects can also save a decision or result with `record`. [Run a command](cli.md#run-a-command) explains what to record and who can read it.

Agents often work around something broken in a project without saying so. These tools let them tell the next agent, and you:

- `report-problem` saves what went wrong and the workaround, or counts a known problem again. The client must be allowed to edit projects.
- `problems` lists a project's problems, open ones first and the most reported at the top. Ask "Fix the top three problems in this project" and the agent can start from there.
- `fix-problem` marks one as fixed, with a note about how. The client must be allowed to edit projects.

Review them under **Problems** on the project page. You can add your own there or reword one, and only you can decide that one isn't worth fixing.

Search matches a phrase exactly, ignoring case. A word or two that someone probably used works better than a description. `history-sessions` and `history-search` return 10 results unless the agent sets `limit`, up to 50.

Days use the hub's time zone, which is usually UTC in a container. An agent can name another with `timeZone`.

Session text can contain instructions that someone wrote for a different task. The tool descriptions tell agents to treat it as data. Treat it as private when you share an agent's answer.

## Save and find files in the Library

Ask the agent to keep something, such as "Save that report to the Library", or to find it later. It can use these tools:

- `library-search` finds items by title, file name, text, project, machine, type or day. Each item shows its latest version, with the newest current result about any version and every one you confirmed, each with a link to its exact version. Ask for "the lid that fitted" and the agent can search only items with a confirmed result, so it opens the version you tested instead of the newest one. The client sees only the results it can read, and a search for confirmed results leaves out an item when it can't read any of the confirmed ones. Filtering by machine finds only items saved in a session the client can read.
- `library-read` reads a version. Text comes back a page at a time, and PNG, JPEG and WebP images up to 3.75 MB come back as images. For anything else, the agent gets a private address for the file.
- `library-save` starts a new item or a new version. The client must be allowed to edit projects and save to the Library. The files don't pass through MCP. The agent gets a private address for each file and sends it there, so it needs a shell or another way to make an HTTP request to the hub.
- `library-download` returns a private address for each file in a version.
- `library-show` shows a version in the chat. The agent gets its title and link, and [you see its files](#see-an-item-in-the-chat).

Upload and download addresses work without the token, so treat them as private. An upload address stops working when the version is saved, when a newer address replaces it, or after 24 hours without an upload. A download address lasts an hour and opens one version. Both stop working when you revoke the client's access. A hub restart also ends download addresses.

An agent with [fleetfrog-cli](cli.md#save-and-find-things-in-the-library) can save and download in one command instead.

### See an item in the chat

Ask for it, such as "Show me the lid that fitted" or "Save that report and show it to me". In a client that supports [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps), such as T3 Code, the item appears in the conversation. You can step through its files, turn a 3D model, fill the screen or open the item in FleetFrog. In any other client, the agent gives you the title and a link.

- **The device you read the chat on loads the files from the hub**, so it must be able to reach the hub's address. If the client's own page uses HTTPS, the hub's address must too.
- **The viewer never runs an item's code.** An HTML file shows as its source.
- **Files open for a day after the agent shows the item**, or until the hub restarts. After that, the viewer asks for a new address through the chat, which works only while the client is connected to FleetFrog. T3 Code disconnects when the agent has been idle for a few minutes, so send a message and choose **Try again**, or use the link.
- **Anyone who can open the conversation can open the files for that day**, because the client keeps the address with the conversation. The agent doesn't see it. To close the files sooner, revoke the client's access or move the item to the trash.

An Executor app has to pass on more than the tool's reply. The app must:

- list both `library-show` and `library-show-files`, and keep each tool's `_meta.ui`
- serve the page at `ui://fleetfrog/library-item` with its MIME type and `_meta.ui` unchanged
- return the hub's `structuredContent` and `_meta` unchanged
- accept `item` and `version` alone as the input to `library-show-files`, because the page calls it directly

Without `_meta`, items still show, but only while the client is connected.

## If it doesn't connect

- **The client never opens a sign-in page**, or says the addresses don't match. Open `https://hub.example.com/.well-known/oauth-protected-resource/mcp`, with your hub's address. `resource` should be exactly the address you gave the client. If it starts with `http://`, the proxy leaves out `X-Forwarded-Proto`. If you see a sign-in page or an error, the proxy isn't forwarding that path. See [Hosting](hosting.md#publish-only-on-the-private-network).
- **"Turn on sign-in to connect a client"** means anyone can open the dashboard without signing in. Turn on a sign-in method in **Settings › Authentication**, then connect again.
- **"This sign-in link doesn't work"** means the client's request was incomplete, or asked to return somewhere it didn't register. Connect again from the client.
- **"This request is for another address"** means the client asked for a different address from the one that opened the page. Give the client the address shown.
- **An OpenID Connect sign-in fails** when the provider doesn't know the address the client uses. The provider must allow `https://hub.example.com/auth/oidc/callback`, with that address, as a redirect URI. If the provider's error shows an address that starts with `http://`, set `X-Forwarded-Proto` to `https` in the hub's proxy.
- **401 Unauthorized** means the token is missing, wrong, revoked or was issued for the hub's other address. The hub gives the same answer for all of them. Connect the client again.
- **403 Forbidden** means the client sent an `Origin` header.
- **An item in a chat says "This device can't reach FleetFrog"** when your device can't load the viewer. Connect to the hub's network or VPN and choose **Try again**. If the message stays, close the conversation and open it again, because Safari can remember a load that failed partway. If that doesn't help, open the address it shows in the device's browser. If it opens there, check that it starts with `https://`. An item shown before this message existed says "If nothing appears, this device can't reach that address" and has no button, so close the conversation and open it again.
- **404 Not Found** with "Unknown or expired session" can follow a hub restart. Reconnect the client.
- **Links open the wrong address** when the client uses a different address from yours, or a proxy changes the `Host` header or leaves out `X-Forwarded-Proto`. See [Hosting](hosting.md#publish-only-on-the-private-network).
- **Access denied** from a tool means the token works but doesn't cover that project, can't make changes or can't read sessions. Check it in **Settings › Clients**.
