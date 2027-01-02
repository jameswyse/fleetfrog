# @fleetfrog/web

## 2.2.0

### Minor Changes

- Open Word documents (`.docx`) saved to the Library on their page, with their headings, lists, tables, links and pictures. The page layout isn't kept. ([#1026](https://github.com/jameswyse/fleetfrog/pull/1026))
- Open CSV and TSV files as a table in the Library. The headings stay in view while you scroll, and you can select one to sort by that column. A long file shows up to 500 rows at a time, and a button switches to the file’s text. ([#1007](https://github.com/jameswyse/fleetfrog/pull/1007))
- Add **Skills**, where you keep your skills, `AGENTS.md` and `CLAUDE.md` on the hub. Edit them in a draft, publish the whole set as a version, and see which machines have installed it. ([#1000](https://github.com/jameswyse/fleetfrog/pull/1000))
- Show how each machine is connected, such as Ethernet or Wi-Fi, as an icon beside its network speed on Fleet. Hover over it for the speed of a wired link, which is also on the machine's page. Machines show it once their agent is updated. ([#1047](https://github.com/jameswyse/fleetfrog/pull/1047))
- Update imported skills. FleetFrog checks each imported skill's repository about once a day and marks the skill **Update** when its files there have changed. Open the skill, choose **Review update** to read the changes, then **Add update to draft**. FleetFrog combines your own edits with the update, and you choose what to keep where you and the repository changed the same lines or the same file that isn't text. ([#1035](https://github.com/jameswyse/fleetfrog/pull/1035))
- Add a **Show folders in the Library** permission, which is off by default. Choose folders with `fleetfrog agent allow library-folders <folder>`, or in **Settings › Agents** on machines that allow management, to let hub admins and their agents read the files in them. ([#1055](https://github.com/jameswyse/fleetfrog/pull/1055))
- Let a coding agent edit your skills draft. Turn on **Allow editing the skills draft** for a client under **Settings › Clients**, and it can add, edit and remove skills and instruction files with the `skills-write`, `skills-remove` and `skills-discard` tools or `fleetfrog skills`. It can ask you to publish but can't publish: the request shows every changed file, and you choose which changes to include. ([#1005](https://github.com/jameswyse/fleetfrog/pull/1005))
- Show a 3D model's picture in Library lists without opening it first. A desktop browser draws STL, OBJ and GLB models of up to 25 MB the first time a list shows them, and again for each new version. Other models, phones and browsers set to save data keep the icon until you open the model. ([#1010](https://github.com/jameswyse/fleetfrog/pull/1010))
- Play audio in the Library. MP3, M4A, WAV, Ogg and FLAC files now have a player on their page, where your browser supports the format. ([#1008](https://github.com/jameswyse/fleetfrog/pull/1008))
- Add an **Install skills and instructions** permission, which is off by default. It keeps the skills, `AGENTS.md` and `CLAUDE.md` you publish in FleetFrog up to date on a machine. ([#995](https://github.com/jameswyse/fleetfrog/pull/995))
- Import skills from a GitHub repository. On **Skills**, choose **Add**, then **Import from GitHub**, enter a repository and tick the skills to copy into your draft. Each one records the repository and commit it came from. ([#1020](https://github.com/jameswyse/fleetfrog/pull/1020))
- Open OBJ, GLB and glTF models in the Library. They use the same viewer as STL and 3MF files, and show their shape and plain colours without textures. Save a glTF file in one folder with the files it names. Files packed with Draco or Meshopt compression don't open yet. ([#1009](https://github.com/jameswyse/fleetfrog/pull/1009))
- Show whether a Library item is the latest version beside its title, and move its versions from the sidebar to a History button. ([#948](https://github.com/jameswyse/fleetfrog/pull/948))
- Read code in the Library. Scripts and source files in common languages, such as Python, TypeScript, Go, Rust and shell, now open as text with coloured syntax, including ones you saved earlier. Search also finds words inside the code files you save from now on. ([#1006](https://github.com/jameswyse/fleetfrog/pull/1006))
- Open Excel workbooks (`.xlsx`) saved to the Library as tables on their page, one sheet at a time. Formulas show the result saved in the file, or the formula itself when the file holds none, and dates, times and percentages show as written values. ([#1025](https://github.com/jameswyse/fleetfrog/pull/1025))

### Patch Changes

- Show a file's description beside it in the Library, and tidy its actions. Archiving and moving to the Trash are now under More actions. ([#989](https://github.com/jameswyse/fleetfrog/pull/989))
- Settings is now an icon on the right of the top bar, beside the alerts bell, instead of a link. On a narrow screen it stays in the menu. ([#1036](https://github.com/jameswyse/fleetfrog/pull/1036))
- Go back to the first row when you sort a table in the Library, and sort decimals written without a leading zero, such as `.5`, as numbers. A new button beside the table treats the first row as data, for a file with no headings. ([#1024](https://github.com/jameswyse/fleetfrog/pull/1024))
- Sort the Library's grids from the toolbar, inside folders too, and drop the list heading above them. ([#991](https://github.com/jameswyse/fleetfrog/pull/991))
- Name the clones on the same machine that borrow Git history from a repo before you archive it. Those clones break when the repo moves, and work again if you unarchive it. ([#987](https://github.com/jameswyse/fleetfrog/pull/987))
- When you restore something from an archived folder, say that the folder stays archived instead of calling it unavailable. ([#985](https://github.com/jameswyse/fleetfrog/pull/985))

## 2.1.0

### Minor Changes

- Get ready to organise the Library from the FleetFrog app. When you connect a phone or tablet, the sign-in page now says that the app can comment on Library items, edit their details and move them, including to the Archive or Trash. Ones you connected earlier can still only read until you connect them again. ([#974](https://github.com/jameswyse/fleetfrog/pull/974))
- See the largest files and folders that the disk breakdown leaves out. The Disk tab now lists old build folders outside your repos and large temporary files, and a Mac's Time Machine snapshots when its disk is nearly full. Machines that already allow **Show repos** start sending the names of these files and folders once they update. Turn off **Show repos** to stop it. ([#944](https://github.com/jameswyse/fleetfrog/pull/944))
- Choose an icon for a Library file or folder from its Edit dialog. ([#952](https://github.com/jameswyse/fleetfrog/pull/952))

### Patch Changes

- Retry an undo in the Library when its reply was lost, instead of saying the item has changed. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Keep notifications off the buttons at the bottom of **Clean up**, and skip one when the review already showed the result. Phones show two notifications at a time and say how many older ones are waiting. ([#961](https://github.com/jameswyse/fleetfrog/pull/961))
- Name the clones on the same machine that borrow Git history from a repo before you move it to the trash or delete it. Those clones break when the repo moves, and work again if you restore it. ([#976](https://github.com/jameswyse/fleetfrog/pull/976))
- Say when a link's folder may have been deleted, instead of blaming your connection. You can also turn off **Keep together** and move a folder into one that's kept together in a single edit. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Stop results from your last Library search mixing with the new ones while they load. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Upload the files you drop on a Library folder, even if something you were dragging earlier was moved by someone else. That earlier item could be moved there instead. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Keep archived files when you delete the folder they came from. They used to leave the Archive with the folder, and were permanently deleted along with it. Files in a folder that's still in the Trash are back in the Archive after this update. When you permanently delete a folder, FleetFrog tells you how many archived items stay. ([#960](https://github.com/jameswyse/fleetfrog/pull/960))
- Keep a Library list on screen when it can't refresh, and keep your place in a long list when a file is added above it. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Name the item when a move would let more agents open it, and close **Move and share** when you go on to something else. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Say when an expanded Library folder could not refresh. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Keep notifications off the buttons at the bottom of **Archive** and **Sync to T3 Code**. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Keep Library folders where they are while you drag one. Empty projects now appear below them, so a folder no longer lands in the wrong project. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Keep your place in a long Library folder when you go back from a file. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Keep a long Library folder on screen in grid view while its files refresh. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))

## 2.0.0

### Major Changes

- Remove decisions and results from projects. Updating the hub permanently deletes every decision and result you saved. Problems, Library items and sessions stay. To update the hub, first change its `image` in `compose.yaml` to `ghcr.io/jameswyse/fleetfrog-hub:2`. The Records tab, the buttons for recording a decision, and the ticks and decision marks in the Library are gone, along with the `projects-record` tool, `fleetfrog projects record`, `--earlier`, `--confirmed` and requests to confirm a result. ([#848](https://github.com/jameswyse/fleetfrog/pull/848))

### Minor Changes

- Let agents ask to sync your projects to T3 Code, through MCP or `fleetfrog actions run sync-to-t3-code`. You see every change and approve it before anything is synced. ([#897](https://github.com/jameswyse/fleetfrog/pull/897))
- Show how many machines are online in Fleet's stats, with a bar for each machine. Point at a bar for its name, or click it to open the machine. ([#917](https://github.com/jameswyse/fleetfrog/pull/917))
- Add a Windows PC to your fleet, as an experiment. Choose **Add machine** and run the Windows command in PowerShell. The agent reports the PC's details and its CPU, memory and disk use, but not its repos or coding sessions. It runs in the background from when the PC starts, shows a frog near the clock and updates itself with your hub. ([#882](https://github.com/jameswyse/fleetfrog/pull/882))
- Measure pnpm stores and Go build caches in Repos → Clean up. Review a cache before pruning or clearing it. CLI and MCP clients need your approval for each cache on each machine. ([#903](https://github.com/jameswyse/fleetfrog/pull/903))
- Delete one or more saved copies from the shared archive in Archived. CLI and MCP requests need your approval each time. Update the agent on the machine you use to delete them. ([#862](https://github.com/jameswyse/fleetfrog/pull/862))
- Hide a machine's repos from the machine itself with `fleetfrog agent deny repositories`. They leave the dashboard and come back when you allow them again. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Choose from over 4,000 logos for machines, groups and projects, including Apple, FleetFrog and coding agents. Find them by name, abbreviation or category in the dashboard, CLI and MCP. ([#934](https://github.com/jameswyse/fleetfrog/pull/934))
- See your linking code again with `fleetfrog agent files --code`, and unlink a machine with `--unlink`. Machines now save the code, which used to be called the transfer group code. ([#868](https://github.com/jameswyse/fleetfrog/pull/868))
- Install FleetFrog on a Mac with Apple silicon and macOS 14 or later by dragging it to Applications. Choose what to share, then approve the Mac in your browser or use a pairing code. Reconnecting keeps the machine's history and shows who receives its coding sessions. If you already run the agent, switch to the app without pairing again or keep using the command line. ([#938](https://github.com/jameswyse/fleetfrog/pull/938))
- Choose from 56 device drawings for machines, groups and projects. Find them by name or use terms such as Wi-Fi, storage and smart home. ([#937](https://github.com/jameswyse/fleetfrog/pull/937))
- Add a computer to Fleet with the hub's address instead of a pairing code. Run `fleetfrog agent pair https://hub.example.com` on it, then approve it in the browser that opens. Update the hub before the agent. If a proxy with its own sign-in protects your hub, let `/pair/browser` through it. ([#858](https://github.com/jameswyse/fleetfrog/pull/858))
- Improve Library browsing with linked folder paths, pinned items first, sortable list headings, column icons, and more column choices. Open files in a standalone tab and go directly to a project from its folder. ([#916](https://github.com/jameswyse/fleetfrog/pull/916))
- Sync your projects to T3 Code, with their names, icons and folders. Choose **Sync to T3 Code** in Projects to see every change first, then apply the ones you want. ([#884](https://github.com/jameswyse/fleetfrog/pull/884))
- Add an Uptime column to Fleet. When it's shown, Status no longer repeats the uptime. Hide it in **View options**. ([#917](https://github.com/jameswyse/fleetfrog/pull/917))
- Choose whether FleetFrog can sync projects to T3 Code on each machine. It's off until you turn it on in **Settings › Agents** or run `fleetfrog agent allow t3-projects`. ([#865](https://github.com/jameswyse/fleetfrog/pull/865))

### Patch Changes

- Sync to T3 Code can archive old projects with unfinished threads or custom settings. The Projects toolbar uses a compact sync icon. ([#924](https://github.com/jameswyse/fleetfrog/pull/924))
- Remove the lines between rows in lists and tables. Columns sit closer to the names, and pointing at a row or moving to it with the keyboard highlights its full width. ([#849](https://github.com/jameswyse/fleetfrog/pull/849))
- Keep a confirmation open while its action starts. Cancel, Close and Escape could hide it while a deletion carried on. ([#942](https://github.com/jameswyse/fleetfrog/pull/942))
- Open the Library as a short list on phones. Turn on More details in View options to use your saved layout. ([#846](https://github.com/jameswyse/fleetfrog/pull/846))
- Open the Repos Archive and Trash inside Repos. Search and filter them like the rest of Repos, and go back to Grid where you left it. ([#942](https://github.com/jameswyse/fleetfrog/pull/942))
- List every Library version individually, newest first. ([#939](https://github.com/jameswyse/fleetfrog/pull/939))
- Use tabs and folding search in Repos and Containers. Keep Summary and details below the toolbar. ([#936](https://github.com/jameswyse/fleetfrog/pull/936))
- Keep keyboard scrolling from drawing an outline around the whole page. ([#939](https://github.com/jameswyse/fleetfrog/pull/939))
- Wait for the agent downloads and signatures before starting updates. ([#914](https://github.com/jameswyse/fleetfrog/pull/914))
- Keep your place in a Library version history when a new save arrives. ([#939](https://github.com/jameswyse/fleetfrog/pull/939))
- Browse recent files and project folders, search the whole Library and move files with undo. See who would gain access before restoring a version. New profiles start with regular rows and folders sorted by name. ([#910](https://github.com/jameswyse/fleetfrog/pull/910))
- Group the main menu by what each page covers: Fleet, Projects and Library, then Repos and Containers, then Sessions, Usage and Limits, then Insights and Settings. ([#849](https://github.com/jameswyse/fleetfrog/pull/849))
- Keep filters and search together on the left in Fleet, Projects and Sessions. Click the search icon or press `/` to type. ([#928](https://github.com/jameswyse/fleetfrog/pull/928))
- Keep icon search and the dialog controls in reach when using a phone in landscape. ([#934](https://github.com/jameswyse/fleetfrog/pull/934))
- Keep long Library version histories from adding blank space below the page. ([#939](https://github.com/jameswyse/fleetfrog/pull/939))
- Find Library files by who saved them. Add comments to files and folders, keep track of the version each comment refers to and review requests from agents to delete someone else's comment. ([#908](https://github.com/jameswyse/fleetfrog/pull/908))
- Rename the existing cleanup permission to Clean up repos and package caches. With Show repos and cleanup both on, a compatible hub can ask the agent to prune the pnpm store or clear the Go build cache. ([#869](https://github.com/jameswyse/fleetfrog/pull/869))
- Use tabs for Recent and Folders in the Library and keep search and filters below the folder path. ([#933](https://github.com/jameswyse/fleetfrog/pull/933))
- Approving a Windows PC in your browser no longer asks about repos or coding sessions, which a PC can't send. If a PC takes over a machine that sent them, both turn off, so they can't start by themselves later. ([#902](https://github.com/jameswyse/fleetfrog/pull/902))
- Name each machine permission by what it does, such as Perform Git actions and Let the hub update FleetFrog, and say more plainly what it allows and what can't be undone. The words you use in commands stay the same. ([#857](https://github.com/jameswyse/fleetfrog/pull/857))
- Say that hub admins can change a machine's excluded and shared folders, not only see them, when you let them manage its permissions. ([#901](https://github.com/jameswyse/fleetfrog/pull/901))
- Keep showing a machine's CPU cores, memory and last disk use in the Fleet table while it's offline. ([#918](https://github.com/jameswyse/fleetfrog/pull/918))
- Remove the running process count from machine details and the `machines-list` tool. It included idle coding agents and background helpers. ([#861](https://github.com/jameswyse/fleetfrog/pull/861))
- Remove the notes, monthly costs and links below Cloud sandboxes on Fleet. ([#904](https://github.com/jameswyse/fleetfrog/pull/904))
- Open the Library's Archive and Trash as folders at the end of Folders. Both have the same search, sorting, view options and menus as the rest of the Library, and each stays hidden while it's empty. Screen readers now say what kind of file each row is in compact lists and on phones. ([#941](https://github.com/jameswyse/fleetfrog/pull/941))
- Download any Library folder as a zip from its menu. ([#913](https://github.com/jameswyse/fleetfrog/pull/913))
- Use tabs above report and project controls, fold search into its button, and remember whether Summary is open in Containers. ([#940](https://github.com/jameswyse/fleetfrog/pull/940))
- Keep phones and tablets signed in for 30 days after the app last connects. ([#874](https://github.com/jameswyse/fleetfrog/pull/874))
- Keep group fields and actions in view while scrolling members or choosing an icon. ([#931](https://github.com/jameswyse/fleetfrog/pull/931))
- Show fleet-wide capacity and live utilisation above the machine list, even when you filter it. ([#929](https://github.com/jameswyse/fleetfrog/pull/929))
- Choose devices, symbols, logos and uploaded images for machines, Fleet groups, project groups and projects. ([#925](https://github.com/jameswyse/fleetfrog/pull/925))
- Show file type icons in compact Library rows and matching tiles when previews are unavailable. Keep search matches and archive reasons visible at medium widths. ([#920](https://github.com/jameswyse/fleetfrog/pull/920))
- Use the available width for Trash, Archived, machine details and repository details. On wide screens, show the pairing command beside the settings when adding a machine. ([#891](https://github.com/jameswyse/fleetfrog/pull/891))

## 1.6.0

### Minor Changes

- Add a read-only API at `/mobile/v1` for fleet status, usage, sessions, projects and pull requests. Approve each connection in the browser and revoke it under Connected devices in your profile. ([#835](https://github.com/jameswyse/fleetfrog/pull/835))

### Patch Changes

- Load GitHub Actions usage a month at a time. Recheck denied billing access after five minutes and show where to grant it on GitHub. ([#844](https://github.com/jameswyse/fleetfrog/pull/844))

## 1.5.0

### Minor Changes

- Ask to clear build files from copies or worktrees through the CLI or MCP. One approval covers all selected folders and keeps the code. ([#718](https://github.com/jameswyse/fleetfrog/pull/718))
- Let CLI and MCP clients read earlier records, link decisions to messages, edit and separate problems, and organise projects. Owners approve requests to dismiss or reopen problems, delete project groups and move sessions. ([#752](https://github.com/jameswyse/fleetfrog/pull/752))
- Let clients change display preferences and ask you to review account changes, client access and project results through MCP or the CLI. ([#684](https://github.com/jameswyse/fleetfrog/pull/684))
- Let admins review requests to manage users, change sign-in, pair machines and start or stop session collection through MCP or the CLI. ([#692](https://github.com/jameswyse/fleetfrog/pull/692))
- Let admins review connection and backup changes requested through MCP or the CLI. Enter credentials and view backup keys only on the signed-in dashboard. ([#677](https://github.com/jameswyse/fleetfrog/pull/677))
- Choose whether to keep or discard unsaved Library drafts when you sign out. If another tab adds or changes a draft before you discard it, FleetFrog asks again. ([#744](https://github.com/jameswyse/fleetfrog/pull/744))
- Back up automatically to a mounted drive or NAS, an S3 bucket or both. Check each copy in Settings › Backups and retry a failed destination separately. ([#725](https://github.com/jameswyse/fleetfrog/pull/725))
- Browse Docker containers by Compose project across machines, see which images, volumes and networks they use, and give a CLI or MCP client read access. Docker inventory is off by default. Run `fleetfrog agent allow containers` on each machine to turn it on. ([#751](https://github.com/jameswyse/fleetfrog/pull/751))
- Let admins review and delete stopped containers and unused Docker images, networks and volumes. Machines and clients need separate clean-up access. Each client request and each volume needs its own approval. ([#799](https://github.com/jameswyse/fleetfrog/pull/799))
- Let admins start, stop and restart Docker containers and Compose projects from the dashboard, CLI and MCP. Each machine and client needs separate permission to control containers. ([#782](https://github.com/jameswyse/fleetfrog/pull/782))
- Check for Docker image updates daily and on request on machines that allow container collection and control. Filter containers with updates in the dashboard, CLI and MCP. ([#804](https://github.com/jameswyse/fleetfrog/pull/804))
- Let admins follow Docker logs in the dashboard and read recent output through the CLI and MCP. The dashboard shows where output was shortened, lets you load earlier lines and keeps your place when a machine reconnects. Logs require container control on the machine and for the client. ([#787](https://github.com/jameswyse/fleetfrog/pull/787))
- Review and update a single Compose service from Containers. Keep its volumes and require approval before a client can replace or restore the service. ([#805](https://github.com/jameswyse/fleetfrog/pull/805))
- Send files and folders between machines from Fleet, the CLI or MCP. Transfers use end-to-end encryption and need permission on both machines. ([#785](https://github.com/jameswyse/fleetfrog/pull/785))

  An admin's existing clients with **All projects** and **Allow repo and machine actions** can send files between the folders you enable. Replacing files needs your approval in Fleet.

- Settings opens on a new About page with your FleetFrog version, details of your installation and links to the guide, the release notes and where to report a problem. Read the same details with `fleetfrog settings about` or through MCP. ([#728](https://github.com/jameswyse/fleetfrog/pull/728))
- Check for updates from the account menu, **Settings › About**, `fleetfrog settings updates` or MCP. The daily check for new versions now asks fleetfrog.dev instead of GitHub. So that we can count how many hubs are in use, it sends the hub's version, roughly how old the hub is and whether it's the first check this week or month. It sends no ID, names or usage. To turn the daily check off, set `FLEETFROG_CHECK_FOR_RELEASES` to `false`. [What the check sends](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md#turn-off-the-check-for-new-versions) has the details. ([#729](https://github.com/jameswyse/fleetfrog/pull/729))
- Click the frog in your Mac's menu bar to check the Mac's connection, CPU, memory and disk. Compare and refresh plan limits without closing the menu. Tick a provider in Settings to see how much of its weekly limit is left beside the frog. Hide the frog in the Mac's settings, in the menu or with `fleetfrog agent menu-bar hide`. Run `fleetfrog agent menu-bar show` to bring it back. ([#733](https://github.com/jameswyse/fleetfrog/pull/733))
- See GitHub Actions runner minutes and costs by repo, runner and day in Usage, the CLI and MCP. Admins need GitHub billing access. If GitHub can't confirm access, opening an Actions link shows an error. ([#779](https://github.com/jameswyse/fleetfrog/pull/779))
- Hide repos from your Local work and Grid views without moving files or changing anyone else's view. Use the Hidden filter to bring them back. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Alert admins about nearly full disks, offline servers, expiring keys, failed backups and integrations that stop working, even with no dashboard open. Read the alerts with `fleetfrog alerts` or the `alerts-list` tool. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Admins can set a Library storage allowance for each person in Users or approve a change requested by an agent. Check your use and allowance in Library settings. ([#723](https://github.com/jameswyse/fleetfrog/pull/723))
- Merge duplicate problems from the dashboard, CLI or MCP. Both IDs keep working, and you can separate the original reports again. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- See active and past alerts on a new Alerts page, and dismiss the ones you don't need to act on. Agents can dismiss alerts too, and `fleetfrog alerts --past` includes the ones that have ended. ([#735](https://github.com/jameswyse/fleetfrog/pull/735))
- Choose which services appear first on a project from Resources, the CLI or MCP. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Give problems a short title and an optional description. Search descriptions and add missing details when reporting a problem again. ([#763](https://github.com/jameswyse/fleetfrog/pull/763))
- Add short updates to problems in the dashboard, CLI and MCP. Writers can edit and delete their own updates. Merging problems keeps both sets of updates in order. ([#773](https://github.com/jameswyse/fleetfrog/pull/773))
- Browse, fix and merge problems across projects in Projects › Problems. Search and filter problems by status and sort them by reports or recency in the dashboard, CLI and MCP. ([#750](https://github.com/jameswyse/fleetfrog/pull/750))
- See when each plan limit reset, whether it came early and how much was left, under **Recent resets** on the Limits page. Agents get the same record from `limits-show`, and so does `fleetfrog limits show`. ([#740](https://github.com/jameswyse/fleetfrog/pull/740))
- Show copies under the current name in the Repos grid when GitHub confirms a rename by the same owner. Each copy keeps its own remote. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Review ignored files before deleting worktrees in Repos → Clean up. If any change after review, FleetFrog keeps that worktree and continues with the others. You can close the review while removals finish. ([#695](https://github.com/jameswyse/fleetfrog/pull/695))
- Find sessions in the dashboard, CLI and MCP even if you remember the words in a different order. When the exact phrase finds nothing, FleetFrog looks for all the words in one entry. ([#688](https://github.com/jameswyse/fleetfrog/pull/688))
- Archive a repo on a shared drive and restore it on another machine from Repos, the CLI or MCP. Review generated folders before saving. FleetFrog checks the copy and Git bundle before moving the original to Trash on its own disk. ([#784](https://github.com/jameswyse/fleetfrog/pull/784))
- Switch layouts from the toolbar and export Usage totals as CSV in one click. ([#757](https://github.com/jameswyse/fleetfrog/pull/757))
- Administrators can turn OpenTelemetry tracing on and off in Settings, check where the hub sends traces and open the trace viewer. Set the receiver on the hub before switching tracing on. ([#828](https://github.com/jameswyse/fleetfrog/pull/828))
- Turn an alert off for one disk, machine or integration, or everywhere, from its menu on the Alerts page or in **Settings › Alerts**. Agents can turn alerts off and on too. ([#736](https://github.com/jameswyse/fleetfrog/pull/736))

### Patch Changes

- Let CLI and MCP clients list the Library Trash, check storage and find missing files. Clients that already have editing access can now move items and versions to the Trash, where FleetFrog deletes them after 30 days unless you restore them. Editors can also restore items and versions, rename folders containing trashed items and cancel their own uploads. Immediate erasure still needs the owner's approval. ([#767](https://github.com/jameswyse/fleetfrog/pull/767))
- See each machine's agent version and permissions in Settings. Signed-in admins can change permissions across machines and review requests from CLI and MCP clients. Allow management on the machine before changing permissions. ([#822](https://github.com/jameswyse/fleetfrog/pull/822))
- Let CLI and MCP clients inspect session outlines, saves, edits and usage, compare Insights reports and check skill loads. Clients with session access across all projects can request fresh plan limits. ([#761](https://github.com/jameswyse/fleetfrog/pull/761))
- Moving a repo copy to the Trash with its caches needs no approval. Deleting those caches at the same time needs your approval. Update the machine's agent first so it can check the cache folders and their sizes before deleting them. ([#793](https://github.com/jameswyse/fleetfrog/pull/793))
- Keep personal details blurred while saving several preferences or reconnecting to the hub.
- Chart GPU use for the last hour, day or week and include it in machine history and prompt timelines when the agent reports it. ([#759](https://github.com/jameswyse/fleetfrog/pull/759))
- Show when a checkout needs to fetch new GitHub commits, even if the last fetch showed it was up to date. ([#790](https://github.com/jameswyse/fleetfrog/pull/790))
- Let MCP clients sign in with a public HTTPS client ID metadata document. ([#715](https://github.com/jameswyse/fleetfrog/pull/715))
  If your hub can't reach the publisher directly over HTTPS, use a token from Settings for new Claude or Codex connections.
- Keep the last Insights figures on screen while each section refreshes, including after a hub update when the figures are still compatible. Give longer reports more time to finish. ([#686](https://github.com/jameswyse/fleetfrog/pull/686))
- Keep keyboard focus in the folder list after you clear a selection in Clean up. ([#720](https://github.com/jameswyse/fleetfrog/pull/720))
- Update folder sizes when a rescan finishes just before Clean up removes files. ([#720](https://github.com/jameswyse/fleetfrog/pull/720))
- Keep the arrow keys working after you close a repository menu in the Repos grid. ([#719](https://github.com/jameswyse/fleetfrog/pull/719))
- Show which Docker items were deleted, which were left and which still need checking after a clean-up request. Let admins know if Docker refuses a deletion after they leave the page. ([#803](https://github.com/jameswyse/fleetfrog/pull/803))
- Keep container action results visible when a project leaves the filtered list. Tell admins when FleetFrog couldn't confirm what changed. ([#787](https://github.com/jameswyse/fleetfrog/pull/787))
- Show whole cents for minimum costs when grouping Usage by Type or Speed. ([#811](https://github.com/jameswyse/fleetfrog/pull/811))
- Let the approval page scroll over short lists and make it clear when the request expires. ([#796](https://github.com/jameswyse/fleetfrog/pull/796))
- Group session collection settings by machine and let admins switch all supported agents on or all agents off together. ([#698](https://github.com/jameswyse/fleetfrog/pull/698))
- Show active alerts on a bell in the dashboard and warn when the hub connection drops. ([#756](https://github.com/jameswyse/fleetfrog/pull/756))
- Show the share of prompt tokens read from cache in Usage, CSV exports, the CLI and MCP. ([#815](https://github.com/jameswyse/fleetfrog/pull/815))
- Fleet stats now follow your search and filters. MCP and the CLI's `--json` output now include totals when you select one machine. ([#808](https://github.com/jameswyse/fleetfrog/pull/808))
- Simplify the project list and overview on phones. Tap the section name to switch between project pages. ([#774](https://github.com/jameswyse/fleetfrog/pull/774))
- Show how many folders Clean up will delete or move to Trash, including selections hidden by filters. ([#707](https://github.com/jameswyse/fleetfrog/pull/707))
- Keep the session count in view on phones, put secondary Insights figures under More totals and wrap report tabs at large text sizes. ([#801](https://github.com/jameswyse/fleetfrog/pull/801))
- Keep machine and repo names readable in the Repos summary on phones and keep the grid in place when the summary opens. ([#776](https://github.com/jameswyse/fleetfrog/pull/776))
- Choose whether to send coding sessions to the hub before pairing a new machine. Pairing an existing machine again keeps its choice. ([#722](https://github.com/jameswyse/fleetfrog/pull/722))
- Simplify Fleet, machine readings, Sessions and Usage on phones. Turn on More details in View options to see the full view for that page. Closing a preview keeps View options in sight even if you were scrolling with the keyboard. ([#762](https://github.com/jameswyse/fleetfrog/pull/762))
- Compare more machines in the Repos grid with compact status marks when space is tight. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Warn about a disk at 90% full only when it has under 100 GB free, or at 97% full whatever its size. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Renew access automatically for new MCP and CLI sign-ins. Existing sign-ins and tokens created in Settings keep working. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Show GitHub Actions results for private pull requests when GitHub withholds checks. Explain which token needs read access to Actions. ([#827](https://github.com/jameswyse/fleetfrog/pull/827))
- Warn that some build files may already be gone when a cleanup you approved stops partway through. ([#720](https://github.com/jameswyse/fleetfrog/pull/720))
- On phones, tap a project record for its source, earlier versions and actions. In Resources, service addresses take up less space and you can tap Project ID to reveal and copy it. ([#780](https://github.com/jameswyse/fleetfrog/pull/780))
- Show who last reported a problem when the linked session belongs to an earlier report. Use the current machine name in Library rows and item details after a rename. When the CLI renews access on a paired machine, fill in missing machine names on earlier saves, archives and project records from that sign-in. ([#829](https://github.com/jameswyse/fleetfrog/pull/829))
- Show Fly.io's monthly cost estimates for Sprites when available. ([#710](https://github.com/jameswyse/fleetfrog/pull/710))
- List cloud sandboxes from the CLI and MCP with an admin's settings access, even when Fleet is closed. Keep Boat costs in the right billing month when a sandbox stops around midnight. ([#714](https://github.com/jameswyse/fleetfrog/pull/714))
- Show who created each Boat sandbox and let you search by their name or email. ([#710](https://github.com/jameswyse/fleetfrog/pull/710))
- Show total CPU cores, memory and disk space on Fleet and in the CLI and MCP. Exclude individual machines in Settings. ([#768](https://github.com/jameswyse/fleetfrog/pull/768))
- Admins can see their alerts in a Mac's menu bar. The frog turns yellow until you open the menu, and choosing an alert opens it on the dashboard. ([#734](https://github.com/jameswyse/fleetfrog/pull/734))
- Combine a Library draft with a newer version and choose which text to keep where edits overlap. ([#708](https://github.com/jameswyse/fleetfrog/pull/708))
- Name destructive actions on red approval buttons and remove the repeated password row when adding a user. Keep failed account deletion messages accurate after a successful retry. ([#692](https://github.com/jameswyse/fleetfrog/pull/692))
- Show the cost of Gemini Carbon, Neon and Hydrogen in Antigravity sessions. ([#731](https://github.com/jameswyse/fleetfrog/pull/731))
- Show model and CPU beside compact Fleet names, add icons to machine and project labels, rename the disk breakdown and animate the frog when About opens. ([#755](https://github.com/jameswyse/fleetfrog/pull/755))
- On phones, show what changed and when in Local work. Keep the branch, sync status, pull request and changed files together when you open a checkout. ([#788](https://github.com/jameswyse/fleetfrog/pull/788))
- Keep the project header and tabs visible while Usage loads. ([#691](https://github.com/jameswyse/fleetfrog/pull/691))
- Explain how to update project links after a GitHub repo changes owners. ([#775](https://github.com/jameswyse/fleetfrog/pull/775))
- From this version on, agents keep the working version if an update crashes or the computer restarts before the new agent has stayed connected for two minutes. Fleet shows why and waits for you to retry. ([#694](https://github.com/jameswyse/fleetfrog/pull/694))
- Space out the main navigation links on tablets and use the menu when the links would crowd the header. ([#819](https://github.com/jameswyse/fleetfrog/pull/819))
- Keep local commit warnings visible when Local work is hidden. Show GitHub reading times below the pull requests so updates leave the list in place. Wrap reviewer names and pull request details in narrow terminals. ([#820](https://github.com/jameswyse/fleetfrog/pull/820))
- Sort pull requests by the latest update, see who reviewed them and show comment counts. Keep the merge state when GitHub withholds checks. ([#812](https://github.com/jameswyse/fleetfrog/pull/812))
- See which pull requests need a review or are ready to merge, compare changes and open the latest session in a checkout. Choose columns, row height and grouping by repo in Pull requests. ([#764](https://github.com/jameswyse/fleetfrog/pull/764))
- Show the current Clean up step beside the heading on phones and keep folder paths and deletion warnings readable with large text. ([#798](https://github.com/jameswyse/fleetfrog/pull/798))
- Show more of the conversation on phones by moving session facts into Details. Find Fetch and Pull in Actions on the project Repos tab. ([#783](https://github.com/jameswyse/fleetfrog/pull/783))
- Enter your GitHub username to find your pull requests and review requests without creating a personal token. ([#758](https://github.com/jameswyse/fleetfrog/pull/758))
- Keep Clients and project tabs in place while editing access, repos, folders and services. Escape, Back or a click outside closes an unchanged dialog. ([#691](https://github.com/jameswyse/fleetfrog/pull/691))
- Use less of GitHub's shared request allowance when checking pull requests. Show when the hub will try again if GitHub refuses a request or readings get old while the allowance is low. ([#760](https://github.com/jameswyse/fleetfrog/pull/760))
- Remove the most reported problems from the top of Projects, so your projects come first. ([#727](https://github.com/jameswyse/fleetfrog/pull/727))
- Close the delete confirmation when a problem changes in another tab. ([#704](https://github.com/jameswyse/fleetfrog/pull/704))
- Show Docker storage totals and review stopped containers and unused resources across machines in one clean-up window. Stopped containers, volumes and images without a confirmed registry source start unselected. ([#816](https://github.com/jameswyse/fleetfrog/pull/816))
- Show the app and machine an agent reported when FleetFrog can't link a Library save, archive, decision, result or problem to a session. The Library machine filter includes these saves. ([#824](https://github.com/jameswyse/fleetfrog/pull/824))
- Keep trailing spaces in folder names when excluding sessions in Settings. ([#831](https://github.com/jameswyse/fleetfrog/pull/831))
- Keep machines with matching sessions in the Machine filter when you search for several words, even after those machines stop collecting sessions. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- Give shared archive reviews more time in the CLI, offer local setup when a shared review fails and refresh Archived when a copy arrives. Repos now shows copies restored to a path starting with `~/` without a manual rescan. ([#786](https://github.com/jameswyse/fleetfrog/pull/786))
- Fit more of the Limits page on screen, with less space around each limit and recent reset. ([#753](https://github.com/jameswyse/fleetfrog/pull/753))
- Shorten Claude Code to Claude and Grok Build to Grok. ([#741](https://github.com/jameswyse/fleetfrog/pull/741))
- Show which GitHub repos changed owners on Pull requests and how to update their remotes. ([#771](https://github.com/jameswyse/fleetfrog/pull/771))
- Save and turn on OpenID Connect after an admin signs in through the provider. ([#687](https://github.com/jameswyse/fleetfrog/pull/687))
- Show how much cache space was freed when a copy moves to the Trash, even if the approval page stays open. ([#796](https://github.com/jameswyse/fleetfrog/pull/796))
- Show an ellipsis while tab counts load and keep the tabs in place when the numbers arrive. ([#691](https://github.com/jameswyse/fleetfrog/pull/691))
- Stack Fleet stats when larger text leaves too little room for three columns. ([#774](https://github.com/jameswyse/fleetfrog/pull/774))
- Warn when a parent folder still shares files after access changes. Check client permissions at approval and defer automatic updates until transfers finish. If the connection drops when you send files, you can still track or cancel the transfer once you reconnect. If it never started, FleetFrog shows the review again. ([#789](https://github.com/jameswyse/fleetfrog/pull/789))
- Ask before signing out, reloading or closing a tab if the browser couldn't keep the latest Library edit. ([#818](https://github.com/jameswyse/fleetfrog/pull/818))
- Remove the extra group button from the Fleet and Projects toolbars. Use View options › Groups to create and manage groups. ([#774](https://github.com/jameswyse/fleetfrog/pull/774))
- Show more machines in the Repos grid, remember whether Summary is open and jump across a row with Home and End. ([#772](https://github.com/jameswyse/fleetfrog/pull/772))
- Make Settings easier to browse on phones and give the buttons on Limits more room to tap. ([#795](https://github.com/jameswyse/fleetfrog/pull/795))

## 1.4.0

### Minor Changes

- Clone a GitHub repo onto selected machines from Repos, the CLI or MCP, even when no machine has a copy yet. ([#651](https://github.com/jameswyse/fleetfrog/pull/651))
- In Repos → Clean up, measure repo folders on selected machines, choose worktrees and main copies, then review what to remove. You can also clear build files and keep the code. ([#675](https://github.com/jameswyse/fleetfrog/pull/675))
- Keep partial Library uploads of 8 MiB or more so a retry can send just the remaining bytes. ([#672](https://github.com/jameswyse/fleetfrog/pull/672))
- See how busy the machine was during a prompt in the session timeline and with `sessions-timeline`. ([#669](https://github.com/jameswyse/fleetfrog/pull/669))

### Patch Changes

- Show how many repos are still waiting for a GitHub reading after a restart. Only warn about repos GitHub refused to read. ([#682](https://github.com/jameswyse/fleetfrog/pull/682))
- Show a GPU icon beside GPU use on the machine page. ([#666](https://github.com/jameswyse/fleetfrog/pull/666))
- Show interrupted and failed Pi replies and link forks to their original sessions. ([#625](https://github.com/jameswyse/fleetfrog/pull/625))
- Explain what a page is waiting for after ten seconds and offer to reload it. ([#665](https://github.com/jameswyse/fleetfrog/pull/665))
- Fast-forward parked branches from Repos, the CLI, or MCP. ([#627](https://github.com/jameswyse/fleetfrog/pull/627))
- Keep changes to different settings in the same view when two tabs save at once. ([#666](https://github.com/jameswyse/fleetfrog/pull/666))
- Keep links after prices and render escaped dollar signs in Markdown equations in the Library and session replies. ([#666](https://github.com/jameswyse/fleetfrog/pull/666))
- Remember a saved web page's ticks and other localStorage values across versions and devices. ([#674](https://github.com/jameswyse/fleetfrog/pull/674))
- Show the earlier value when you hover, focus or tap a change in Insights. Remove the comparison dates and processing notes above the reports. ([#683](https://github.com/jameswyse/fleetfrog/pull/683))

## 1.3.0

### Minor Changes

- Link a result to an earlier version of a Library item from the form on a project's page. ([#486](https://github.com/jameswyse/fleetfrog/pull/486))
- Read your Antigravity command-line sessions and see their token counts and costs in Usage. ([#443](https://github.com/jameswyse/fleetfrog/pull/443))
- FleetFrog can update agents by itself after you update the hub. Turn on **Update agents** in **Settings › Automation**. It updates one machine at a time, tries again when an update fails, and stops and tells you when an agent doesn't come back. ([#402](https://github.com/jameswyse/fleetfrog/pull/402))
- Searching the Library now puts the best matches first and shows the line that matched, for people and agents. Your words can be anywhere in an item, and the code inside a web page no longer counts as a match. ([#412](https://github.com/jameswyse/fleetfrog/pull/412))
- Drop a folder into the Library to save all its files and keep its folder structure. You can save once FleetFrog has read every file. ([#484](https://github.com/jameswyse/fleetfrog/pull/484))
- Usage shows what each branch cost, with a link to its pull request. `usage-show` groups by branch too. ([#470](https://github.com/jameswyse/fleetfrog/pull/470))
- Usage can be downloaded as a CSV file. Choose **View**, then **Download as CSV**, to save the table on the page. ([#423](https://github.com/jameswyse/fleetfrog/pull/423))
- A hub or agent built from source shows the commit it was built from beside its version, such as `1.2.0 (62ffe9baa)`. The `machines-list` tool and `fleetfrog machines` give the commit too. A released version looks the same as before. ([#501](https://github.com/jameswyse/fleetfrog/pull/501))
- Filter Fleet, Projects, Repos and the audit log from the same row as Sessions and the Library, and sort and group Repos from one **View** menu. ([#532](https://github.com/jameswyse/fleetfrog/pull/532))
- Set a price for a model FleetFrog doesn't recognise in **Settings › Prices**. Usage lists models without a price and the tokens left out of the cost. ([#430](https://github.com/jameswyse/fleetfrog/pull/430))
- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- A machine's page shows which supported coding agents are installed and their versions. Choose **Compare versions** there to see which machines are behind. ([#526](https://github.com/jameswyse/fleetfrog/pull/526))
- Copy any note an agent wrote between its tool calls, with its Markdown. A prompt that another agent or T3 Code sent now names it, and links to the session it came from. ([#408](https://github.com/jameswyse/fleetfrog/pull/408))
- Usage shows what each repository cost, including work outside a project. Choose **Repository** above the chart, or pick one in the **Filter** menu. Agents can ask for the same with `usage-show`. ([#389](https://github.com/jameswyse/fleetfrog/pull/389))
- A session shows what an agent's edit changed as one diff, with the added and removed lines marked, whichever agent made it. A long tool call, such as writing a large file, now shows its fields instead of raw JSON. ([#380](https://github.com/jameswyse/fleetfrog/pull/380))
- See your exe.dev VMs on Fleet, beside your Boat sandboxes in **Cloud sandboxes**. An admin connects exe.dev in **Settings › exe.dev** with a token that can only list VMs and read how busy they are. If one provider stops answering, the other's sandboxes stay, and the group says which one to check. ([#373](https://github.com/jameswyse/fleetfrog/pull/373))
- Add a Contents menu to long Markdown documents in the Library, a link to each heading, and emoji for codes such as `:frog:`. Pictures saved with a document no longer move the text as they load, and a document prints in full. ([#397](https://github.com/jameswyse/fleetfrog/pull/397))
- Draw Mermaid diagrams in Library documents and session replies. ([#398](https://github.com/jameswyse/fleetfrog/pull/398))
- Find the sessions that edited a file, from the Sessions filter, a session's list of edited files or `sessions-list`. A session also links to the others in its folder. ([#451](https://github.com/jameswyse/fleetfrog/pull/451))
- Edits in a session show line numbers where they are known: for edits by Claude Code to one place in a file, and for the new files in a patch. Each agent reads its session logs again after it updates, to find the lines of earlier edits. ([#506](https://github.com/jameswyse/fleetfrog/pull/506))
- Library items can go in folders inside their project, and the ones you open most can be pinned to the top. Agents see a project's folders and pins, and can move, rename and pin items with `library-edit`. ([#441](https://github.com/jameswyse/fleetfrog/pull/441))
- Compare any two versions of a Library item to see what changed. ([#465](https://github.com/jameswyse/fleetfrog/pull/465))
- When the hub restarts, the dashboard reconnects and takes you back to the same page. If you have an open form or unsaved text, it waits until you leave the page to load the new version. ([#524](https://github.com/jameswyse/fleetfrog/pull/524))
- An admin's agent can ask to delete a copy for good, delete items in the Trash, or remove a worktree that holds changes, ignored files or a lock. You review and approve each request on a page that names what you'd lose. ([#584](https://github.com/jameswyse/fleetfrog/pull/584))
- An admin's agent can ask to start emptying the Trash automatically, to empty it sooner, or to remove a machine from FleetFrog. You approve each request on a page that lists the copies that would go first, or what FleetFrog would forget. ([#585](https://github.com/jameswyse/fleetfrog/pull/585))
- Check that backups can be read back. About once a week, the hub downloads the backup it just made and reads all of it, and **Settings › Backups** shows when it last did. ([#449](https://github.com/jameswyse/fleetfrog/pull/449))
- See what came out of a session. **Saved** lists the Library versions, decisions, results and problems an agent saved in it, and links each one to the step that saved it. ([#400](https://github.com/jameswyse/fleetfrog/pull/400))
- Encrypt backups before they leave the hub. Turn it on in **Settings › Backups**, and save the key it shows you somewhere else, because nobody can open the backups without it. ([#440](https://github.com/jameswyse/fleetfrog/pull/440))
- Measure Claude Code skill loads and added copies in Insights, including earlier sessions whose logs are still available. ([#551](https://github.com/jameswyse/fleetfrog/pull/551))
- See Antigravity plan limits on **Limits** and with `limits-show`. Update FleetFrog on machines that have both T3 Code and `agy`. ([#512](https://github.com/jameswyse/fleetfrog/pull/512))
- Link your Tailscale login to your account from **Settings › Profile**, including when a sign-in provider created that account. Admins can unlink someone's Tailscale login in **Settings › Users**, so the person can link a different one. ([#482](https://github.com/jameswyse/fleetfrog/pull/482))
- A machine's new Disk tab shows what fills its disk, from working copies and their build output to agent sessions, containers and package caches. It also lists the largest working copies and those unchanged for a month. ([#410](https://github.com/jameswyse/fleetfrog/pull/410))
- Compare two versions of a Markdown document as it looks when formatted, with the changes marked in place. ([#478](https://github.com/jameswyse/fleetfrog/pull/478))
- Filter Sessions and the Library from a row that opens above the results, and see, change or clear each active filter in one click. ([#523](https://github.com/jameswyse/fleetfrog/pull/523))
- Group MCP tools by task. Refresh your client's tools and update saved instructions to use names such as `projects-find`, `sessions-list` and `library-show`. Use `library-display` to show an item in chat and `repos-list` to include clean working copies. ([#562](https://github.com/jameswyse/fleetfrog/pull/562))
- Choose Today, 7d, 30d, 90d or Custom at the top of Usage and Insights. ([#539](https://github.com/jameswyse/fleetfrog/pull/539))
- Connect your Tailscale network in **Settings › Tailscale**, and FleetFrog warns admins 14 days before a machine's key expires and it drops off the network. A machine's page shows its Tailscale address, name and version, and whether an update is available. The settings page also lists the Linux and macOS devices that aren't in FleetFrog, to add or ignore. FleetFrog only reads the network, and finds a machine once its agent is updated. ([#394](https://github.com/jameswyse/fleetfrog/pull/394))
- Find and read your Kimi Code sessions, and count them in Usage, as with your other agents. ([#403](https://github.com/jameswyse/fleetfrog/pull/403))
- Show GitHub's Note, Tip, Important, Warning and Caution boxes, collapsible sections and footnotes in Markdown documents and session replies. ([#397](https://github.com/jameswyse/fleetfrog/pull/397))
- Rename a Library folder without breaking links or pins from the dashboard, CLI or MCP. You need edit access to every item. Only the owner can rename a folder that includes items in the trash. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Read typeset maths in Markdown documents and session replies. Put TeX between dollar signs for an inline formula, or use a `math` block for a longer one. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- A decision recorded about a Library item now shows on that item, and agents read it with the item. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Let clients fetch repos, rescan machines, check readings and activity, and cancel runs with separate permission. ([#563](https://github.com/jameswyse/fleetfrog/pull/563))
- A prompt's timeline draws long waits shorter, so an hour-long command no longer squeezes every other step into a thin line. ([#406](https://github.com/jameswyse/fleetfrog/pull/406))
- An open Library item follows new versions as they are saved. It keeps your place, highlights what changed and says who saved it. Versions saved close together share a line in **Versions**. ([#435](https://github.com/jameswyse/fleetfrog/pull/435))
- Archive a Library item that's been replaced or turned out to be wrong, so people and agents stop finding it. Say what replaces it, and the old item links to the new one. To see archived items, choose **Archived** in the **Filter** menu. Agents can archive and restore items too. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Open Insights to see where agents spend time, find slow or failing tools and compare models. Follow a number to an example in its session. ([#537](https://github.com/jameswyse/fleetfrog/pull/537))
- Use `fleetfrog` for the command line and the machine agent. Sign in with `fleetfrog login`, then try `fleetfrog projects`, `fleetfrog repos local` or `fleetfrog library search`. Scripts can set `FLEETFROG_HUB_URL` and `FLEETFROG_TOKEN`. Move machine commands under `fleetfrog agent` and local MCP clients to `fleetfrog mcp`. Run `fleetfrog agent install` after updating an existing service. ([#573](https://github.com/jameswyse/fleetfrog/pull/573))
- Expand nested sessions in Timeline to see when each agent worked on the same time scale.
- Add FleetFrog to your phone's home screen. It has its own icon and opens full screen, and if it can't reach your hub when you open it, it says so and opens by itself once it can. This needs HTTPS. ([#381](https://github.com/jameswyse/fleetfrog/pull/381))
- An agent can ask you to delete a project, record, session or one version of a Library item for good. Review what you'd lose and approve or decline the request in the dashboard. ([#588](https://github.com/jameswyse/fleetfrog/pull/588))
- Check your plans on **Limits**, beside Usage in the main menu. ([#531](https://github.com/jameswyse/fleetfrog/pull/531))
- The Library groups items by project, and splits each project by folder or date. It remembers the projects you leave open, and folds away the ones with nothing new. The **View** menu changes the grouping, and can show a panel of projects and folders beside the list. ([#446](https://github.com/jameswyse/fleetfrog/pull/446))
- Choose how often the hub backs up to a bucket, and how many daily, weekly, monthly and yearly backups it keeps. Hubs that already back up carry on as before until you change this in **Settings › Backups**. After a restore, a hub no longer deletes the backups that were already in the bucket. ([#395](https://github.com/jameswyse/fleetfrog/pull/395))
- Link your sign-in provider to the account you already have, from **Settings › Profile**, even when the provider has a different email address for you or doesn't confirm it. FleetFrog asks for your password first, or checks your Tailscale login if you don't have one. ([#480](https://github.com/jameswyse/fleetfrog/pull/480))
- Press `Ctrl K`, or `⌘K` on a Mac, to search machines, projects, repos, sessions, Library items, settings and problems by name and go straight to one. The search button in the header does the same. ([#426](https://github.com/jameswyse/fleetfrog/pull/426))
- FleetFrog can empty the repos trash by itself. In **Settings › Automation**, choose to permanently delete checkouts 7, 30 or 90 days after they went to the trash. **Trash** shows when each one will be deleted. Checkouts that are in the trash when you upgrade count from the upgrade. ([#427](https://github.com/jameswyse/fleetfrog/pull/427))
- Record a decision from a prompt or reply in a session. The decision links back to that message for anyone who can open the session. ([#438](https://github.com/jameswyse/fleetfrog/pull/438))
- Find open pull requests, direct review requests and local branches in Repos or with `repos-list`. In the grid, choose **View** then **Sessions** to compare the latest session on each machine. ([#559](https://github.com/jameswyse/fleetfrog/pull/559))
- Searching sessions also finds a session by its title. ([#407](https://github.com/jameswyse/fleetfrog/pull/407))
- See your Fly.io Sprites on Fleet, in **Cloud sandboxes** beside Boat and exe.dev, with which ones are running and which are asleep. An admin connects Fly.io in **Settings › Fly.io** with a token that can only read Sprites. Reading never wakes one. ([#391](https://github.com/jameswyse/fleetfrog/pull/391))
- Edit Markdown and plain text files on their Library page, with a preview beside the text, and tick tasks without opening the editor. ([#452](https://github.com/jameswyse/fleetfrog/pull/452))
- An agent's edits have syntax highlighting, chosen from the file's name. ([#503](https://github.com/jameswyse/fleetfrog/pull/503))
- Sessions from T3 Code take their thread's title and have an **Open in T3 Code** button. A machine's page shows its T3 Code version. ([#371](https://github.com/jameswyse/fleetfrog/pull/371))
- FleetFrog warns admins 14 days before a GitHub token expires, and **Settings › GitHub** shows each token's expiry date. The audit log now says when someone replaced a token or key for GitHub, Tailscale, Boat, exe.dev or Fly.io, instead of recording another connection. ([#475](https://github.com/jameswyse/fleetfrog/pull/475))
- Group Usage by token type or speed to see what makes up the estimated cost and how much extra fast responses cost. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- A connected client can ask to discard changes in a repo or permanently delete a Library item. It gives you a link to a page that shows exactly what would go, and nothing happens until you approve it. ([#578](https://github.com/jameswyse/fleetfrog/pull/578))
- Download every file of a Library item as one zip, with **Download all** beside its files. ([#481](https://github.com/jameswyse/fleetfrog/pull/481))
- Search and read your ZCode sessions and see their token use and estimated cost in Usage. ([#459](https://github.com/jameswyse/fleetfrog/pull/459))

### Patch Changes

- A session opened from Usage has a link back to Usage. ([#379](https://github.com/jameswyse/fleetfrog/pull/379))
- Usage lists the busiest providers first and labels more dates on the chart. ([#515](https://github.com/jameswyse/fleetfrog/pull/515))
- Repos can load large fleets over slow connections without repeatedly restarting the download. ([#455](https://github.com/jameswyse/fleetfrog/pull/455))
- Find Tailscale details just below System on a machine's page. ([#513](https://github.com/jameswyse/fleetfrog/pull/513))
- Filtering pull requests by machine keeps the latest details FleetFrog has, even when an older agent reports the same branch. Repos explains when GitHub review details are unavailable. ([#639](https://github.com/jameswyse/fleetfrog/pull/639))
- Find edits, commits to push, branches without an upstream and stashes across machines in Repos. ([#556](https://github.com/jameswyse/fleetfrog/pull/556))
- Fleet shows attached writable Mac drives and Linux LVM thin pools the agent can read. It counts shared space once and warns if the filesystem containing your home folder is nearly full, even when the pool has space. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Open the Repos grid faster when many machines have no copy of a repo. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Show switches, and which page and view are selected, when the browser uses high contrast colours. ([#413](https://github.com/jameswyse/fleetfrog/pull/413))
- Keep your place when you open a prompt in Timeline with the keyboard. If a session fails to load, **Try again** shows when the next request starts. ([#535](https://github.com/jameswyse/fleetfrog/pull/535))
- Choose which machines to show and in what order in the Repos grid. Projects use the same column settings. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Compare plan limits across accounts. Open an account to see its folders, exact reset times and when FleetFrog last checked it. ([#536](https://github.com/jameswyse/fleetfrog/pull/536))
- Keep the selected tab in view when resizing the window. On short screens you can scroll the Repos grid and View options even with larger text. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Show integration logos in Settings and provider logos beside cloud sandboxes in Fleet. ([#564](https://github.com/jameswyse/fleetfrog/pull/564))
- The dashboard opens faster on slow connections by downloading most pages when you first visit them. ([#457](https://github.com/jameswyse/fleetfrog/pull/457))
- The provider filter in Sessions lists only the coding agents that have sessions. ([#497](https://github.com/jameswyse/fleetfrog/pull/497))
- Shorten account setup and Settings instructions and clarify how to retry a failed sign-in. ([#545](https://github.com/jameswyse/fleetfrog/pull/545))
- Open code with long stretches of whitespace without slowing down the page. FleetFrog skips syntax highlighting for those files. ([#422](https://github.com/jameswyse/fleetfrog/pull/422))
- Search a project's sessions for the last successful command for a task. Open the matching step to see its input and output. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- See low disk space warnings beside the affected disk with a link to Trash. Long machine names take up to three lines. Page titles stay visible on phones while actions run. ([#485](https://github.com/jameswyse/fleetfrog/pull/485))
- On narrow screens, nested sessions show the columns you chose and the Skills report keeps figures aligned when labels wrap. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Clear the last group filter with the keyboard and keep focus in the toolbar. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- A filter in Sessions now hides the sessions it leaves out straight away. Session and file titles use the full width of their column, the project link in a session is easier to tap, and the dates come first under Filter in Sessions and the Library. ([#479](https://github.com/jameswyse/fleetfrog/pull/479))
- Search and sort a project's repos, filter its usage and right-click rows for actions. ([#552](https://github.com/jameswyse/fleetfrog/pull/552))
- Show when each connected client was last used in Settings › Clients. ([#473](https://github.com/jameswyse/fleetfrog/pull/473))
- Show the machine uptime as soon as the header appears. ([#450](https://github.com/jameswyse/fleetfrog/pull/450))
- Fleet, Library, Sessions and Usage open and reconnect faster on large fleets. They download repository counts without the details of every working copy. ([#442](https://github.com/jameswyse/fleetfrog/pull/442))
- Usage shows the sort order even when the column is hidden. Your report filters stay in place when you return from a session or delete it. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Check when FleetFrog last read your plan limits. While it retries a failed reading, it holds back forecasts and warnings. ([#538](https://github.com/jameswyse/fleetfrog/pull/538))
- Remove repeated hints and calculation notes from dashboard reports, settings and dialogs. ([#566](https://github.com/jameswyse/fleetfrog/pull/566))
- Stop before using the pairing code if the installer download fails or the Linux user has no systemd session. ([#396](https://github.com/jameswyse/fleetfrog/pull/396))
- In Local work, see recent edits and stashes first. Linked worktrees show the same stashes. Update the agent to get the new order. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- Open a repo on one machine to see its folders alongside the changes, branches, stashes and pull requests for the selected folder. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Right-click a machine, project, repository, session, Library item or group in the main lists for its actions, or hold it on a touchscreen. Drag machines and projects between groups, Library items between projects and folders, and group headings into another order.
- Show a notification when something you asked for fails after you leave its page or close its menu or dialog. ([#505](https://github.com/jameswyse/fleetfrog/pull/505))
- Before discarding changes, FleetFrog rechecks the repo, branch, commit and, when available, the full list of changed files. When switching branches, preview files that would be replaced and see which changes Git kept. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find sessions from one checkout by machine, folder and repo in the dashboard, CLI and MCP. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Search session collection settings by machine name or hostname. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Keep loading pages with more than six dashboard windows visible at once over plain HTTP. Project updates now arrive over the WebSocket that each page already has open. ([#377](https://github.com/jameswyse/fleetfrog/pull/377))
- Tell agents that FleetFrog can also manage your machines, repos and settings. Copy the instructions again in Settings › Clients. ([#576](https://github.com/jameswyse/fleetfrog/pull/576))
- Run `fleetfrog ssh <machine>` to connect using your OpenSSH settings. FleetFrog uses the machine's configured SSH name or falls back to its hostname. See both with `fleetfrog machines show <name>`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Use **Repos › Clean up** to compare folder sizes, files you can rebuild and Git status across machines. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Trim Fleet and Repos instructions and explain what to do when a machine stops responding. ([#546](https://github.com/jameswyse/fleetfrog/pull/546))
- Create, edit and preview groups in **View › Groups** in Fleet, Projects and Repos. Review your changes together before saving them. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Review and pull all clean working trees of a repo on one machine. See which folders will be skipped and why. In a script, use `--revision` with `fleetfrog actions run pull` to pull only what you reviewed. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Keep edits to different OpenID Connect settings and repository folders when admins save at the same time. Save a project's name, icon and group in one request. ([#463](https://github.com/jameswyse/fleetfrog/pull/463))
- The owner's audit log records items FleetFrog automatically deletes from the Library trash. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Read YAML front matter as a table in Library Markdown previews. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Start editing a Library file near the passage you were reading and search your draft with **Find**. FleetFrog lets you know if another file in the item changes while you edit. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Show long names in full on a project's page and in Users. ([#405](https://github.com/jameswyse/fleetfrog/pull/405))
- Compare Node.js, pnpm, Git and Docker versions across machines alongside coding agent versions. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- See which skills agents load, how much text they add and when agents read them again in Insights. ([#543](https://github.com/jameswyse/fleetfrog/pull/543))
- Fleet groups Boat CI runners in one expandable row and shows Fly.io Sprite limits. Compact rows show CPU and memory capacity when usage is unavailable. Fleet now says when a connected provider returns no machines. ([#504](https://github.com/jameswyse/fleetfrog/pull/504))
- Forms explain why a name can't be blank and tell screen reader users when an interval is too short. ([#413](https://github.com/jameswyse/fleetfrog/pull/413))
- Fleet and Projects remember which sidebar groups you collapsed in this browser. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- Show a T3 Code thread that changed provider as one row in Sessions, and place more of the sessions that Codex starts beneath the one that started them. ([#518](https://github.com/jameswyse/fleetfrog/pull/518))
- Leave an admin page to dismiss the message that only admins can open it. ([#528](https://github.com/jameswyse/fleetfrog/pull/528))
- Compare agent activity with the previous period in Insights, then open a report on turns and models, tools or skills. ([#549](https://github.com/jameswyse/fleetfrog/pull/549))
- Make the lists for choosing machines, projects and repositories look and search the same way. ([#468](https://github.com/jameswyse/fleetfrog/pull/468))
- Find the original session ID in a session's options when the coding agent provides one. ([#471](https://github.com/jameswyse/fleetfrog/pull/471))
- Preview changes to a view before saving them. Choose smaller Library tiles and hide or reorder machines in the Repos grid. ([#589](https://github.com/jameswyse/fleetfrog/pull/589))
- Open a machine's Overview to see recent actions and coding sessions alongside its projects and usage. ([#620](https://github.com/jameswyse/fleetfrog/pull/620))
- Keep the buttons that step between your prompts in reach on a phone. ([#409](https://github.com/jameswyse/fleetfrog/pull/409))
- Show Library pictures whole, without enlarging photos past their own size, and show each machine's icon in the Library's Machine column. ([#516](https://github.com/jameswyse/fleetfrog/pull/516))
- Preview where a repo will move when its folder is a symbolic link. Git repair instructions include the worktree path when known. FleetFrog checks for commits and paused Git operations before removing a worktree. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Keep the navigation menu visible when sign-out fails. ([#534](https://github.com/jameswyse/fleetfrog/pull/534))
- Usage opens with the period, grouping, order and cost or tokens you last chose, and a machine's charts with their last metric and period, on every device you sign in from. ([#517](https://github.com/jameswyse/fleetfrog/pull/517))
- See which open problems people and agents report most often across the projects you can read. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Link a newly enabled sign-in provider from **Profile** without reloading the dashboard. ([#525](https://github.com/jameswyse/fleetfrog/pull/525))
- Choosing a type in the Library shows matching items straight away. ([#464](https://github.com/jameswyse/fleetfrog/pull/464))
- See how many coding agent processes are running under the same user account as FleetFrog on each machine, including Grok Build on Linux. The count includes idle processes and doesn't trigger alerts. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Put columns in the order you want by dragging them in **View** on Fleet, Projects, Library, Sessions and Usage. ([#529](https://github.com/jameswyse/fleetfrog/pull/529))
- FleetFrog measures disk use daily when the machine is plugged in and idle. The dashboard tells you when the agent needs an update to measure disk use. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- You can leave your name out when you get back into your account with a set-up code. If no account has the email address you enter, the form says so and you can use the same code again. ([#528](https://github.com/jameswyse/fleetfrog/pull/528))
- Keep showing pull requests after a GitHub repo changes its name. In Settings, see which copies still use the old name and copy the command to update each one. ([#570](https://github.com/jameswyse/fleetfrog/pull/570))
- Put repositories before machines in the audit log's filters, so a large fleet doesn't bury them. ([#405](https://github.com/jameswyse/fleetfrog/pull/405))
- Show every repository again from an empty search in Repos. ([#405](https://github.com/jameswyse/fleetfrog/pull/405))
- Close a checkout to return keyboard focus to the row you opened in Local work or Pull requests. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Keep Projects and Archive rows still while their dates and costs load. ([#413](https://github.com/jameswyse/fleetfrog/pull/413))
- When your session ends, the dashboard asks you to sign in again and then returns you to the page you were on, instead of saying that you don't have access. ([#525](https://github.com/jameswyse/fleetfrog/pull/525))
- The browser tab shows the title of the session you open. ([#444](https://github.com/jameswyse/fleetfrog/pull/444))
- The audit log now shows when you move a session to another project. ([#420](https://github.com/jameswyse/fleetfrog/pull/420))
- When Sessions can't load, it has a **Try again** button. ([#528](https://github.com/jameswyse/fleetfrog/pull/528))
- The Library keeps your search until you clear it or reload the page, and a session you open from a Library item links back to the Library. In a project, both take you back to its Library tab. ([#474](https://github.com/jameswyse/fleetfrog/pull/474))
- Keep the loading indicator steady when opening a project or Library item directly. ([#445](https://github.com/jameswyse/fleetfrog/pull/445))
- Going back restores your custom dates. Keep keyboard focus when you open Timeline, tell replies apart and see full folder paths when cloning a repo. ([#553](https://github.com/jameswyse/fleetfrog/pull/553))
- Hold Alt and drag to select text in a repo name or group heading without opening the repo or collapsing the group. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Choose **Apply** to use a custom date range. FleetFrog checks that the end date comes after or on the start date. ([#539](https://github.com/jameswyse/fleetfrog/pull/539))
- Disk measurements resume when a machine reconnects. You can cancel one while it's offline. Screen readers identify the machine for each warning in Fleet. ([#590](https://github.com/jameswyse/fleetfrog/pull/590))
- Choose Fahrenheit for machine temperatures and see GPU use on Macs and supported Linux machines. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Retry a failed save without retyping scanning intervals. Select new projects in Clients without reloading the page. ([#456](https://github.com/jameswyse/fleetfrog/pull/456))
- Show new sessions automatically without moving rows as you read. Remove the extra total above lists. ([#568](https://github.com/jameswyse/fleetfrog/pull/568))
- Match Trash and Archive to the other pages, with fewer words. ([#386](https://github.com/jameswyse/fleetfrog/pull/386))
- Announce to screen readers when a sandbox provider stops answering. ([#413](https://github.com/jameswyse/fleetfrog/pull/413))
- See the tool refusal rate in Insights. For calls that timed out, Sessions and `fleetfrog insights failures` show how long the call ran when the log includes a duration. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Right-click a machine, project or group in the sidebar for its actions. On a touchscreen, press and hold. Drag a machine to move it to another group. ([#530](https://github.com/jameswyse/fleetfrog/pull/530))
- Show why a machine needs attention in Fleet and leave Git activity out of the filter. Show Git counts without warning colours in Fleet and Projects. ([#587](https://github.com/jameswyse/fleetfrog/pull/587))
- Trim empty states and timeline hints, and spell out what deleting a project removes. ([#548](https://github.com/jameswyse/fleetfrog/pull/548))
- Keep session columns aligned and stop project rows jumping as repository details load. ([#520](https://github.com/jameswyse/fleetfrog/pull/520))
- Load the dashboard again when its styles or scripts fail to arrive. ([#413](https://github.com/jameswyse/fleetfrog/pull/413))
- Show how much of each plan is left, whether it will last and when limits reset. ([#565](https://github.com/jameswyse/fleetfrog/pull/565))
- Show admins this month's GitHub Actions cost in Fleet when the token can read billing. ([#555](https://github.com/jameswyse/fleetfrog/pull/555))
- Form fields have clearer borders in light and dark themes. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Fit every coding agent's switch in **Settings › Sessions** without a long page or broken names. ([#460](https://github.com/jameswyse/fleetfrog/pull/460))
- Move to the file chooser when you save a Library item without a file, and keep an item's details still while the page loads.
- When updating the fleet, FleetFrog skips machines that already failed to install that version. Retry from the machine's settings. ([#461](https://github.com/jameswyse/fleetfrog/pull/461))
- Choosing Try again after Sessions, Library or Clients fails to load shows that the hub is being asked again, and keeps your place on the page if you use a keyboard. ([#533](https://github.com/jameswyse/fleetfrog/pull/533))
- Say on a Library item that deleting it moves it to the trash. ([#447](https://github.com/jameswyse/fleetfrog/pull/447))
- Keep uncommitted and unpushed work visible with its last reading when a checkout becomes unavailable. Reconnect the drive or check the folder permissions to refresh it. You can also forget the checkout without touching its files. ([#560](https://github.com/jameswyse/fleetfrog/pull/560))
- Keep project rows in place while loading when none of their linked repos have an active checkout. ([#522](https://github.com/jameswyse/fleetfrog/pull/522))
- Show running GitHub Actions jobs in Fleet and let admins edit per-minute runner prices. ([#558](https://github.com/jameswyse/fleetfrog/pull/558))
- Group awake CI runners and inactive cloud sandboxes in separate rows in Fleet. ([#547](https://github.com/jameswyse/fleetfrog/pull/547))

## 1.2.0

### Minor Changes

- Fleet shows whether a machine is online with a dot on its picture, and session lists show each session's providers beside its title and a picture of its machine. The **Status** and **Provider** columns are off to make room: turn them on in the **View** menu. ([#361](https://github.com/jameswyse/fleetfrog/pull/361))
- Find your way around long sessions: prompts are grouped by day, messages from other agents are folded, and the sessions a prompt started are listed under it. ([#343](https://github.com/jameswyse/fleetfrog/pull/343))
- The lists beside an open machine or project now look like the first column of Fleet and Projects, and follow the row height you chose there. The small gauges beside each machine are gone. ([#349](https://github.com/jameswyse/fleetfrog/pull/349))
- Update your agents from the header: when some are out of date, the status menu has a button that updates them. An agent older than the hub is now called "Agent out of date" everywhere. ([#328](https://github.com/jameswyse/fleetfrog/pull/328))
- Open saved web pages in the Library and in chats, with a button to read their source. Scripts are off until you enable them, and never run in chats. If your proxy has its own sign-in page, let everything under `/library-pages` through without it. ([#339](https://github.com/jameswyse/fleetfrog/pull/339))
- See pull requests from all of your GitHub organisations. **Settings › GitHub** lists each owner of your repos that the hub can't read yet, with a link that creates a token for it. If GitHub stops accepting one token, the others keep working and a notice names the owner. Your existing connection keeps working. ([#330](https://github.com/jameswyse/fleetfrog/pull/330))
- Find your way around Settings: its pages are in groups, with a search box, and your profile is among them. If the last backup failed, the list says so. Actions that are still running have moved to a tab in the audit log, and its filters to a **Filter** menu. ([#347](https://github.com/jameswyse/fleetfrog/pull/347))
- Show the other providers a session's nested sessions used, beside its own. ([#337](https://github.com/jameswyse/fleetfrog/pull/337))
- Settings pages and machine settings use the tinted headings from Fleet, show warnings and failures more clearly, and say less. Replacing the Boat key and changing the backup bucket now open from a button. ([#354](https://github.com/jameswyse/fleetfrog/pull/354))
- Project records, problems and the Library usually update within two seconds when an agent, or another of your devices, changes them. Settings › Clients updates when a client signs in or out. ([#345](https://github.com/jameswyse/fleetfrog/pull/345))
- See CPU, memory, network speed and temperature change every two seconds on Fleet and a machine's page. Figures that stop arriving are marked. Update each machine's agent to get live readings. ([#342](https://github.com/jameswyse/fleetfrog/pull/342))
- See more about your Boat sandboxes on Fleet. **Cloud sandboxes** is now a group like your machine groups, with each sandbox's CPU, memory and disk use, when it stops, and what it costs. Sandboxes that ended in the last 24 hours stay listed, with how long they ran and the most CPU and memory they used. Filter to the group, or move it among your own groups in **Manage groups**. ([#341](https://github.com/jameswyse/fleetfrog/pull/341))
- Ignore a GitHub organisation you don't want to connect in Settings › GitHub, so FleetFrog stops asking for a token for it. ([#363](https://github.com/jameswyse/fleetfrog/pull/363))
- A dashboard left in a background tab, or on a laptop you've closed, no longer makes your machines check Git more often or the hub keep reading GitHub. They speed up again when you come back to it. After you upgrade, reload any dashboard you left open, so that the hub can tell when you're looking at it. ([#333](https://github.com/jameswyse/fleetfrog/pull/333))
- The session lists, an open session, Usage and your limits update a few seconds after an agent does something, instead of every 30 seconds or every minute. ([#350](https://github.com/jameswyse/fleetfrog/pull/350))
- Give each group on Fleet and Projects, and each day on Sessions, a tinted heading joined to its rows. ([#336](https://github.com/jameswyse/fleetfrog/pull/336))
- New accounts start with a more useful view of each page. Fleet shows network speed and temperature and hides empty groups, Projects leaves out services, the Library shows a grid, Sessions is compact with each session's duration and working time, and Usage shows every token column. Views you've changed stay as they are, and Reset view gives you the new ones. ([#369](https://github.com/jameswyse/fleetfrog/pull/369))
- See a machine's network speed and CPU temperature on its Overview, now and over the last hour, day or week. Coding agents get the latest figures too. Update each machine's agent to start collecting them. ([#332](https://github.com/jameswyse/fleetfrog/pull/332))
- Show network speed and CPU temperature on Fleet: turn on their columns in the **View** menu. ([#349](https://github.com/jameswyse/fleetfrog/pull/349))

### Patch Changes

- Use the tinted headings on Repos, the Library, Usage, and each project's and machine's page, so lists and tables stand apart from what surrounds them. ([#352](https://github.com/jameswyse/fleetfrog/pull/352))
- Name the GitHub interval in Settings after when it applies, and stop saying a cancelled clone failed. ([#364](https://github.com/jameswyse/fleetfrog/pull/364))
- Keep the numbers beside long lists of prompts on one line. ([#335](https://github.com/jameswyse/fleetfrog/pull/335))
- Keep the controls and search boxes you reach from the keyboard clear of the header on Fleet, Projects, Sessions, Library, Usage, and a project's or machine's page. Stop Sessions scrolling sideways on a small screen with large text. ([#346](https://github.com/jameswyse/fleetfrog/pull/346))
- Stop Usage scrolling sideways on a small screen with large text. ([#357](https://github.com/jameswyse/fleetfrog/pull/357))
- Show the result of an action, such as Copy SSH command or Fetch, in the corner instead of moving the page. ([#356](https://github.com/jameswyse/fleetfrog/pull/356))
- Show a Raspberry Pi's model in Fleet instead of the name of its processor. ([#365](https://github.com/jameswyse/fleetfrog/pull/365))
- Show the result of changing a client or creating a token in the corner of Settings instead of moving the page. ([#362](https://github.com/jameswyse/fleetfrog/pull/362))
- Make your prompts easier to find in a session: each one has a tinted heading. ([#358](https://github.com/jameswyse/fleetfrog/pull/358))
- The Library list shows a result only when it's about the item's latest version, so it matches what you see when you open the item. ([#368](https://github.com/jameswyse/fleetfrog/pull/368))
- Show how many open pull requests the hub knows about in Settings › GitHub, with a link to them. ([#334](https://github.com/jameswyse/fleetfrog/pull/334))
- All the text in the dashboard now grows when you enlarge it, and every page, menu and dialog fits the screen at 200%, on phones and computers. ([#367](https://github.com/jameswyse/fleetfrog/pull/367))
- Name the root disk Root in a machine's disks, and show where each disk is mounted. ([#356](https://github.com/jameswyse/fleetfrog/pull/356))

## 1.1.0

### Minor Changes

- See which Boat.dev sandboxes are still awake in Fleet, and what they've cost this month. An admin connects Boat in **Settings › Boat** with a key that can only read sandboxes. ([#315](https://github.com/jameswyse/fleetfrog/pull/315))
- Back up to a bucket every day. Choose one on any S3-compatible storage in **Settings › Backups**, and see when the last backup finished, how big it was and why one failed. ([#304](https://github.com/jameswyse/fleetfrog/pull/304))
- See how a fetch, pull, clone or other action ended, even after you leave the page you started it from. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Tell admins at the top of every page when the last backup to a bucket failed. ([#308](https://github.com/jameswyse/fleetfrog/pull/308))
- Searching sessions is much faster with a large history, usually under two seconds. When a search would take longer, it shows what it has found and how far back it looked, and **Search older sessions** carries on. For agents, `history-sessions` and `history-search` return `searchedTo` when that happens. The first start after this update can take several minutes if you have a large history, while the hub rebuilds its search index. ([#282](https://github.com/jameswyse/fleetfrog/pull/282))
- A record's or Library item's link to its session now opens at the moment an agent saved it. On a phone, the audit log names the filters in use while they're hidden, and a machine's repos show their full paths. Setting up backups shows which time zone the hour is in. Pressing Show more for the last time in a session or a long output keeps keyboard focus there. ([#312](https://github.com/jameswyse/fleetfrog/pull/312))
- See open pull requests in Repos even when no machine has the branch or every machine is asleep. An admin connects GitHub in **Settings › GitHub** with a token that can only read pull requests. ([#311](https://github.com/jameswyse/fleetfrog/pull/311))
- Add a new version to a Library item yourself with **Add version** on the item's page. Links to the item then open your new version. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- See new versions, agent updates, nearly full disks and offline servers from the status at the top of every page. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- Choose what FleetFrog does with each machine. Turn off **Repositories** or **Agent sessions** in a machine's settings, and the machine leaves the pages, columns and lists for that feature. Its collected sessions and saved folders stay. You can also give a machine a purpose, such as Server or Storage. When you add a machine, its purpose turns the features on or off for you. ([#272](https://github.com/jameswyse/fleetfrog/pull/272))
- Add links to a machine, such as its page in Beszel or Proxmox, its router or a runbook. Add them under **Links** in the machine's settings, and open them from the top of its page. Agents see them too. ([#305](https://github.com/jameswyse/fleetfrog/pull/305))
- You can add a problem without a workaround, and agents can report one before they've found a way past it. In Projects, **Filter** now finds projects with open problems. The filter that was called **Problems** is now **Repo problems**, because it finds repositories that need attention. Update `fleetfrog-cli` along with the hub, because the earlier version can't read a project that has a problem without a workaround. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Find and read your OpenCode sessions, and count them in Usage, as with your other agents. ([#325](https://github.com/jameswyse/fleetfrog/pull/325))
- Find and read your Pi Coding Agent sessions, and count them in Usage, as with your other agents. ([#319](https://github.com/jameswyse/fleetfrog/pull/319))
- Conversation and Timeline show which tool calls failed, were denied, were cancelled or timed out, and where the agent compacted the conversation. A compaction's summary no longer counts as one of your prompts. Agents send this for existing sessions too, in the background after they update. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- **Sessions** lists the sessions that were active most recently first, so a long conversation you used today is under Today. The date filter finds every session that was under way on the dates you choose. **View** can order the list by when sessions started, show the sessions agents started as rows of their own, and add columns for how long each session lasted and how long the agent worked. ([#296](https://github.com/jameswyse/fleetfrog/pull/296))
- When a machine sends a session again, you can keep reading the earlier version until the new one has fully arrived, and links to a message still open it if it has moved. The summary Claude Code writes when it compacts a conversation no longer counts as a prompt. ([#316](https://github.com/jameswyse/fleetfrog/pull/316))
- When T3 Code has copied a conversation, the Timeline tab and `history-timeline` show what each prompt used across every copy, and the total matches Usage. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))

### Patch Changes

- Going back to Repos from Archived keeps your search and filter. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- On a phone, open filters no longer push the audit log's entries off the screen. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- **Show older** in the audit log keeps your place instead of jumping back to the newest entries. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- Reorder the main menu to Fleet, Projects, Repos, Library, Sessions, Usage and Settings. A project's tabs are now Overview, Records, Problems, Library, Resources, Repos, Sessions and Usage. ([#271](https://github.com/jameswyse/fleetfrog/pull/271))
- **Settings › Sessions** shows the dates of collected sessions on phones too. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- Compact rows in the Library show a tick next to items with a confirmed result. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Update every agent with the button at the top of Fleet. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- A deleted version in Trash opens that version, so you can check it before you restore it. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Repos and the `repos` tool no longer call a copy clean when a detached HEAD holds commits that no branch, tag or remote has. They count as commits to push. Machines report them once their agent updates. ([#291](https://github.com/jameswyse/fleetfrog/pull/291))
- Show how full each disk is on a machine's page, how much it changed in the last week and when it would fill, instead of a chart of disk use. The hub starts recording each disk when you update it, so the forecast needs four days to appear. ([#294](https://github.com/jameswyse/fleetfrog/pull/294))
- Link to the rewritten documentation from the dashboard and the hub's messages. ([#269](https://github.com/jameswyse/fleetfrog/pull/269))
- The counts in the Fleet and Projects filters follow the group and search you've chosen. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The first sessions from a new machine appear within a few seconds instead of up to 30. The empty Sessions page explains whose sessions it shows. Opening Repos or a settings page moves keyboard focus to it. ([#327](https://github.com/jameswyse/fleetfrog/pull/327))
- Choosing another machine in the Fleet sidebar keeps the chart and time range you picked, and a machine without Repos opens on its Overview. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The hub no longer sends the archive or the repos trash to the dashboards of people who aren't admins. They no longer see repos that are only in the archive in the Audit log's **Repository** filter. ([#295](https://github.com/jameswyse/fleetfrog/pull/295))
- After you close a panel in Repos, Sessions or the audit log, the browser's Back button no longer opens it again. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- On a phone, the Library's list shows an item's result, and moving through a page's tabs with the keyboard keeps the selected tab in view. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- When you open an item from a project's Library, Previous and Next step through what you searched and filtered, and going back keeps the search. The tab also shows how many items the project has. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Going back from a session to a project's **Sessions** tab keeps your search and filters. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Give each provider its own colour in icons, charts and plan limits, and widen the bars in short Usage charts. ([#294](https://github.com/jameswyse/fleetfrog/pull/294))
- Items in the Library with several files show how many they have, except websites, and a document or task list with several files looks like a stack of pages. A gallery's card also shows its version. ([#273](https://github.com/jameswyse/fleetfrog/pull/273))
- Searching sessions in the dashboard is quicker, most of all on a small server, because the hub no longer repeats the search to count what it found. A search for a common word with a project and an agent filter no longer runs out of time. ([#309](https://github.com/jameswyse/fleetfrog/pull/309))
- A Raspberry Pi shows its model, picture and processor instead of "Unknown". Other ARM boards show their model and processor too. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Stashes no longer count towards **Has changes** in Repos. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The summary of every machine beside Repos now opens on phones and other narrow screens, from **Summary** above the grid. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The Repos toolbar no longer flashes its wide layout while the page loads on a phone. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Search inside an open session, and step through every place the text appears. The count now includes each place, not each message. A search result opened in a new tab, or reloaded, keeps the matching words highlighted, and so does a link an agent gives you to something it found. A session's own page shows its whole title. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- Records, problems and Library versions link to the session that saved them more often. When an agent saves from a script and hides the reply, FleetFrog now finds the session by the text it wrote. Things saved before this update get their links too. When FleetFrog can't tell which session saved a Library item, the item now says so. ([#275](https://github.com/jameswyse/fleetfrog/pull/275))
- **Show more** in Sessions, the Library and the Repos summary moves keyboard focus to the first new row when nothing is left to show, instead of losing it. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Show which cell of the Repos grid has keyboard focus, sort Usage by its extra columns on a phone, and dim the sessions an earlier search found until the next one answers. ([#323](https://github.com/jameswyse/fleetfrog/pull/323))
- Closing a repo you opened from the Repos summary returns keyboard focus to the row you opened. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Turning on Tailscale sign-in links your Tailscale login to the account you're using, and shows you the login first. Signing in through Tailscale no longer joins an account that's linked to a sign-in provider. It says to sign in the way you did before. People who already sign in through Tailscale see no change. ([#300](https://github.com/jameswyse/fleetfrog/pull/300))
- Settings says when OpenID Connect is set up but turned off. ([#292](https://github.com/jameswyse/fleetfrog/pull/292))
- Choose any dates in Usage's **Time range**. A range longer than about four months is charted by month. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- On a phone, Usage's table shows the extra columns under each row, so nothing covers the numbers. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- In Usage, a session that cost more over its whole life than in the chosen dates shows both amounts. `history-usage` returns the whole cost as `wholeCost`. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- DeepSeek and Grok Build sessions that T3 Code started now sit beneath the session that started them, with a title from their task. Conversation shows the task without **Show more**. ([#290](https://github.com/jameswyse/fleetfrog/pull/290))

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

### Minor Changes

- The audit log in Settings replaces Activity. It records repo actions and changes to projects, machines, clients, accounts and settings for a year. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- **Fleet** is now the first page. It shows which machines are online and how busy and full they are. Each machine has a page of its own with its hardware, charts, repos, cost and settings. You can group machines and choose their icons. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Keep the files your agents finish, such as reports, images and 3D models, in the Library. It keeps every version, links each item to its project and session, and holds deleted items for 30 days. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Bring a project's repos, folders, services and sessions together, whichever machine or tool the work happened on. Its page shows its repos on each machine, the decisions and results that still apply, open problems, recent sessions and usage. You and your agents can both add to it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- **Repos** shows repository names, host icons and open pull requests, and a repo you select opens beside the grid. Deleted checkouts, branches and stashes are on the same Trash page as deleted Library items. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Find and read your Codex, Claude Code, DeepSeek Harness and Grok Build sessions from every machine. Search their messages and tool calls, and see where a session's time and cost went and which session started which. The agent hides the credentials it recognises before a session leaves the machine. Collection is on by default. To keep a machine's sessions on it, run `fleetfrog deny sessions` there before you pair it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- FleetFrog no longer finds folders or active threads through T3 Code. Add those folders in the machine's settings. Before you archive a checkout, check that no agent is working in it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- See what your agents' work would cost at API list prices by project, machine, model, agent or day, and how much of each Claude, Codex and Grok Build plan you've used. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

## 0.11.4

### Patch Changes

- Build with pnpm 12.24.0 and refresh runtime dependencies and build tooling. ([#48](https://github.com/jameswyse/fleetfrog/pull/48))

## 0.11.3

### Patch Changes

- Run on Node.js 26.13.1 and refresh runtime dependencies and build tooling. ([#40](https://github.com/jameswyse/fleetfrog/pull/40))
- Expect T3 Code's database schema at migration 98. ([#45](https://github.com/jameswyse/fleetfrog/pull/45))

## 0.11.2

### Patch Changes

- Run on Node.js 26.13.0 and refresh runtime dependencies and build tooling. ([#39](https://github.com/jameswyse/fleetfrog/pull/39))

## 0.11.1

### Patch Changes

- 0f19658: Show the hub's version at the bottom of the account and Preferences menus, linking to its release notes.

## 0.11.0

### Minor Changes

- fff1d3b: Show a repository's working trees on a machine as one outline: each worktree sits under its clone with its branch, changes and T3 Code thread, and opening one shows its actions, upstream, pull request, last commit, folder and changed files in one sectioned card, which closes again with a second click. Merged worktrees gather in a Finished group with a Clean up action that removes them and their branches together, and a Switch branch menu replaces the per-branch buttons. T3 Code threads move to their own tab as cards like T3 Code's sidebar, and repository details move to an About tab.

### Patch Changes

- 997349c: Show a checkout's finished action in the Projects side panel only for five minutes, so an old result no longer sits beside its current state. Older results stay in Activity.
- 02d7009: Explain how to bring stashed changes back wherever FleetFrog stashes them: which branch to check out where, how to find FleetFrog's stash, and the `git stash pop --index` command that restores it. The Stashes list it pointed to before can only drop stashes.
- 2032ee2: Stop flagging a branch whose upstream was deleted once it has merged, in the grid and the Out of sync filter. The grid now marks a deleted upstream with no merge in amber rather than red, and flags a Git operation in progress.
- 855509c: Close only the open menu when you press Escape in the Projects side panel, so a second Escape closes the panel.
- c7033e5: Expect T3 Code's database schema at migration 69.

## 0.10.3

No changes in this release.

## 0.10.2

No changes in this release.

## 0.10.1

### Patch Changes

- 25ee5df: Refresh runtime dependencies, build tooling and the Rust toolchain.
- 25ee5df: Submit the sign-in and password change forms by POST, so a password can't end up in the address bar if the page hasn't finished loading.

## 0.10.0

### Minor Changes

- ce758cf: Add a Cleanup settings page listing branches that Tidy branches never offers to delete. It starts with master, main, develop, dev, staging, uat, pre-prod and prod.

### Patch Changes

- b73536a: Expect T3 Code's database schema at migration 62.

## 0.9.0

### Minor Changes

- 91e0ee6: Show when a newer T3 Code release is available on each machine, and update T3 Code from the dashboard, including its desktop app.

### Patch Changes

- 2242b40: Expect T3 Code's database schema at migration 61.
- bdb3d04: Show when agents have an update available: an amber dot on the Settings tab, and an icon next to Fleet and each outdated machine in the Settings sidebar.

## 0.8.1

No changes in this release.

## 0.8.0

### Minor Changes

- 2ddf973: Show the disk space macOS can purge as a lighter part of each disk bar, and count it as free, as Finder does.

## 0.7.0

### Patch Changes

- 11bf0a8: Refresh runtime dependencies, build tooling, Node.js and the Rust toolchain.
- b7f6985: Expect T3 Code's database schema at migration 60. Machines on the same T3 Code schema now share one notice, and a schema mismatch shows as a neutral notice instead of a red warning, because FleetFrog usually still reads it correctly.

## 0.6.1

### Patch Changes

- 8dc54a0: Expect T3 Code's database schema at migration 58, so machines on the current T3 Code no longer show a newer-schema warning.
- 57cb148: Refresh runtime dependencies and build tooling, including fixes for vulnerable development dependencies.

## 0.6.0

### Minor Changes

- 2b0e49a: Pin repositories to the top of the Projects page, sort by name, recent commits or what needs attention, and group repositories into named groups or by owner, with fetch, pull, clone and rescan for a whole group.
- 597b8a7: Discard a checkout's uncommitted changes from its More menu, and choose to discard rather than stash changes when switching branches or removing a worktree. Discarded changes go to Cleanup → Trash, where they can be restored until the Trash is emptied. Discarding needs the cleanup tier. Group actions no longer offer Rescan.
- 3c18a69: Drag repositories onto Pinned, a group or back to their own section, and drag groups to reorder them. Choose a different folder for any repository when cloning a group. Pins, groups and other Projects layout changes now stay in step across tabs and devices instead of overwriting each other.

## 0.5.3

### Patch Changes

- 2a14fb2: Explain a failed sign-in through the provider in the dashboard's own words, and show nothing for any other text a link puts in the address. The hub's log keeps the details.
- 1632469: Send people home after sign-in when the redirect would leave the site through a path such as /.//evil.example.

## 0.5.2

### Patch Changes

- a9f6533: Fix the side panel's list of changed files, whose change badges stretched across the panel and hid the file names.

## 0.5.1

### Patch Changes

- 123eada: Show repository owners unblurred when blurring emails and usernames is on.
- 123eada: Rename the "T3 Code at work" section in the Projects overview to "T3 Code Status".

## 0.5.0

### Minor Changes

- d5c5bb8: Profile is now Profile & Settings, where you can choose a light, dark or system theme and blur email addresses and usernames from services such as GitHub while sharing your screen. Pointing at a blurred detail shows it. The hub saves these for each user, and one set for everyone while sign-in is off, so they follow you to other browsers. The account menu also offers the theme, and with sign-in off the settings are under Appearance.

## 0.4.0

### Minor Changes

- 5c76c49: Add Tailscale as a way of signing in, with a one-click Continue button on the sign-in page and a switch under Settings › Authentication.

### Patch Changes

- 680bf44: Show a lost hub connection in the top bar's status, with a short-lived bubble saying how old the page is, in place of the banner that pushed the page down. The account menu no longer disappears while the hub is unreachable.

## 0.3.1

### Patch Changes

- e61d702: Open Projects after signing in, rather than the page you signed out from.

## 0.3.0

### Minor Changes

- 85dd92d: Give each way of signing in its own switch, move OpenID Connect to its own settings page, and show the provider icon on the sign-in button.

## 0.2.0

### Minor Changes

- 45cdda0: Add sign-in provider settings, with a test sign-in that turns the provider on.
- e0311c6: Show who started each action and made each change in Activity.
- 25bb9d5: Add a sign-in page, a profile page with pictures and passwords, and Users and Authentication settings for admins.

## 0.1.1

### Patch Changes

- e26d3b3: Show which machines run an older agent than the hub in Settings › Fleet, and update them to the hub's version from there or from a machine's page.
- 2b33ebe: Offer to update an agent only when its machine's owner allows updates, and list agent updates among what each machine allows.

## 0.1.0

### Minor Changes

- 9c9a6fe: Show where T3 Code's agents are working: in grid cells, a "T3 Code at work" list in the Fleet panel and a T3 Code section for each checkout. Pull, switching branch, stashing, archiving, trashing and removing a worktree warn or ask first while an agent works there, and say when a T3 Code project opens a folder that's about to move. Worktrees name the T3 Code thread they were made for, and repositories shown under a T3 Code name show their host and path beneath it in the grid.
- 17c1b9f: Read T3 Code on each machine: show its project names and icons for repositories, and add Settings › Integrations › T3 Code with switches, what each machine's agent found, and a warning when T3 Code's database schema differs from the one FleetFrog was built for.
- 8041d44: Show T3 Code's version, whether its server is running and its coding agents' versions, updates and sign-in state for each machine, and line up the grid's project and host icons and names.

### Patch Changes

- 8dd4e47: Move Fetch all, Pull all and Rescan all into a Fleet actions menu, and stretch the Projects grid to fill the page up to 1800px.
- 61b4809: List Integrations above Fleet in the Settings menu.
- acd06d0: Stop the Pair a machine page saying a machine is paired when it's opened directly.
- ef7bba6: Show the command that installs the agent on the Pair a machine page.
- 56b2e34: Show T3 Code's icon beside it in Settings.
- 7ba6045: Centre repository icons in the Projects grid, with or without a T3 Code name.
- 43119c2: Show when a machine runs the Rust agent in its system details.
