---
"@fleetfrog/agent": minor
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
---

Rename the existing cleanup permission to Clean up repos and package caches. It stays on by default. Machines that already allow cleanup now let a compatible hub ask the agent to prune a pnpm store or clear the Go build cache.
