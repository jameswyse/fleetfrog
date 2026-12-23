---
"@fleetfrog/hub": minor
"@fleetfrog/web": minor
---

Create the first account with a one-time code from the hub's log, so nobody else on the network can claim a new hub. If nobody can sign in later, run `fleetfrog-hub set-up-code` in the hub's container and enter the code at `/set-up` to set a new password. Sign-in can't be turned off in Settings any more. Set `FLEETFROG_AUTH_MODE=none` to run a hub without it, and then nobody can change accounts or sign-in from the dashboard.
