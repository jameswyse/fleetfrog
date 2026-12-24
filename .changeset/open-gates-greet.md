---
"@fleetfrog/hub": minor
---

Opening the dashboard, or coming back to its tab, now reads pull requests from GitHub again when the last reading is more than a minute old, instead of waiting for the interval in Settings › Scanning. This covers the pull requests that the hub reads with a token from Settings › GitHub. When little of GitHub's hourly limit is left, the hub waits for the interval as before.
