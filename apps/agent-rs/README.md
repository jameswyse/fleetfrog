# FleetFrog agent

The agent runs on Linux and macOS as a single native binary. It needs Git but runs without Node.js.

An agent run with `FLEETFROG_INSTANCE` set, such as `dev`, is a separate instance. It keeps its pairing and policy in `~/.config/fleetfrog-dev`, writes its own action log and installs its own service, so it runs beside the default agent. It still shares the machine's checkouts, archive records and trash. The [main README](../../README.md#develop) explains how to set one up.

## Build and install

For a released hub, follow the [installation instructions](../../README.md#add-a-machine). For a source build, use the same revision as the hub.

Building needs a Rust toolchain (`rustup` installs one) as well as pnpm. pnpm resolves and vendors the crates, so run `pnpm install` before building:

```sh
pnpm install
pnpm --filter @fleetfrog/agent-rs build
```

Run the agent as the account that owns the checkouts. Keep the same `FLEETFROG_INSTANCE` setting for every command. For a new machine, [pair the agent](../../docs/hosting.md#pair-a-machine) using `apps/agent-rs/dist/fleetfrog` in place of `fleetfrog`. Check the pairing and start the service.

```sh
apps/agent-rs/dist/fleetfrog status
apps/agent-rs/dist/fleetfrog service install
```

Source builds can't update themselves. To update a running service, pull the new version, repeat the build steps and run `apps/agent-rs/dist/fleetfrog service install` again to restart it.

## Develop

Add a crate with `pnpm add crate:<name>` in this folder. pnpm writes `Cargo.toml` and `Cargo.lock`, applies the workspace's minimum release age, and links the crates from its store into `.pnpm/`, which `.cargo/config.toml` points Cargo at.

Run `pnpm test:unit` in this folder to test the agent. The tests create temporary Git repositories and T3 Code databases and use sample GitHub responses. They need no GitHub login or local T3 Code installation. Run `pnpm verify` at the repository root to check the whole workspace.

## Runtime behaviour

- Release builds can update to the hub's version with `fleetfrog update` or when the hub requests it.
- Git remotes with non-ASCII host names are not recognised, because the URL parser is built without Unicode host support to keep the binary small. Such a checkout falls back to its root commit for its identity and has no clone URL.
- T3 Code's default monogram colour skips Unicode NFKC normalisation of the project title, which only changes the colour for titles with compatibility characters such as full-width letters.
- The icons in a `ProjectIcons` report are in project order rather than the order their files were read.
