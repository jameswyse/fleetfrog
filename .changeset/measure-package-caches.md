---
"@fleetfrog/agent": minor
"@fleetfrog/hub": patch
"@fleetfrog/web": patch
---

Rename the existing cleanup permission to Clean up repos and package caches. With Show repos and cleanup both on, a compatible hub can ask the agent to prune the pnpm store or clear the Go build cache.
