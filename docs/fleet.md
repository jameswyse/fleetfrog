# Fleet

Fleet lists your computers and shows whether they're online, how busy and full they are, how many repos they hold and what their coding agents cost. Only admins can open it.

While you have Fleet or a machine's page open, CPU, memory, network speed and temperature update every two seconds. If a machine's figures stop arriving, they turn grey with a pause icon. Sorting by them uses the last minute's figures, so rows don't jump around. Agents older than the hub may update once a minute.

The icon beside a machine's network speed shows how it reaches the network: Ethernet, Wi-Fi, mobile data, a VPN, or the virtual adapter of a virtual machine or container. Hover over it to see the speed of a wired link, which is also under **System** on the machine's page. The agent reports only the type and speed, and checks them once a minute.

Choose Fahrenheit in your account preferences to change the units on Fleet and machine charts. You can chart GPU use for the last hour, day or week if macOS or the Linux driver reports it. On Linux, the agent skips GPUs that can go to sleep between tasks. With several GPUs, you see the busiest one the agent can read.

You can search and sort the list, and organise machines into groups. Press `/` to search Fleet, Projects or Sessions. Escape clears the search, then a second Escape closes it. On a phone, tap outside the search field to use Filters without clearing your search. Choose **Filters** to narrow the machine list by connection or group.

The stats at the top of Fleet cover all paired machines, even when you search, choose a group or filter the list. Point at a bar to see the machine's name and status, or click to open it. With a keyboard, Tab to the bars, use the arrow keys to move between machines and press Enter to open one. On a touch screen, tap or slide across the bars, then tap the name to open the machine.

Totals include the last known capacity of offline machines. **7 of 9** means seven of the nine included machines have reported that figure. Percentages use the readings shown for online machines, weighted by capacity. If you choose a single disk for a machine, only that disk counts towards the percentage. A dash means there's no reading.

If you track both a host and its virtual machines or containers, turn off **Include in fleet stats** in each guest's **Settings** to avoid counting its capacity twice. This changes the totals for everyone. The guest still counts under **Machines**.

Choose **Compact** in the toolbar to keep each machine's model and CPU beside its name. On a phone, turn on **View options › More details** to see the hardware, network speed, temperature, uptime, repo counts and cost. You can then change the row height and columns. Each browser remembers this switch separately for Fleet, Projects, Sessions and Usage.

Use **View options** to choose and reorder columns. **Preview** shows how the changes fit on your screen. Choose **Back to options** to keep editing, then **Apply** to save.

Use **Needs attention** to find machines with an [alert](alerts.md). Git changes don't put a machine in this list.

In the list beside an open machine, your browser remembers which groups you collapse. Opening a machine reveals its group.

Right-click a machine or group for its actions, or hold it on a touchscreen. To move a machine to another group, drag it there or choose **Move to group**. Drag a group's heading to reorder your groups.

Use **View options › Groups** to create a group or edit several groups together. To reorder them by touch, tap a group's move handle, then the handle at its new position. **Cancel** discards all your edits. Removing a group leaves its machines in the fleet.

Open a machine to see the others beside it, where the same menus and dragging work. Its **Overview** shows the latest actions and coding sessions there. Open **Audit log** or **All sessions** to see more for that machine.

Search **Logos** by name, abbreviation or category. Try `k8s` for Kubernetes, `osx` for macOS or `databases` to browse related logos. The current logo comes first when you reopen the picker.

Machine icons save as soon as you choose them. For a Fleet group, you can try several icons before you choose **Apply**. Press Escape once to return to the group and again to discard your edits. Resetting a machine icon restores automatic detection.

## Add a machine

### Add a Mac

