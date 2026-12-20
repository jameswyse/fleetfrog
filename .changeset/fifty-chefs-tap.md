---
"@fleetfrog/agent-rs": minor
---

Retire the TypeScript agent. To switch, [build the Rust agent from source](https://github.com/jameswyse/fleetfrog/blob/main/apps/agent-rs/README.md#build-and-install). Keep the same account and `FLEETFROG_INSTANCE` setting. Run `apps/agent-rs/dist/fleetfrog status` to verify the pairing before running `apps/agent-rs/dist/fleetfrog service install`. Your policy, archives and trash carry over. To update a source build, rebuild it and restart the service.
