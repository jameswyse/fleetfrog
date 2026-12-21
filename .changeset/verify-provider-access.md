---
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Require another way to sign in before changing an active OpenID Connect provider's issuer, client ID, client secret, redirect URI or groups. Saving these changes turns off OpenID Connect and ends all other sessions. Sign in through the provider to turn it back on.
