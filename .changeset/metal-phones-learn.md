---
"@fleetfrog/agent": patch
"@fleetfrog/hub": patch
"@fleetfrog/client-tools": patch
"@fleetfrog/protocol": patch
---

Folders already allowed for sending now include hidden files, `.env`, key files and files Git ignores. FleetFrog skips Git metadata, recognised build folders and links. Coding agents can see each machine's ID and allowed folders.
