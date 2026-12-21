---
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Require another way to sign in before changing an active OpenID Connect provider's issuer, client ID, client secret, redirect URI or groups. Saving these changes turns off OpenID Connect and ends all other sessions. Sign in through the provider to turn it back on.

Before moving the dashboard to a new hostname, register the new redirect URI. If your provider uses [pairwise subject identifiers](https://openid.net/specs/openid-connect-core-1_0.html#PairwiseAlg), keep the same sector identifier. If the provider supports `sector_identifier_uri`, use an HTTPS URL on the original sector host that serves a JSON array of all registered redirect URIs. A changed subject breaks the existing account link even if the email address stays the same.

At the new dashboard URL, sign in another way and turn on OpenID Connect under Authentication. Start and finish activation on that hostname.
