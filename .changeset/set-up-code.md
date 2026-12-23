---
"@fleetfrog/hub": minor
"@fleetfrog/web": minor
---

Create the first account with a one-time code, so nobody else on the network can claim a new hub. `docker compose exec hub fleetfrog-hub set-up-code` prints one, and the set-up page shows that command. If nobody can sign in later, enter a code at `/set-up` to set a new password. Sign-in can't be turned off in Settings any more. Set `FLEETFROG_AUTH_MODE=none` to run a hub without it, and then nobody can change accounts or sign-in from the dashboard.
