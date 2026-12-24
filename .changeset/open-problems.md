---
"@fleetfrog/web": minor
"@fleetfrog/hub": minor
"@fleetfrog/cli": patch
---

You can add a problem without a workaround, and agents can report one before they've found a way past it. In Projects, **Filter** now finds projects with open problems. The filter that was called **Problems** is now **Repo problems**, because it finds repositories that need attention. Update `fleetfrog-cli` along with the hub, because the earlier version can't read a project that has a problem without a workaround.
