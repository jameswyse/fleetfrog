# FleetFrog agent

The agent runs on Linux and macOS as a single native binary. It needs Git but runs without Node.js.

An agent run with `FLEETFROG_INSTANCE` set, such as `dev`, is a separate instance. It keeps its pairing and policy in `~/.config/fleetfrog-dev`, writes its own action log and installs its own service, so it runs beside the default agent. It still shares the machine's checkouts, archive records and trash. The [main README](../../README.md#develop) explains how to set one up.

## Build and install

For a new machine, follow the [release installation instructions](../../README.md#add-a-machine). If you are replacing the TypeScript agent, build from source as shown below so you can check the pairing first. The release installer can restart an existing service as soon as it installs the binary.

Building needs a Rust toolchain (`rustup` installs one) as well as pnpm. pnpm resolves and vendors the crates, so run `pnpm install` before building:

```sh
pnpm install
pnpm --filter @fleetfrog/agent-rs build
```

Run the following commands as the account that will run the service. If you are replacing the TypeScript agent, keep the same account and `FLEETFROG_INSTANCE` setting for every command. For example, run `export FLEETFROG_INSTANCE=dev` for an instance named `dev`. Leave the variable unset for the default instance.

```sh
apps/agent-rs/dist/fleetfrog status
```

If the machine was already paired, check that the hub, machine ID and allowed actions match before continuing. If the pairing is missing, check the account and instance name first. Only a new machine needs `apps/agent-rs/dist/fleetfrog pair ffp1_…`.

Run `apps/agent-rs/dist/fleetfrog service install` to install or replace the service. The Rust agent reuses the existing pairing, policy, audit log, archive records and trash.

Source builds can't update themselves. To update a running service, pull the new version, repeat the build steps and run `apps/agent-rs/dist/fleetfrog service install` again to restart it.

## Develop

Add a crate with `pnpm add crate:<name>` in this folder. pnpm writes `Cargo.toml` and `Cargo.lock`, applies the workspace's minimum release age, and links the crates from its store into `.pnpm/`, which `.cargo/config.toml` points Cargo at.

Run `pnpm test:unit` in this folder to test the agent. The tests create temporary Git repositories and T3 Code databases and use sample GitHub responses. They need no GitHub login or local T3 Code installation. Run `pnpm verify` at the repository root to check the whole workspace.

## Runtime behaviour

- Release builds can update to the hub's version with `fleetfrog update` or when the hub requests it.
- Git remotes with non-ASCII host names are not recognised, because the URL parser is built without Unicode host support to keep the binary small. Such a checkout falls back to its root commit for its identity and has no clone URL.
- T3 Code's default monogram colour skips Unicode NFKC normalisation of the project title, which only changes the colour for titles with compatibility characters such as full-width letters.
- The icons in a `ProjectIcons` report are in project order rather than the order their files were read.
