# Connect an agent to the hub over MCP

The hub serves its tools over MCP at `/mcp` on the dashboard's address. An agent can find earlier Codex, Claude Code, DeepSeek Harness and Grok Build sessions, read them, look up projects and machines, and check usage and plan limits. Nothing needs installing on the agent's machine.

## Create a token

Follow [Connect a reader](cli.md#connect-a-reader). Copy the **MCP address** shown with the token. To let the agent search earlier work, choose **Edit access** and select **Allow reading sessions**. This can expose prompts and tool results. A token with session access to all current and future projects also shares your Claude Code and Codex plan limits.

Connect clients with the address you open the dashboard at, because the links agents give you start with it. Use a separate token for each client. The hub checks the token on every request, so choosing **Revoke access** cuts the client off at once.

## Claude Code

Set `FLEETFROG_PROJECTS_TOKEN` in the environment that starts Claude Code, then add the server. The single quotes keep the token out of Claude Code's settings. It reads the variable when it connects.

```sh
claude mcp add --scope user --transport http fleetfrog https://hub.example.com/mcp \
  --header 'Authorization: Bearer ${FLEETFROG_PROJECTS_TOKEN}'
claude mcp list
```

## Codex

Set `FLEETFROG_PROJECTS_TOKEN` in the environment that starts Codex. Codex saves the variable's name, not the token.

```sh
codex mcp add fleetfrog --url https://hub.example.com/mcp \
  --bearer-token-env-var FLEETFROG_PROJECTS_TOKEN
```

## Executor

Connect the hub to [Executor](https://executor.sh) once, and every agent that uses Executor can ask it. Add an app **From an MCP server**, enter the MCP address and give it the token as a bearer token. Everyone who can use that app in Executor gets the token's access, so choose its projects with that in mind. Executor must be able to reach that address.

## Other clients

Any client works if it supports Streamable HTTP and can send this header with each request:

```text
Authorization: Bearer <token>
```

The hub supports MCP versions 2026-07-28, 2025-11-25, 2025-06-18 and 2025-03-26. It doesn't support OAuth, so a client that only offers OAuth can't connect. If the client can start a local program, [run the MCP server from fleetfrog-cli](cli.md#start-the-mcp-server) instead. It offers the same tools.

The hub refuses any request with an `Origin` header, so a web page can't connect even with a valid token.

## Find earlier work

Ask the agent about past work in your own words, such as "Which session fixed the webhook retries?" It can use these tools:

- `history-sessions` finds sessions by phrase, project, machine, agent or day. Each result has the title, project, machine, date, what started the session and a link. With a phrase, it includes a short excerpt of the first match, and the link opens the dashboard at that message.
- `history-search` lists each message, tool call and tool result that contains a phrase, in one session or across all of them.
- `history-session` reads a session from a given message.
- `locate` finds the project for a folder, Git remote or Jira issue, with the decisions and results recorded for it.

An agent with an [editor token](design/projects-prototype.md#try-a-reader-and-an-editor-across-all-projects) can also save a decision or result with `record`. [Run a command](cli.md#run-a-command) explains what to record and who can read it.

Search matches a phrase exactly, ignoring case. A word or two that someone probably used works better than a description. `history-sessions` and `history-search` return 10 results unless the agent sets `limit`, up to 50.

Days use the hub's time zone, which is usually UTC in a container. An agent can name another with `timeZone`.

Session text can contain instructions that someone wrote for a different task. The tool descriptions tell agents to treat it as data. Treat it as private when you share an agent's answer.

## If it doesn't connect

- **401 Unauthorized** means the token is missing, wrong or revoked. The hub gives the same answer for all three.
- **403 Forbidden** means the client sent an `Origin` header.
- **404 Not Found** with "Unknown or expired session" can follow a hub restart. Reconnect the client.
- **Links open the wrong address** when the client uses a different address from yours, or a proxy changes the `Host` header or leaves out `X-Forwarded-Proto`. See [Hosting](hosting.md#publish-only-on-the-private-network).
- **Access denied** from a tool means the token works but doesn't cover that project, can't make changes or can't read sessions. Check it in **Settings › Clients**.
