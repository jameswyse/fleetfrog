# @fleetfrog/client-tools

## 1.4.0

### Patch Changes

- Fast-forward parked branches from Repos, the CLI, or MCP. ([#627](https://github.com/jameswyse/fleetfrog/pull/627))
- Tell agents whether scripts are on and what works in a saved web page. ([#673](https://github.com/jameswyse/fleetfrog/pull/673))
- Remember a saved web page's ticks and other localStorage values across versions and devices. ([#674](https://github.com/jameswyse/fleetfrog/pull/674))
- Updated dependencies [[`e7b0e67`](https://github.com/jameswyse/fleetfrog/commit/e7b0e67b2f871ac766264ff4d6c8394b43945993), [`ee368d1`](https://github.com/jameswyse/fleetfrog/commit/ee368d17d4fcfa6a0f68ec664542fd83f3f6ee63), [`491a67d`](https://github.com/jameswyse/fleetfrog/commit/491a67d4182f08ac4ac3453d23bc02f8e600de85), [`366b9fe`](https://github.com/jameswyse/fleetfrog/commit/366b9feae1363913190df36bebbc15c84d281f54)]:
  - @fleetfrog/protocol@1.4.0

## 1.3.0

### Minor Changes

- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Group MCP tools by task. Refresh your client's tools and update saved instructions to use names such as `projects-find`, `sessions-list` and `library-show`. Use `library-display` to show an item in chat and `repos-list` to include clean working copies. ([#562](https://github.com/jameswyse/fleetfrog/pull/562))
- Rename a Library folder without breaking links or pins from the dashboard, CLI or MCP. You need edit access to every item. Only the owner can rename a folder that includes items in the trash. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Let clients fetch repos, rescan machines, check readings and activity, and cancel runs with separate permission. ([#563](https://github.com/jameswyse/fleetfrog/pull/563))
- Find open pull requests, direct review requests and local branches in Repos or with `repos-list`. In the grid, choose **View** then **Sessions** to compare the latest session on each machine. ([#559](https://github.com/jameswyse/fleetfrog/pull/559))

### Patch Changes

- The CLI and MCP name unpushed branches and point you to the machine where FleetFrog last saw unfinished work. If two machines have the same name, use the ID in the hint. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Fleet shows attached writable Mac drives and Linux LVM thin pools the agent can read. It counts shared space once and warns if the filesystem containing your home folder is nearly full, even when the pool has space. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Run `fleetfrog ssh <machine>` to connect using your OpenSSH settings. FleetFrog uses the machine's configured SSH name or falls back to its hostname. See both with `fleetfrog machines show <name>`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- The CLI shows how much of each machine's disk and memory is in use as a percentage. When you search the Library by checksum, the suggested command opens the matching file at the version you found. ([#593](https://github.com/jameswyse/fleetfrog/pull/593))
- Show a T3 Code thread that changed provider as one row in Sessions, and place more of the sessions that Codex starts beneath the one that started them. ([#518](https://github.com/jameswyse/fleetfrog/pull/518))
- See which open problems people and agents report most often across the projects you can read. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- See how many coding agent processes are running under the same user account as FleetFrog on each machine, including Grok Build on Linux. The count includes idle processes and doesn't trigger alerts. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Keep uncommitted and unpushed work visible with its last reading when a checkout becomes unavailable. Reconnect the drive or check the folder permissions to refresh it. You can also forget the checkout without touching its files. ([#560](https://github.com/jameswyse/fleetfrog/pull/560))
- Updated dependencies [[`a630302`](https://github.com/jameswyse/fleetfrog/commit/a6303025a9bf902aadd2ed14ee90a1c26fa89a18), [`f0e7be2`](https://github.com/jameswyse/fleetfrog/commit/f0e7be231101c02e747d5a47e8529c705076dacf), [`14c809a`](https://github.com/jameswyse/fleetfrog/commit/14c809ad58acfd2645653df8363dafaedb453aa8), [`68551ec`](https://github.com/jameswyse/fleetfrog/commit/68551ecaf5a42c27d63040a95298f7d1b53f0f82), [`58552a6`](https://github.com/jameswyse/fleetfrog/commit/58552a632d859a5b68ac104220339c4785c09fa8), [`cbb2822`](https://github.com/jameswyse/fleetfrog/commit/cbb2822a18aff9823bf86f9b3bd294562ef0f231), [`250bcd2`](https://github.com/jameswyse/fleetfrog/commit/250bcd22a37857ada8d405f1a40eb83eb7174e29), [`988018e`](https://github.com/jameswyse/fleetfrog/commit/988018ec843397e40431e777d555ab9845d4d304), [`e12c101`](https://github.com/jameswyse/fleetfrog/commit/e12c10112c108b3b8dd88f59c17f339fe80f4f52), [`2972559`](https://github.com/jameswyse/fleetfrog/commit/29725597ce47225b5956561a79949a39849c1620), [`c3e3f64`](https://github.com/jameswyse/fleetfrog/commit/c3e3f64756366d51cd238b5758e0ae9cb2706e5a), [`a630302`](https://github.com/jameswyse/fleetfrog/commit/a6303025a9bf902aadd2ed14ee90a1c26fa89a18), [`e7ed48a`](https://github.com/jameswyse/fleetfrog/commit/e7ed48a0041b0e09001094808c6bea35447a3f48), [`4213068`](https://github.com/jameswyse/fleetfrog/commit/42130682518bf1942b0c83b478fe265bec254c66), [`4ba9235`](https://github.com/jameswyse/fleetfrog/commit/4ba923595167f5a2c64a7747a230f5a232302f54), [`63473ac`](https://github.com/jameswyse/fleetfrog/commit/63473ac3320806707b6dac0a5eb0f0bc3d57c945), [`19daa07`](https://github.com/jameswyse/fleetfrog/commit/19daa0720ef564fa3c2b74ecfd0c37726a82d470), [`4809f37`](https://github.com/jameswyse/fleetfrog/commit/4809f3710b2eb80dc172a126054173f4a30e83bc), [`8dbc22e`](https://github.com/jameswyse/fleetfrog/commit/8dbc22e796af8c37e7eadea6fd6bce1f114bdbc5), [`e4aec68`](https://github.com/jameswyse/fleetfrog/commit/e4aec68cdfdcf2b07d34ff7acf0b9aa28182f60b), [`340193b`](https://github.com/jameswyse/fleetfrog/commit/340193bdc15aeaa486c94867c5f4f7a4d753d304)]:
  - @fleetfrog/protocol@1.3.0

## 1.2.0

### Patch Changes

- Updated dependencies []:
  - @fleetfrog/protocol@1.2.0

## 1.1.0

### Patch Changes

- Updated dependencies []:
  - @fleetfrog/protocol@1.1.0

## 1.0.0

### Patch Changes

- Updated dependencies [[`859cfa8`](https://github.com/jameswyse/fleetfrog/commit/859cfa8044efbb20e5e9f2f7410d39b1d691f340)]:
  - @fleetfrog/protocol@1.0.0
