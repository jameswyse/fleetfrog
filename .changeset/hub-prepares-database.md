---
"@fleetfrog/hub": patch
---

Give the hub an empty PostgreSQL database and it creates its own tables. It refuses a database that a newer version has used, and says what to change when it can't connect, or when its password or permissions are wrong. `GET /health` answers 200 once the hub can use its database and projects. Release images also carry the major version as a tag, such as `1`.
