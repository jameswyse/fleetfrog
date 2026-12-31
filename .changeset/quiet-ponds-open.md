---
"@fleetfrog/agent": minor
"@fleetfrog/hub": minor
"@fleetfrog/web": minor
---

Add a computer to Fleet with the hub's address instead of a pairing code. Run `fleetfrog agent pair https://hub.example.com` on it, then approve it in the browser that opens. Update the hub before the agent. If a proxy with its own sign-in protects your hub, let `/pair/browser` through it.
