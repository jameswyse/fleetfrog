---
"@fleetfrog/hub": patch
"@fleetfrog/protocol": patch
"@fleetfrog/web": patch
---

Signing in through an OpenID Connect provider returns to the address you opened, so the provider's settings no longer have a dashboard URL and keep working when the dashboard moves. Register `/auth/oidc/callback` at each address you use. An HTTPS proxy must send `X-Forwarded-Proto: https` and pass on the `Host` header. If your provider gives people a different ID at each address, called a pairwise subject identifier, make it keep the same IDs before you move the dashboard. FleetFrog recognises people by that ID.

An admin can turn on a provider that doesn't mark email addresses as verified, such as Authentik with its default settings.
