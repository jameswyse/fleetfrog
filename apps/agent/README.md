# FleetFrog agent

The agent runs on Linux and macOS as a single native binary. It needs Git but runs without Node.js. An [experimental Windows build](#try-it-on-windows) only reports the machine's details and its CPU, memory and disk use.

An agent run with `FLEETFROG_INSTANCE` set, such as `dev`, is a separate instance. It keeps its pairing and policy in `~/.config/fleetfrog-dev`, writes its own action log and installs its own service, so it runs beside the default agent. It still shares the machine's checkouts, archive records and trash. The [development guide](../../docs/development/README.md#pair-an-agent) explains how to set one up.

## Build and install

For a released hub, follow the [installation instructions](../../docs/fleet.md#add-a-machine). For a source build, use the same revision as the hub.

Run these commands from the repository root. pnpm installs the pinned Rust toolchain and downloads the crates the agent needs.

```sh
pnpm install
pnpm build --filter=@fleetfrog/agent
```

Run the agent as the account that owns the checkouts. Keep the same `FLEETFROG_INSTANCE` setting for every command. For a new machine, [pair the agent](../../docs/fleet.md#add-a-machine) using `apps/agent/dist/fleetfrog` in place of `fleetfrog`. Check the pairing and start the service.

```sh
apps/agent/dist/fleetfrog status
apps/agent/dist/fleetfrog agent install
```

On a Mac, a source build has no menu bar or Settings window. Source builds can't update themselves. To update a running service, pull the new version, repeat the build steps and run `apps/agent/dist/fleetfrog agent install` again to restart it.

## Try it on Windows

[Add a Windows PC](../../docs/fleet.md#add-a-windows-pc) explains how to install the agent from a release. For a newer build, sign in to GitHub and open the latest successful [**Windows agent** run](https://github.com/jameswyse/fleetfrog/actions/workflows/agent-windows.yml?query=branch%3Amain+is%3Asuccess). Download `fleetfrog-windows-x64`, or `fleetfrog-windows-arm64` for an ARM PC, and unzip it. Then open PowerShell in the unzipped folder, run this with the address you open the dashboard at and approve the PC in your browser:

```powershell
.\fleetfrog.exe agent install https://hub.example.com
```

It updates itself when your hub moves to a newer release. To try a newer build before then, download it and run `.\fleetfrog.exe agent install` without an address.

To try it without installing it, open a terminal in the folder with `fleetfrog.exe` and run:

```powershell
.\fleetfrog.exe agent pair https://hub.example.com
.\fleetfrog.exe agent run
```

It runs until you press Ctrl+C or close the terminal. It keeps its settings in `%LOCALAPPDATA%\FleetFrog`, which only your account and administrators can read. To move it to the background, stop it and run `.\fleetfrog.exe agent install`.

To build it on Windows, install Rust and the Visual Studio C++ build tools. In this folder, set `AWS_LC_SYS_PREBUILT_NASM` to `1` and run `cargo build --release --locked --bin fleetfrog-tray`. Set `FLEETFROG_TRAY` to the full path of the `fleetfrog-tray.exe` it makes, then run `cargo build --release --locked --bin fleetfrog`, which puts the frog inside `fleetfrog.exe`. Without `FLEETFROG_TRAY`, `agent install` sets up the agent with no frog. The other tests in this folder need Linux or macOS, so run `cargo test --locked --bins` on Windows.

## Develop

Add a crate with `pnpm add crate:<name>` in this folder. pnpm writes `Cargo.toml` and `Cargo.lock`, applies the workspace's minimum release age, and links the crates from its store into `.pnpm/`, which `.cargo/config.toml` points Cargo at.

Run `pnpm test:unit` in this folder to test the agent. The tests create temporary Git repositories and use sample GitHub responses. They need no GitHub login. Run `pnpm test:unit --filter=@fleetfrog/client-tests` at the repository root to test the CLI and MCP against a hub.

## Runtime behaviour

- Release builds can update to the hub's version with `fleetfrog update` or when the hub requests it.
- The agent tells the hub which Tailscale device its machine is, from `tailscale status --json --peers=false`. It looks for `tailscale` on `PATH`, then in the macOS app.
- The agent collects sessions while connected, starting with the most recent. The hub chooses which tools to collect. Run `fleetfrog agent deny sessions` to stop all collection from the machine. The agent omits thinking blocks and attachments. It replaces detected credentials with `[redacted]`, including private keys, known token formats, passwords in URLs, and cookies and named values, such as `password=` or `--api-key`, that contain a letter and a digit. A password needs no digit when it's in quotes and has six characters or more, or when it's written as `PASSWORD=value` or `--password value` and has ten or more. The agent can miss a credential written another way, such as `password: orchard` without quotes, a password with a comma or `$` in it, one on the line after its name, or `pass: hunter2`.
  - For Codex and Claude Code it checks `CODEX_HOME` and `CLAUDE_CONFIG_DIR`, the default `~/.codex` and `~/.claude` folders and other folders such as `~/.codex-t3` and `~/.claude-work`.
  - For [DeepSeek Harness v4 logs](../../docs/development/session-formats.md#deepseek-harness) it checks `DSH_HOME`, `~/.dsh` and folders such as `~/.dsh-work`.
  - For [Grok Build](../../docs/development/session-formats.md#grok-build) it reads the session transcripts and selected columns of the run index under `~/.cursor/projects`, including sessions started through T3 Code. It keeps prompts, tool inputs and final answers confirmed by the index. It omits text between steps because the transcript can mix it with private reasoning. It skips the encryption key and the separate message store, and doesn't read standalone terminal sessions under `~/.grok/sessions`.
  - For [Pi](../../docs/development/session-formats.md#pi) it checks `PI_CODING_AGENT_DIR`, `~/.pi/agent` and `PI_CODING_AGENT_SESSION_DIR`.
  - For [OpenCode](../../docs/development/session-formats.md#opencode) it reads selected columns of `opencode.db` in `$XDG_DATA_HOME/opencode` and `~/.local/share/opencode`, and of the database in `OPENCODE_DB`. It opens the database read-only and never reads the sign-ins that OpenCode keeps there.
  - For [Kimi Code](../../docs/development/session-formats.md#kimi-code) it checks `KIMI_CODE_HOME` and `~/.kimi-code`. It never opens the sign-ins in the `credentials` folder there.
  - For [Antigravity](../../docs/development/session-formats.md#antigravity) it reads the logs and selected fields of the databases that the command line, the editor and T3 Code keep under `~/.gemini` and `~/.t3`. It never opens the sign-ins there or T3 Code's own database.
  - For [ZCode](../../docs/development/session-formats.md#zcode) it reads selected fields of `~/.zcode/cli/db/db.sqlite` and databases named by `ZCODE_SESSION_DB_PATH` or `ZCODE_SESSION_DB`.
- `fleetfrog agent deny sessions <folder>` [keeps a folder's sessions on the machine](../../docs/sessions.md#keep-a-folders-sessions-on-a-machine). The list is in `private-folders.json`, beside the policy, and never goes to the hub. While it can't be read, the agent sends no sessions.
  - The agent checks each session before it asks the hub about it, so the hub doesn't get even its ID or a count. It checks every folder the session recorded.
  - It leaves out a session that names no folder, such as a Grok Build transcript without an index entry, and one whose folder was a T3 Code or Codex worktree that was deleted before the agent saw it.
  - It remembers where each folder was in `session-folders.json`, beside `collected-sessions.json`. While it can't read that file, it sends no sessions. If you delete the file, it can no longer recognise a deleted worktree in any other place.
  - It sends a T3 Code thread's title only when it knows every session the hub found in the thread, and none of them is private.
- The agent remembers what it has read in `collected-sessions.json`, in `~/.local/state/fleetfrog` on Linux or `~/Library/Application Support/FleetFrog` on macOS. Deleting the file is safe. The agent reads the sessions again and sends only what the hub lacks.
- When an update changes how the agent reads or filters sessions for a tool, it rereads that tool's files for about three seconds per pass. It sends the sessions that come out differently. The hub leaves a session whose file is gone as it is. Raise the tool's version in `Checkpoint::parser_version` in `src/history/transcript.rs` with such a change.
- HTTPS remotes with non-ASCII host names are not recognised, because the URL parser is built without Unicode host support to keep the binary small. Such a checkout falls back to its root commit for its identity and has no clone URL.
