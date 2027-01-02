# @fleetfrog/client-tools

## 2.2.0

### Patch Changes

- Updated dependencies []:
  - @fleetfrog/protocol@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies []:
  - @fleetfrog/protocol@2.1.0

## 2.0.0

### Major Changes

- Remove decisions and results from projects. Updating the hub permanently deletes every decision and result you saved. Problems, Library items and sessions stay. To update the hub, first change its `image` in `compose.yaml` to `ghcr.io/jameswyse/fleetfrog-hub:2`. The Records tab, the buttons for recording a decision, and the ticks and decision marks in the Library are gone, along with the `projects-record` tool, `fleetfrog projects record`, `--earlier`, `--confirmed` and requests to confirm a result. ([#848](https://github.com/jameswyse/fleetfrog/pull/848))

### Minor Changes

- Delete one or more saved copies from the shared archive in Archived. CLI and MCP requests need your approval each time. Update the agent on the machine you use to delete them. ([#862](https://github.com/jameswyse/fleetfrog/pull/862))
- Hide a machine's repos from the machine itself with `fleetfrog agent deny repositories`. They leave the dashboard and come back when you allow them again. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Choose whether FleetFrog can sync projects to T3 Code on each machine. It's off until you turn it on in **Settings › Agents** or run `fleetfrog agent allow t3-projects`. ([#865](https://github.com/jameswyse/fleetfrog/pull/865))

### Patch Changes

- Remove the running process count from machine details and the `machines-list` tool. It included idle coding agents and background helpers. ([#861](https://github.com/jameswyse/fleetfrog/pull/861))
- Updated dependencies [[`83d7803`](https://github.com/jameswyse/fleetfrog/commit/83d78031259c1ae9b44ba723c6c09d2febe4dc1f), [`fd4e9df`](https://github.com/jameswyse/fleetfrog/commit/fd4e9dfe049ef1538d9a21c72a88993b83064870), [`b8d3914`](https://github.com/jameswyse/fleetfrog/commit/b8d3914690cb71f711a42e1f6d6ad0d66dc4ad39), [`8b44dd2`](https://github.com/jameswyse/fleetfrog/commit/8b44dd259d56065bfff8457f15bdaa85a7eda587), [`72450b7`](https://github.com/jameswyse/fleetfrog/commit/72450b70e3d92a566419b184f4e900adffa89b34), [`2a371d9`](https://github.com/jameswyse/fleetfrog/commit/2a371d9eb9dbfbce9d6193ae3c97bd07da38410d)]:
  - @fleetfrog/protocol@2.0.0

## 1.6.0

### Patch Changes

- Folders already allowed for sending now include hidden files, `.env`, key files and files Git ignores. FleetFrog skips Git metadata, recognised build folders and links. Coding agents can see each machine's ID and allowed folders. ([#842](https://github.com/jameswyse/fleetfrog/pull/842))
- Updated dependencies [[`d2e0c61`](https://github.com/jameswyse/fleetfrog/commit/d2e0c610443e23d2e45e71eaab57d98b8a544e75), [`f76d1c2`](https://github.com/jameswyse/fleetfrog/commit/f76d1c2c5aabd10d22f6b0dcb413be414c95cc9e), [`153991b`](https://github.com/jameswyse/fleetfrog/commit/153991b3eef0dcff6d415ee4614d35da7732cf17)]:
  - @fleetfrog/protocol@1.6.0

## 1.5.0

### Minor Changes

- Browse Docker containers by Compose project across machines, see which images, volumes and networks they use, and give a CLI or MCP client read access. Docker inventory is off by default. Run `fleetfrog agent allow containers` on each machine to turn it on. ([#751](https://github.com/jameswyse/fleetfrog/pull/751))
- Check for Docker image updates daily and on request on machines that allow container collection and control. Filter containers with updates in the dashboard, CLI and MCP. ([#804](https://github.com/jameswyse/fleetfrog/pull/804))
- Review and update a single Compose service from Containers. Keep its volumes and require approval before a client can replace or restore the service. ([#805](https://github.com/jameswyse/fleetfrog/pull/805))
- Send files and folders between machines from Fleet, the CLI or MCP. Transfers use end-to-end encryption and need permission on both machines. ([#785](https://github.com/jameswyse/fleetfrog/pull/785))

  An admin's existing clients with **All projects** and **Allow repo and machine actions** can send files between the folders you enable. Replacing files needs your approval in Fleet.

- See GitHub Actions runner minutes and costs by repo, runner and day in Usage, the CLI and MCP. Admins need GitHub billing access. If GitHub can't confirm access, opening an Actions link shows an error. ([#779](https://github.com/jameswyse/fleetfrog/pull/779))
- Alert admins about nearly full disks, offline servers, expiring keys, failed backups and integrations that stop working, even with no dashboard open. Read the alerts with `fleetfrog alerts` or the `alerts-list` tool. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Admins can set a Library storage allowance for each person in Users or approve a change requested by an agent. Check your use and allowance in Library settings. ([#723](https://github.com/jameswyse/fleetfrog/pull/723))
- Merge duplicate problems from the dashboard, CLI or MCP. Both IDs keep working, and you can separate the original reports again. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- See active and past alerts on a new Alerts page, and dismiss the ones you don't need to act on. Agents can dismiss alerts too, and `fleetfrog alerts --past` includes the ones that have ended. ([#735](https://github.com/jameswyse/fleetfrog/pull/735))
- Choose which services appear first on a project from Resources, the CLI or MCP. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Give problems a short title and an optional description. Search descriptions and add missing details when reporting a problem again. ([#763](https://github.com/jameswyse/fleetfrog/pull/763))
- Add short updates to problems in the dashboard, CLI and MCP. Writers can edit and delete their own updates. Merging problems keeps both sets of updates in order. ([#773](https://github.com/jameswyse/fleetfrog/pull/773))
- Browse, fix and merge problems across projects in Projects › Problems. Search and filter problems by status and sort them by reports or recency in the dashboard, CLI and MCP. ([#750](https://github.com/jameswyse/fleetfrog/pull/750))
- See when each plan limit reset, whether it came early and how much was left, under **Recent resets** on the Limits page. Agents get the same record from `limits-show`, and so does `fleetfrog limits show`. ([#740](https://github.com/jameswyse/fleetfrog/pull/740))
- Find sessions in the dashboard, CLI and MCP even if you remember the words in a different order. When the exact phrase finds nothing, FleetFrog looks for all the words in one entry. ([#688](https://github.com/jameswyse/fleetfrog/pull/688))
- Turn an alert off for one disk, machine or integration, or everywhere, from its menu on the Alerts page or in **Settings › Alerts**. Agents can turn alerts off and on too. ([#736](https://github.com/jameswyse/fleetfrog/pull/736))

### Patch Changes

- Chart GPU use for the last hour, day or week and include it in machine history and prompt timelines when the agent reports it. ([#759](https://github.com/jameswyse/fleetfrog/pull/759))
- Show the share of prompt tokens read from cache in Usage, CSV exports, the CLI and MCP. ([#815](https://github.com/jameswyse/fleetfrog/pull/815))
- Fleet stats now follow your search and filters. MCP and the CLI's `--json` output now include totals when you select one machine. ([#808](https://github.com/jameswyse/fleetfrog/pull/808))
- Show who last reported a problem when the linked session belongs to an earlier report. Use the current machine name in Library rows and item details after a rename. When the CLI renews access on a paired machine, fill in missing machine names on earlier saves, archives and project records from that sign-in. ([#829](https://github.com/jameswyse/fleetfrog/pull/829))
- From the CLI or MCP, measure repo copies, create a missing configured folder, stash tracked changes when switching branches and look through older alerts. ([#778](https://github.com/jameswyse/fleetfrog/pull/778))

  Clients with repo and machine access can filter Git and machine activity. An admin's clients with those permissions plus settings and session access across all projects can read the full audit log. This includes clients you've already connected.

- Explain how to update project links after a GitHub repo changes owners. ([#775](https://github.com/jameswyse/fleetfrog/pull/775))
- See which pull requests need a review or are ready to merge, compare changes and open the latest session in a checkout. Choose columns, row height and grouping by repo in Pull requests. ([#764](https://github.com/jameswyse/fleetfrog/pull/764))
- Correct the CLI help, MCP guide, tool descriptions and website instructions for Git, sessions and client permissions. ([#706](https://github.com/jameswyse/fleetfrog/pull/706))
- Show the app and machine an agent reported when FleetFrog can't link a Library save, archive, decision, result or problem to a session. The Library machine filter includes these saves. ([#824](https://github.com/jameswyse/fleetfrog/pull/824))
- When a text search finds no sessions, the CLI in a terminal and MCP suggest trying two more short phrases with different wording. If you used filters, the CLI also suggests removing them. ([#770](https://github.com/jameswyse/fleetfrog/pull/770))
- Shorten Claude Code to Claude and Grok Build to Grok. ([#741](https://github.com/jameswyse/fleetfrog/pull/741))
- Show which GitHub repos changed owners on Pull requests and how to update their remotes. ([#771](https://github.com/jameswyse/fleetfrog/pull/771))
- Updated dependencies [[`63f332d`](https://github.com/jameswyse/fleetfrog/commit/63f332d55ed65748c32f7ce06a046830815839c3), [`105cc45`](https://github.com/jameswyse/fleetfrog/commit/105cc45129ab5becb5e4927ac46e075186bb94b9), [`e79ac39`](https://github.com/jameswyse/fleetfrog/commit/e79ac393b447186c5b0f3022a7566cc6faa344a8), [`668b3d1`](https://github.com/jameswyse/fleetfrog/commit/668b3d16fdcb5d68fe7c067dec14bbf01c3d24b5), [`8d25b2e`](https://github.com/jameswyse/fleetfrog/commit/8d25b2e71ad5f1b69244cb244adafe2f2e3cefa1), [`157952b`](https://github.com/jameswyse/fleetfrog/commit/157952bb90d12735b4f1bd3e5a6e4cd5b1278b90), [`d11b629`](https://github.com/jameswyse/fleetfrog/commit/d11b629327244506df7020c8e29290124f9690c3), [`2378953`](https://github.com/jameswyse/fleetfrog/commit/2378953b2a8de19789ed93c53650285b2f9bbb5f), [`38de979`](https://github.com/jameswyse/fleetfrog/commit/38de9791ca6c121d5ce694816e5a6d0ac8ca2ae4), [`cfb1e7c`](https://github.com/jameswyse/fleetfrog/commit/cfb1e7c41b269734fa49f947f2a78a81dc2a0bc0), [`034aa4e`](https://github.com/jameswyse/fleetfrog/commit/034aa4e3292742910d913b20004cf5c260821a06), [`752b999`](https://github.com/jameswyse/fleetfrog/commit/752b999d508250fe38fe66d87e799ec90a3d52b1), [`d5f592a`](https://github.com/jameswyse/fleetfrog/commit/d5f592a82abfb7616c81d82f7c2d9ca936f681a4), [`bdea887`](https://github.com/jameswyse/fleetfrog/commit/bdea887c3cff5877d91e93290b089e4adf82e3af), [`f1bc5dd`](https://github.com/jameswyse/fleetfrog/commit/f1bc5dd5d884d28d232505d9b93fdb851cf51854), [`f3150cb`](https://github.com/jameswyse/fleetfrog/commit/f3150cbf2baa82f81472ed9742dba932c6715785), [`3edb1a2`](https://github.com/jameswyse/fleetfrog/commit/3edb1a20399d975ecc0f8fd5f404f23cd466d406), [`8b6bf0d`](https://github.com/jameswyse/fleetfrog/commit/8b6bf0d0877a093fa3249c687511fe3e62bafd16), [`4afa6d6`](https://github.com/jameswyse/fleetfrog/commit/4afa6d6edc2c7dec13c1410524c2e2bcbf1004a9), [`8527a1b`](https://github.com/jameswyse/fleetfrog/commit/8527a1b1f0f24fbedc615041572ffcf4927d9ee6), [`4d2e72c`](https://github.com/jameswyse/fleetfrog/commit/4d2e72c5a05139db68432afad54083b7665a6f70), [`4ac3086`](https://github.com/jameswyse/fleetfrog/commit/4ac3086191048f9c733f7c92c2c29f3882193396), [`ad9ee34`](https://github.com/jameswyse/fleetfrog/commit/ad9ee34c1da9acc82e0d3055968ee181cc6bfb9e), [`dc9b35e`](https://github.com/jameswyse/fleetfrog/commit/dc9b35e3dd8508fd22fff3d6ae4284104b5f6507), [`6692e2e`](https://github.com/jameswyse/fleetfrog/commit/6692e2e00b4417894104a5b7cc35f0f81cdbd66e), [`4ac3086`](https://github.com/jameswyse/fleetfrog/commit/4ac3086191048f9c733f7c92c2c29f3882193396), [`2876387`](https://github.com/jameswyse/fleetfrog/commit/28763871c458fc0ec45248599d6c1dd5ad0c5fcb), [`0001526`](https://github.com/jameswyse/fleetfrog/commit/00015264b93b58abda6826f3778ec0c0e4763943), [`b5b12d8`](https://github.com/jameswyse/fleetfrog/commit/b5b12d80d4035031f0ad1a5e707ba2d1cd12b395), [`f50cb7c`](https://github.com/jameswyse/fleetfrog/commit/f50cb7ce8297599c3cbd3d62d340a67491b47035), [`ae5a171`](https://github.com/jameswyse/fleetfrog/commit/ae5a1714b75d8abb3f98e3c328af1812ee9a005d), [`41570ce`](https://github.com/jameswyse/fleetfrog/commit/41570ce1b190c74f0120cf51539b0e992ca26c74), [`9162a89`](https://github.com/jameswyse/fleetfrog/commit/9162a89fe8daa558f57f2508f889e83e56e97d03), [`ffde202`](https://github.com/jameswyse/fleetfrog/commit/ffde202a7e64626a5a459b92a4d2619294b41d59), [`98d8068`](https://github.com/jameswyse/fleetfrog/commit/98d80682e903dff5e3b0c7b55d80cffca8802ead), [`41570ce`](https://github.com/jameswyse/fleetfrog/commit/41570ce1b190c74f0120cf51539b0e992ca26c74), [`c0dfccb`](https://github.com/jameswyse/fleetfrog/commit/c0dfccbedf15ee2c927085c94a54d083d7255068), [`c76f805`](https://github.com/jameswyse/fleetfrog/commit/c76f805601cd2bc5cf498c33b21870eb911e9c92), [`46e8346`](https://github.com/jameswyse/fleetfrog/commit/46e834659f9d32d159b9cf0bb8d23bab0fbbb884), [`ba14071`](https://github.com/jameswyse/fleetfrog/commit/ba14071191eeb223727f882e7c6c96e4404177bc), [`dadf5ae`](https://github.com/jameswyse/fleetfrog/commit/dadf5ae383153cf3fd93f2414508125e311c3725), [`611c4bd`](https://github.com/jameswyse/fleetfrog/commit/611c4bd10d30df9268a70098a13c7b78f8215cc2), [`9eac784`](https://github.com/jameswyse/fleetfrog/commit/9eac78450f6cb8d0339f7a7533bd6c284b37439c), [`565687c`](https://github.com/jameswyse/fleetfrog/commit/565687cdce3124aff1eebbb1af9369c491823cad), [`fceeab3`](https://github.com/jameswyse/fleetfrog/commit/fceeab341f2bfc487d8ad5ad238d1ac61f6798cf), [`51a5074`](https://github.com/jameswyse/fleetfrog/commit/51a507470c695204b97ab07a99645585ef916069), [`83e8b9e`](https://github.com/jameswyse/fleetfrog/commit/83e8b9e7d8992e02886b3b9483830e170ffdd6f5), [`b4484c7`](https://github.com/jameswyse/fleetfrog/commit/b4484c7c4884dda206a47abe66b40dad1ef06196), [`f877252`](https://github.com/jameswyse/fleetfrog/commit/f8772528f05c47d5ca598c55e430f675dcf1a22d), [`cd887c2`](https://github.com/jameswyse/fleetfrog/commit/cd887c22122f24ee085f5c44630350587cccebcb), [`9254ca9`](https://github.com/jameswyse/fleetfrog/commit/9254ca9f6d61a5c7b5d1f2503be1f648912e087a)]:
  - @fleetfrog/protocol@1.5.0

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
