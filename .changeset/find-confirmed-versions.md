---
"@fleetfrog/cli": minor
"@fleetfrog/hub": minor
---

`library-search` can find the version you confirmed instead of the newest one. Set `confirmed`, or `--confirmed` on the command line, to search only items with a confirmed result. Each item's `result` field is now `results`: the newest result and every confirmed one, each with a link to its exact version and whether any of that version's files are missing.