On a Mac with Apple silicon and macOS 14 or later, use the app included with FleetFrog 2.0 and later. If your hub is older, [use the command line](#install-from-the-command-line).

1. On the Mac, open **Fleet › Add machine** in the dashboard and choose **Download** under **Mac app**.
2. Open `FleetFrog.dmg`, drag FleetFrog to Applications and open it there. If you can't update apps in the shared Applications folder, use the Applications folder in your home folder.
3. Enter the address you use to open the dashboard. Choose what to share before granting any permissions. For **AI coding agent sessions**, choose **Leave out folders** to keep chats from those folders on this Mac.
4. Check the Mac's name in your browser and choose **Add this Mac**. If it's already in Fleet, choose **Reconnect a machine**. It keeps its settings and history, and its coding sessions still go to the account shown in the browser. Return to the app to finish connecting.

If you can't open a browser on the Mac, create a pairing code in **Fleet › Add machine** on another device. Choose **Copy pairing code** and paste it into **Use a pairing code** in the app. If approval went through but the Mac lost the reply, use **Pair again** in Fleet to get a code for the same Mac.

If macOS asks for Local Network access, choose **Allow**. Only approve a plain HTTP address if something else encrypts the connection, such as Tailscale. Check each address the app asks about.

To send files, choose **Open Files** after connecting. [Link the machines](#send-files-between-machines) and choose which folders to share. Selecting file transfers during setup doesn't give access to any folders.

### Change hubs or remove the Mac app

Open FleetFrog **Settings › General** on the Mac.

- **Change hub** applies the permissions you choose for the new hub. The Mac keeps its excluded and shared folders. A different hub address turns off sending and receiving. A new machine ID means you also need to link the Mac again in **Files**. Use the saved code or a code from another linked machine. If both the address and machine ID stay the same, select file transfers to keep your existing transfer permissions.
- **Remove from this Mac** stops the agent and moves the app to the Trash. The Mac keeps its pairing and settings. The hub keeps its history. To revoke access, remove the machine in Fleet. If you reinstall, choose **Register and start**.

### Install from the command line

The agent runs on Linux (x86-64 or ARM64) and on Macs with Apple silicon and macOS 14 or later. You need curl and OpenSSH to install it, systemd on Linux and Git to manage repos. If the GitHub CLI, `gh`, is installed and signed in, FleetFrog also shows pull requests.

Pairing again from the command line keeps the machine's permissions. If dashboard management is on, admins on the new hub can change them. To prevent that, run `fleetfrog agent deny management` on the machine before pairing.

1. Choose **Add machine**. Pick what the computer is for and whether to send past and future coding sessions to the hub. Then choose **Create pairing code**.
2. Within 10 minutes, run the command it gives you on that computer. Use the account that owns your repos.

The command installs the agent in `~/.local/bin`, pairs it with your hub and starts it in the background. On a Mac, it puts the FleetFrog app in Applications and links its `fleetfrog` command in `~/.local/bin`. If the app is already there, the command keeps that copy.

On Linux, run `loginctl enable-linger` too if the agent should keep running after you log out.

### Add a computer that already has FleetFrog

If you installed `fleetfrog` for its commands, you can add the computer without a pairing code. Use the address you open the dashboard at:

```sh
fleetfrog agent pair https://hub.example.com
fleetfrog agent install
```

Your browser opens the hub. Sign in as an admin, check the computer's name and choose **Add**. To give the computer the name, settings and history of a machine that's already in Fleet, choose **Reconnect a machine** first. Its coding sessions then go to the account that already gets that machine's sessions, which may not be yours. Approve a request within 10 minutes, and only if you started it yourself on that computer.

Over SSH or on a computer with no browser, use a pairing code instead.

If the hub's address starts with `http://`, use a pairing code instead, or add `--insecure` if something else encrypts the connection, such as Tailscale.

### Add a Windows PC

Windows support is an experiment. The agent reports the PC's details, its CPU, memory and disk use and how it's connected, and nothing about repos or sessions. It needs 64-bit Windows 10 or 11.

1. In the dashboard, choose **Add machine** and create a pairing code.
2. Within 10 minutes, open PowerShell on the PC and run the Windows command. It downloads the agent and installs it.
3. Choose **Yes** when Windows asks you to approve it. Windows calls the publisher unknown because the program isn't signed for Windows. If **Smart App Control** is on, it blocks the agent for the same reason.

The agent now runs in the background and starts with the PC, before anyone signs in. You can delete `fleetfrog.exe` from your user folder.

If `fleetfrog.exe` is already on the PC, you don't need a code. In its folder, run this with the address you open the dashboard at, then [approve the PC in your browser](#add-a-computer-that-already-has-fleetfrog):

```powershell
.\fleetfrog.exe agent install https://hub.example.com
```

A frog near the clock shows how it's going. It's green when the agent is connected, red when it can't reach the hub for a few minutes, and grey with its eyes closed when the agent has stopped. Windows 11 hides new icons, so choose the arrow near the clock to find it, and drag it to the taskbar to keep it in view.

To see whether it's running and where its log is, open PowerShell and run:

```powershell
& "$env:ProgramFiles\FleetFrog\fleetfrog.exe" agent status
```

To remove it, run the same command with `uninstall` in place of `status`, then remove the machine in the dashboard.

### If it doesn't appear or stays offline

On Linux or a Mac, run `~/.local/bin/fleetfrog status` on the computer. It shows whether the agent is running and where its log is.

When you add a Mac by the hub's address, macOS may ask to let FleetFrog find devices on your local network. Choose **Allow** and pairing carries on.

If pairing fails on a Mac or the agent log says `No route to host`, macOS may have blocked access to your local network. On that Mac, open **System Settings › Privacy & Security › Local Network** and allow **FleetFrog**. If you're using SSH, check the Mac's screen for the permission request. If access is already on, check the hub address and network connection.

## A machine's page

- **Overview** has charts of CPU, memory and GPU use, network speed and CPU temperature, how full each disk is, and the machine's projects and usage. On a Linux PC with no device tree, the model comes from the computer's firmware. Many virtual machines have no temperature sensor, so theirs isn't shown. FleetFrog remembers the chart and period you choose, and uses them for every machine.
- **Repos** lists the repos on the machine.
- **Disk** breaks down the space used on the machine's main disk. It also lists the largest files and folders that the breakdown leaves out, including temporary files, and the largest working copies. The agent looks in the home folder and the system's temporary folders, and lists anything of 1 GB or more. On a Mac it skips places that macOS protects, such as Documents, Downloads, Photos and most of Library. It never names a folder whose [sessions you keep on the machine](sessions.md#keep-a-folders-sessions-on-a-machine), or anything inside it. The agent measures once a day at low priority when the machine is plugged in and other work uses less than 20% of the CPU for two readings a minute apart. If the machine gets busy or switches to battery power, the agent stops and waits to try again. You can start a measurement while the machine is online. If the machine disconnects during a measurement, the hub retries on reconnect up to twice. Choose **Stop** to cancel it even while the machine is offline. Files shared with a package cache count there, not in each copy.
- **Settings** has its name, group, icon, purpose, links, features, folders and which disk to show. Links you add there, such as the machine's page in your monitoring or a runbook, show at the top of its page. Set **SSH name** when you connect using a different hostname, an SSH alias, an IP address or `user@host`.

### Compare coding agent and developer tool versions

A machine's **Overview** lists its coding agents and their versions, and which supported ones aren't installed. Choose **Compare tool versions** there to see which machines are behind the newest version you have. The comparison includes Node.js, pnpm, Git and the Docker CLI when the agent can read their versions. It checks these tools when it connects and coding agents every 10 minutes. FleetFrog doesn't check for new releases.

### Turn off what a machine doesn't need

If a computer will never hold repos or run coding agents, such as a DNS server, turn off **Repositories** or **Agent sessions** in its settings. It then leaves those pages and lists. Nothing is deleted.

On a Mac, open **Settings › Repos** and turn off **Show repos**. To exclude folders from session sharing, open **Settings › AI coding agent sessions** and choose **Add folder** under **Folders to leave out**.

When you turn off **Show repos** on the computer, an admin can't undo it unless you let the hub [change permissions](#choose-what-the-hub-can-do). Its repos leave the dashboard, including any in the Trash. The agent stops reading them and refuses Git actions and clean-up, including emptying the Trash. Work already running may finish. From the command line, use the first command to turn Repos off and the second to turn it back on.

```sh
fleetfrog agent deny repositories
fleetfrog agent allow repositories
```

### See FleetFrog in a Mac's menu bar

The Mac app puts a frog in the menu bar. Click it to see whether the Mac is connected, what its agent is doing, its CPU, memory and disk, and how much of your [plan limits](limits.md) is left. The frog hops while the agent works on repos, measures disk use or updates itself, and turns red when it can't reach the hub.

Open **Settings…** from the frog menu and choose **Quit FleetFrog** in **General** to take this Mac offline. Open FleetFrog to reconnect. If **Start at login** is on, FleetFrog also reconnects the next time you log in.

Each limit shows how much is left and when it resets. The mark on its bar shows how much would be left at a steady pace. If you're using it faster than that, the bar stops short of the mark and the percentage turns amber. It turns red at 10% or less. Hover over a limit to see whether it will run out early and exactly when it resets.

FleetFrog checks your limits when you open the menu. Click **Refresh** to check again, up to once a minute.

You can also keep a provider's limit in the menu bar. Open **Settings…** and tick the provider under **Limits in menu bar**. It appears to the right of the frog and shows how much of its main weekly limit is left, or the lower one if you have two accounts. Hold Command and drag it to move it. Click it to see every limit and whether each will run out early. A line under the number means 10% or less is left, and dots mean the reading is old.

Admins also see their fleet's [alerts](alerts.md) in the menu. The frog turns yellow when a new one starts, until you open the menu. Choose an alert to open it on the dashboard.

To get a notification when an alert starts, turn on **Alert notifications** in the menu's **Settings…** and allow it when macOS asks. Click a notification to open its alert. It goes away once the alert ends or someone dismisses it.

**Limit reset notifications** tell you when one of your plan limits resets, on time or early. If you have several accounts with a provider, the notification uses the same account number as the menu. Notifications leave out limits shorter than a day. Each Mac has its own switches.

To hide the frog, turn off **Menu bar** in the Mac's settings on the dashboard, or **Show in menu bar** in the menu's own **Settings…**, where you can also switch to a mono icon. On the Mac itself, you can run:

```sh
fleetfrog agent menu-bar hide
fleetfrog agent menu-bar show
```

The menu shows the limits of the person who paired the Mac, from all their machines, and the fleet's alerts if they're an admin. If other people use that Mac's account, turn off **Agent sessions** for it to leave both out.

### Choose which disk Fleet shows

Fleet adds a machine's disks together. To show the fullest disk or a particular one instead, change **Disk use** in the machine's settings.

On a Mac, Fleet includes writable local drives mounted under `/Volumes`. It skips disk images and APFS containers used for Time Machine. Other volumes that share an APFS container count once.

On Linux, the agent runs as your user. If `lvs` needs root access, Fleet shows mounted filesystems. If your user can read active LVM thin pools, Overview counts each pool once. Fleet checks the filesystem that holds your home folder separately, so it can warn when that filesystem fills up even if the pool has room.

### Choose where it looks for repos

If you pair with Repos off, add your folders under **Repository folders** in the machine's settings after you turn Repos on.

When you first pair with Repos on, the agent looks for `~/code`, `~/src`, `~/dev` and `~/Projects`. If `~/Projects` is missing, it looks for `~/projects` instead. It searches those folders up to five levels deep. Add any others, including folders you create later, under **Repository folders** in the machine's settings.

To archive repos you're finished with, set an **Archive folder** there too.

## See Docker containers

Run `fleetfrog agent allow containers` on each machine you want to include. The agent needs access to the local Docker socket. On a Mac it can use Docker Desktop or OrbStack. Remote Docker contexts are skipped.

Admins can open **Containers** to see Compose projects on machines reporting now. On desktop, hiding **Summary** gives the list more room. The browser remembers this choice across Docker resource tabs, separately from the Repos grid. Select an offline machine in **Summary** to see its last reading. To find unhealthy containers or those with updates available, open **Filters** on the **Containers** tab. The agent checks every five minutes and checks container state every 30 seconds while the page is visible. It sends names, image tags and sizes, published ports, status, timestamps and links between resources. It uses Compose labels to identify projects, services, one-off jobs and dependencies.

To let admins read logs and start, stop and restart containers, also run `fleetfrog agent allow container-control` on that machine. A project action applies only to that machine. Restart applies only to running containers. Project actions skip one-off jobs created with `docker compose run`. FleetFrog protects its own services and refuses containers Docker would delete when they stop.

With collection and control enabled, Docker checks daily for updates with the registry each image was pulled from. Automatic checks are spread through the day because Docker Hub counts them as pulls. You can also check a machine from any container's details. A manual check reuses results less than ten minutes old. Checks never pull images or restart containers. FleetFrog skips local builds, images pinned by digest and tags whose origin Docker can't confirm. It can't check images that require registry sign-in.

With control you can also update a Compose service that has one running container. FleetFrog uses Docker's current settings and leaves the Compose file alone. Review pulls the image without stopping the service. Docker can't tell whether you set a value that matches an image default. Check the listed settings before updating, because they will follow the new defaults.

If Compose copies configuration files or secrets into the container, update the service with Compose. FleetFrog asks you to confirm the loss of files that predate the last start or that it cannot check. It also lists up to ten files written since startup outside mounts and temporary folders. If a new upload arrives before the service stops, review the update again. Writing more to an existing log does not require another review.

Back up the service's data first. The replacement uses the same mounts. Files stored only in the container disappear when Docker removes it. If the update stops before the new version starts, FleetFrog can bring back the previous version. Once the new version might have written to shared data, FleetFrog keeps both containers stopped if startup fails. Check the data and any database migrations before restoring the previous version. Restoring the container won't undo those writes. If FleetFrog moved the image tag and it still points to the failed version, restoring also puts the tag back on the original image.

If FleetFrog loses contact with the machine during an action, Docker may still finish it. Check the containers before trying again.

Logs can contain secrets. FleetFrog asks Docker for up to 500 lines at a time and limits each reply to 256 KiB. The dashboard follows new output while the logs are visible. If a machine disconnects, the page keeps the lines you were reading and resumes live output when it reconnects. Paused logs stay paused. Busy containers can skip lines between reads. The hub records who opened the logs and which container they chose once an hour for each person or client. It never saves the output of a log request. What an agent reads is saved in its session, like its other output.

To let admins delete stopped containers and unused Docker resources, run `fleetfrog agent allow container-cleanup` on the machine. This is separate from control.

Open **Containers** and choose **Clean up**. To work on just one machine, select it in **Summary** first. Searching the list doesn't limit clean-up. Removing a container deletes files in its writable layer and keeps its mounts. Unused bridge networks start selected. Check for custom network settings you need to keep. Stopped containers and volumes start unselected. FleetFrog leaves them out if it can't check their size or identify the last time the container stopped. Deleting a volume permanently erases its data. These deletions skip the Trash.

Docker counts shared layers once in the total for all images on a machine. A filtered list or an older agent may only have individual image sizes. Their sum is an upper bound. Clean-up selects an image by default only when Docker reports a registry source. Check that you can still pull it before deleting it. Clean-up skips images with multiple tags and resources needed to recover a service. It only removes items you reviewed, so removing a stopped container can leave its image available for a later clean-up.

Agents can use `containers-list` and `containers-cleanup` with separate clean-up access. Each request covers one kind on one machine and needs your approval. Request one volume at a time.

Run `fleetfrog agent deny container-cleanup` to turn off deletion and `fleetfrog agent deny container-control` to turn off control, logs and image checks. Run `fleetfrog agent deny containers` to stop collection. The hub clears the inventory when the agent reports the change.

## See cloud sandboxes

Fleet can show your sandboxes from [Boat](https://boat.dev), your VMs from [exe.dev](https://exe.dev) and your [Fly.io Sprites](https://docs.fly.io/sprites) in a **Cloud sandboxes** group. Connect Boat in **Settings › Boat**, with a key that has only the `sandbox.read` action. Connect the others in **Settings › exe.dev** and **Settings › Fly.io**, each with a read-only token made by the command on that page.

You can find Boat sandboxes by searching for the person who created them. Hover over the creator to see the API key name when Boat supplies one.

Fleet puts awake CI runners and inactive sandboxes in separate rows and keeps ended Boat sandboxes for 24 hours.

exe.dev updates its CPU, memory and disk readings about every 10 minutes. If Fleet shows no VMs, compare `ssh exe.dev ls` with the VMs the token can see. A token made with `--tag` can only see VMs with that tag.

A Sprite normally sleeps when nothing is using it, and shows as **Asleep**. FleetFrog never wakes one. The CPU, memory and disk figures are the Sprite's limits. When Fly.io reports a Sprite's estimated cost for the current UTC month, Fleet shows it in US dollars. Estimates use list prices before credits and exclude cold storage and outbound traffic.

Reorder this group with your own in **View options › Groups**.

FleetFrog only looks. It never starts, stops or changes a sandbox. Only admins see them, and Boat's costs are at list price, before anything your plan includes.

With [Actions access](repos.md#show-pull-requests-from-github), admins can follow running jobs in **CI runners**. Fleet checks recently pushed repos and repos with active runs first. It checks other repos in turn, so it can miss short scheduled or manually started jobs. Add a custom runner label and its price in **Settings › Prices** to include jobs outside GitHub's default runner group. Fleet counts Boat runners once.

## Watch your Tailscale network

A machine drops off your Tailscale network when its key expires, after 180 days by default. Connect Tailscale in **Settings › Tailscale** and admins get an [alert](alerts.md) 14 days before. To renew a key, run `tailscale up --force-reauth` on the machine, or [turn off its key expiry](https://tailscale.com/docs/features/access-control/key-expiry) on Tailscale. The command can drop the machine's connection, so don't run it over Tailscale unless you have another way in.

You need an OAuth credential with only **Read** for **Core**, under **Devices**, so FleetFrog can look but not change anything. An Owner, Admin or IT admin of the network can create one.

Each machine's page then shows its Tailscale address, name and version. The settings page lists the Linux and macOS devices that aren't in FleetFrog, so you can add or ignore them. Only admins see any of this.

FleetFrog recognises a machine by the device its agent reports, not by name, so update the machine's agent first. If a machine leaves your network, remove its device on Tailscale too.

## Send files between machines

Update the agent on both machines. Choose a dedicated folder that contains only files you're happy to send. In this example, the first machine shares an existing Builds folder and can receive files too.

```sh
fleetfrog agent files --send ~/Builds --receive
```

The first machine you link prints a linking code. On each other machine run the command below and paste the code at the prompt. Add `--send ~/Builds` if that machine should also send files. Keep the code out of chats and shell history.

```sh
fleetfrog agent files --join --receive
```

To link another machine later, run `fleetfrog agent files --code` on any linked machine to see the code again. Machines linked with version 1.6 or earlier didn't save it. If none of yours has it, run `fleetfrog agent files --new` on one and link the others again with the new code.

To unlink a machine, run `fleetfrog agent files --unlink` on it. It stops sharing its transfer folders. The others stay linked to each other, and the code still works.

Run `fleetfrog agent files` without options to list the folders you've allowed.

Receiving creates **FleetFrog Inbox** in your home folder. Give a different existing folder after `--receive` to use it instead. Only allow folders where you trust the other machines to put files. Avoid folders where programs run files automatically.

Sign in as an administrator, open **Fleet**, choose the sending machine and select **Files**. You can send files and folders or approve a client's replacements. Replacing a file is permanent. A review lasts ten minutes. [The CLI](cli.md#send-files) and [MCP](mcp.md#send-files) can also start transfers.

- You can send up to 20,000 files and folders at once, with up to 2 MiB of path names. A folder must contain files. Empty folders are omitted.
- Folders include dotfiles such as `.env`, files Git ignores and files with any extension. FleetFrog skips `.git`, recognised build folders such as `node_modules`, symbolic links and hard links. Git metadata and build folders don't count towards the limit. To send a build, copy its output to the Inbox or send an archive.
- Check the review for the first 100 omitted paths and reasons. Missing links can break an app. Selecting an excluded item directly or encountering an unreadable file stops the transfer.
- Files retain their modification time and whether they're executable. Only the receiving account gets access to new files.
- If the connection drops when you select **Send**, the dashboard checks whether the transfer started. If the review returns, select **Send** again.
- If the connection drops during a transfer, the agents retry from the start of the unfinished file. Completed files stay in place if you cancel. If a machine stays asleep or the transfer stops, review and send the remaining files again.

To add another allowed folder or withdraw access, run these commands on the machine itself. Removing a folder leaves it shared if a parent folder still allows the same direction. The command tells you which parent to remove. Omit the path after `deny` to turn off that direction for every folder.

```sh
fleetfrog agent allow send ~/Exports
fleetfrog agent allow receive ~/Incoming
fleetfrog agent deny send ~/Exports
fleetfrog agent deny receive
```

### Who can read the files

The agents use mutual TLS 1.3 for end-to-end encryption. When you link a machine, it makes its own key and uses the linking code to sign a certificate for its FleetFrog machine ID. It keeps the key, the certificate and the code in a file only your account can read. It never sends that file to the hub. It does send a fingerprint of the public key the code makes, which is how the hub knows which machines are linked, and nobody can work out the code from it. It also removes linking codes from the coding agent sessions it collects. Both agents check that the other's certificate was signed with the same code and names the expected machine.

Transfers use hybrid X25519 and ML-KEM-768 key exchange, so someone who records one now can't decrypt it later with a quantum computer. New linking codes and the certificates they sign use ML-DSA-65. A code from version 1.6 or earlier still uses Ed25519, including for machines you link with it now, until you create a new code.

The hub relays encrypted data in memory. It sees machine names, paths, file sizes, times and progress. Activity records identify the sender and destination, the first eight file names, total file and replacement counts and the size. A compromised hub can lie about approvals, order transfers and replacements within the allowed folders, misdirect a transfer to another linked machine or interrupt it. The hub assigns machine IDs at pairing. It can't decrypt a transfer by itself, but it could send files to a linked machine an attacker controls.

Anyone with the code, including someone controlling a linked machine, can impersonate any of them. Unlinking a machine doesn't cancel its copy of the code. If a machine is lost or sold, first remove it in **Fleet**. Then, or if someone else sees the code, run `fleetfrog agent files --new` on a machine you trust and link the others again with the new code. Existing folder permissions stay in place.

## Show folders in the Library

To let the hub read a folder's files, choose the folder on the machine. It covers every folder inside it, so one parent folder is usually enough.

```sh
fleetfrog agent allow library-folders ~/Documents
```

Hub admins and their agents can then browse, open and copy those files. Nothing on the machine changes. FleetFrog leaves out names that start with a dot, key and credential files, recognised build folders such as `node_modules`, symbolic links, folders on another disk and folders you've [left out of session collection](sessions.md). You can't choose your whole home folder.

To stop showing a folder, run `fleetfrog agent deny library-folders ~/Documents`. Leave out the folder to turn the permission off and keep the list.

If the machine [allows management](#choose-what-the-hub-can-do), admins can also choose folders inside your home folder from **Settings › Agents**, and remove any folder.

## Choose what the hub can do

You decide what the hub can ask each computer's agent to do. The three container permissions, both file transfer permissions, syncing projects to T3 Code, installing skills and showing folders in the Library are off by default. **Clean up repos and package caches** is on by default.

| Permission                                | In commands         | What it allows                                                                                                                                                                                             |
| ----------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Show repos**                            | `repositories`      | Report Git repos and their status, and the names and sizes of large files and folders. `git` and `cleanup` need it.                                                                                        |
| **Perform Git actions**                   | `git`               | Fetch, pull, clone, switch branches and stash changes                                                                                                                                                      |
| **Clean up repos and package caches**     | `cleanup`           | Archive repos, delete repos, branches, stashes and worktrees, clear build files and package caches, discard changes and empty the Trash. Removed worktrees, build files and package caches skip the Trash. |
| **Let the hub update FleetFrog**          | `update`            | Install signed updates and restart the agent                                                                                                                                                               |
| **Share AI coding sessions**              | `sessions`          | Send coding agent sessions, their T3 Code titles, tool versions and [plan limits](limits.md) to the hub                                                                                                    |
| **Show containers**                       | `containers`        | Report container names, images, ports and status                                                                                                                                                           |
| **Control containers**                    | `container-control` | Read logs, start, stop or restart containers and replace services. Requires `containers`.                                                                                                                  |
| **Clean up containers**                   | `container-cleanup` | Permanently delete stopped containers and unused images, networks and volumes. Requires `containers`.                                                                                                      |
| **Send files**                            | `send`              | Send files from the folders you choose to your other linked machines                                                                                                                                       |
| **Receive files**                         | `receive`           | Let your other linked machines write or replace files in the folders you choose                                                                                                                            |
| **Sync projects to T3 Code**              | `t3-projects`       | Create, rename, combine and archive T3 Code projects to match FleetFrog when you ask                                                                                                                       |
| **Install skills and instructions**       | `skills`            | Keep the [skills](skills.md), `AGENTS.md` and `CLAUDE.md` you publish in FleetFrog up to date on the machine. Coding agents follow them and can run the scripts inside them.                               |
| **Show folders in the Library**           | `library-folders`   | Let hub admins and their agents browse, open and copy the files in the folders you choose                                                                                                                  |
| **Manage permissions from the dashboard** | `management`        | Let hub admins change these permissions, see and edit session exclusions and remove transfer folders                                                                                                       |

Measuring and cleaning package caches require both **Show repos** and **Clean up repos and package caches**.

Pruning the pnpm store can break package links in untracked projects or projects outside the folders FleetFrog scans until you run `pnpm install` there again.

pnpm deletes entire registry metadata folders when it prunes the store. If FleetFrog finds files it doesn't recognise there, it skips pruning. Check the folder it names and move any work you keep there out of the cache before scanning again.

Management starts off. Only the computer can turn it on, during pairing, in the Mac menu bar or with `fleetfrog agent allow management`. Hub admins can turn permissions on or off, including ones that delete work or Docker volumes. They can also see and change this machine's excluded and shared folders, and choose the folders it shows in the Library. A compromised hub could turn permissions back on. To stop it, run `fleetfrog agent deny management`.

In **Settings › Agents**, a signed-in admin can change permissions, session exclusions and transfer settings on connected machines that allow management. Only the machine can add transfer folders. Turning off a transfer direction keeps the folders for next time. Removing the last folder turns that direction off.

Changes apply to new work. Work in progress can finish. Transfers check access before each file and keep completed files. If the machine is offline or its settings have changed, check the latest settings and try again. Nothing queues. The hub records changes in the audit log. Requests from CLI and MCP clients need a person's approval in both directions.

You can always change permissions on the computer itself.

```sh
fleetfrog agent deny cleanup
fleetfrog agent allow cleanup
fleetfrog status
```

The hub can never send its own commands. It can only ask for the actions above, and the agent checks each one before it runs. The agent keeps a log of them that the hub can't change:

- Linux: `$XDG_STATE_HOME/fleetfrog/actions.log`, usually `~/.local/state/fleetfrog/actions.log`
- macOS: `~/Library/Logs/FleetFrog/actions.log`

### How the agent reaches T3 Code

With **Sync projects to T3 Code** on, the agent signs in to the T3 Code server on the same machine through T3's own `t3` command. The sign-in lasts five minutes at most, and the agent ends it when it finishes. It never deletes projects, threads or files.

T3 Code's coding agents can read and change every folder in a project. The agent adds repos it has found itself, but the hub names any other folder. Leave this off if you don't trust the hub with that choice.

With T3 Connect on, `t3` gives only the server's public address. The agent then reads the local address from `server-runtime.json` in T3 Code's data folder, and checks that both addresses reach the same server before it signs in.

T3 Code can update its server before its `t3` command. The agent reads the server's version from the same file and runs that version of `t3` when it's in T3 Code's data folder.

### Limit where the agent can clone

Create `clone.json` beside `policy.json` on the machine, usually in `~/.config/fleetfrog`. For example, this allows only repos from GitHub under `~/Projects/team`.

```json
{
  "hosts": ["github.com"],
  "destinations": ["~/Projects/team"]
}
```

You can omit either list to leave that choice unrestricted. An empty list blocks all clones. The Git tier must still be allowed and the destination must be inside a [repository folder](#choose-where-it-looks-for-repos). The agent checks the path again after resolving symbolic links.

Use exact host names, without a scheme, port or repo path. With a host list, both the requested host and the host after Git rewrites the URL must be allowed. Use the final HTTPS URL because the agent disables HTTP redirects. For SSH, list the host name or alias you use in the Git URL. Use an SSH address without brackets or percent escapes.

With a host list, the agent skips Git templates and refuses to clone if Git uses `includeIf`. Both can change the remote when Git creates the destination folder.

Git LFS files and bundles advertised by the remote can still come from hosts that aren't on the list.

Only new clones use these rules. Fetch and pull for existing repos stay the same. The dashboard can't change the lists.

## Update an agent

Each agent should run the same version as the hub. When some are behind, update them all from the alerts bell in the header or the button at the top of Fleet. To update one, use its settings or, on Linux or a Mac, run `fleetfrog update` on it.

To have FleetFrog do it, turn on **Update agents** in **Settings › Automation**. After you update the hub, it waits for the agent downloads to be published, then updates the agents one machine at a time and waits for each to come back. It tries each update up to three times. If an agent doesn't come back, the others wait and FleetFrog tells you which one to check.

Before it switches to the new agent, FleetFrog checks that it runs and that the computer can reach the hub. If a check fails, the current agent stays in place. Updating the fleet skips machines with queued or running repo actions and machines that failed on this version. To retry, open the machine's settings.

Agents newer than 1.4.0 keep the previous version until the new one has stayed connected for two minutes. If the new agent crashes, the computer restarts or the agent keeps disconnecting for ten minutes, the previous version comes back. FleetFrog waits for you to retry that version, except after a restart on Windows.

## Reconnect or remove a machine

If the hub's address changed or you reinstalled the computer, open its settings and choose **Pair again**. It keeps its name, settings and history.

**Remove machine** in its settings disconnects the agent and deletes the machine's settings and performance history. Its sessions stay on the hub, and nothing on the computer is deleted. To remove the agent from the computer as well, run:

```sh
fleetfrog agent uninstall
rm ~/.local/bin/fleetfrog
```
