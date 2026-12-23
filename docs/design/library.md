# Library

Agreed on 23/12/2026. It answers the "Library" question in the [plan](next.md). The [first two steps](#order-of-work) are done.

## What you get

Agents make things worth keeping: reports, drawings, photos, recordings, printable parts and small websites. Today they stay in a folder on whichever machine made them, or disappear with a worktree. The Library keeps the ones an agent or you choose to save, so you can find and open them from anywhere.

A saved thing is an **item**. It has a title, one or more files, numbered versions and, if it belongs to one, a project. Each version records the session, agent and machine that made it.

- One link always opens the latest version. Another always opens that exact version.
- A project shows its own items.
- A [result](outcomes.md) can point to an exact version, so "this lid fits" still means revision 7 after revision 8 is saved.

## Browsing the Library

The Library page works like Repos, Projects and Sessions: one row with the type filters, search, Filter, View and Save item, then a full-width list. Each row has a small preview, the title, type, project, version, machine, number of files and when it was saved. View offers the same choices as the other pages, including compact rows, and a grid with large previews. It opens as a list the first time and remembers what you pick.

An item opens on its own page. The preview gets most of the width, with the project, session, files, results and versions beside it. There is no sidebar of other items, because a library can hold thousands and a list that long doesn't help you find one. Previous and Next step through the list you came from, in its order and with its filters. A preview can also fill the screen.

A project's page shows its latest items below its results. The Library link there opens the list filtered to that project.

## Saving an item

An agent saves with the command line or MCP. Saving to an existing item adds a version. A save that names an out-of-date version is refused, so two agents can't silently replace each other's work.

When an agent saves, the files' contents don't pass through MCP, because the agent would have to write them out as text. MCP returns a private upload address for each file instead, and the agent sends the files there. The command line does the same without the agent seeing the address.

The reply to each save holds a receipt with the item's ID and the save's ID, and that reply is part of the session FleetFrog collects. This links an item to its session in the same way as a decision or result. An item from a machine that isn't collected has no session link and says so.

FleetFrog doesn't collect files by itself. A document that Claude Code wrote in one step is usually in the collected session already, so a "Save to Library" button there can come later.

## Finding and reading items

Agents get three tools, on the command line and MCP, with the same access rules as the dashboard.

- **Search** by title, project, type, machine and date, and by the text inside Markdown, HTML and other text files. Results name the item, its latest version, the newest result that points to any version and every result the owner confirmed. A search can ask for only the items with a confirmed result, which finds the version that was tested instead of the newest one. The newest result still appears beside the confirmed ones. Text inside PDFs can follow. A search shorter than three characters looks only at titles, and text files over 1 MiB are found by title and file name.
- **Read** a version. Text comes back a page at a time and a PNG, JPEG or WebP image up to 3.75 MB comes back as an image over MCP. The command line describes an image, because it can only print text. Anything else returns its details and a download address.
- **Download** a version to a folder with the command line, with every file under its original name. This is how an agent picks up a model to edit it. MCP returns a short-lived address for the same files.

An agent that finds a project with `locate` also learns how many items it has, so it knows to look.

## Showing an item in a chat

[MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) is an open standard that lets an MCP tool show a small page beside its result. [T3 Code supports it](https://github.com/pingdotgg/t3code/blob/main/docs/user/html-renders.md) with Codex and Claude Code, on web, desktop and mobile. Other clients that support the standard should work too, so FleetFrog needs nothing written for T3 Code.

`library-show` opens one item in the chat: the document, gallery, video or a 3D model you can turn, with its title, version and a link to FleetFrog. An agent that saves something can show it straight away, and an agent asked for "the lid that fitted" can show that version. A client without the standard gets the title and link as text.

The page that the client keeps is a short script that loads a viewer from the hub at `/chat/viewer.js`. The viewer uses the same previews as the Library page, and an old chat always opens the current one. The item's files load from the hub too, so the device showing the chat must be able to reach it.

- **When the device can't reach the hub, the page says so and offers Try again.** It also tries once more by itself when the device comes back online or the chat becomes visible, such as after someone turns on a VPN. It waits 8 seconds for an answer, and it never retries on a timer. Each attempt asks for a new address, because browsers remember a script that failed to load. Safari also remembers a failed file that the script imports, and a new address for the script doesn't clear that. If the connection drops after the script arrives but before those files do, only opening the conversation again helps. The page's policy allows that one script by its hash. A client that kept the page before this change keeps the old one, which has no button.
- **A document asks for the height it needs, up to 480 pixels.** Markdown, text, code and PDFs count as documents. Everything else keeps the client's height, or 320 pixels if that is taller. The height changes once, when the document appears. A document with pictures asks for all 480 straight away, because its height isn't known until they load. An item with several files can make the page taller but never shorter. T3 Code allows 2000 pixels on a computer and 420 on a phone.
- **The bottom of a document fades while there is more to read.** The fade is a CSS scroll animation, so a browser without them shows no fade.

- **The files' address travels beside the result, in `_meta`**, where the client passes it to the page and not to the agent. It opens one version for a day, so a chat you come back to later still shows the item. The hub checks the client and the item on every request, so the address stops working as soon as someone revokes the client or moves the item to the trash. A hub restart also ends it.
- **`library-show-files` gives the page a new address.** It uses the access of the client that showed the item. Clients that support MCP Apps offer it to the page and not to the agent. In any other client, an agent that calls it can open only the files `library-download` would give it, for a day instead of an hour. Its name follows the name the client gave `library-show`, because Executor adds a prefix to both. T3 Code refuses the call once it has stopped an idle agent, so the first address matters.
- **When neither works, the viewer says so and links to the item.** A viewer that can't read an old result does the same.
- **An item's code never runs.** T3 Code gives the page a sandboxed frame with no origin and lets it load only from the hub. The viewer shows HTML as source, draws SVGs as images and never adds HTML from a Markdown file to the page. Links open through the client after a click.
- **Any site can load the viewer's own files and a download address**, because the frame has no origin to name. The viewer's files are the same for everyone, and a download address already works without signing in. Nothing else on the hub allows it.

## Where the files go

Postgres holds titles, versions, sizes, checksums and links. The files go to storage that the owner chooses.

| Storage            | For                                                 | When  |
| ------------------ | --------------------------------------------------- | ----- |
| A folder           | A Docker volume by default, or a mounted NAS        | First |
| S3-compatible (R2) | A hub in a cloud account, or anyone with S3 storage | Later |

Setup creates a separate Docker volume, so most people never choose. The [hosting guide](../hosting.md#choose-where-library-files-go) explains how to use a folder instead, such as a NAS mounted on the host. Moving a library copies the files first, and the command that switches folders refuses one that doesn't hold a copy of the current one.

Each version has its own folder holding the original files under their own names, so the files are still usable without FleetFrog.

- **Storage that isn't there.** When a NAS is offline, its mount can leave an empty folder behind. FleetFrog puts a file with the installation's ID in the storage folder and checks it before every write. Without a match, saving is refused and the Library says its files are unavailable. Titles and details still show, and the rest of FleetFrog keeps working.
- **Unfinished saves.** Files go to a temporary folder and are checked against their checksums. The version appears only once they are all in place.
- **Backups.** The hub's backup covers the database and not these files. The owner backs up the storage folder. After a restore, FleetFrog lists any version whose files are missing.

### Why not Cloudflare Artifacts

[Cloudflare Artifacts](https://developers.cloudflare.com/artifacts/) stores Git repositories for agents. It suits code and text, and its history and forks would help there. It doesn't suit the Library:

- A [file can be at most 32 MiB](https://developers.cloudflare.com/artifacts/platform/limits/), and a new repository 1 GB on a paid plan. A short screen recording can pass the first limit.
- Its [browser addresses need an authorisation header](https://developers.cloudflare.com/artifacts/api/git-protocol/), which a video or image on a page can't send.
- Outside Cloudflare it runs only in their [development simulator](https://developers.cloudflare.com/artifacts/guides/local-development/), so a home installation would need different storage anyway.

R2 takes [objects up to 5 TiB](https://developers.cloudflare.com/r2/platform/limits/), charges [nothing for downloads](https://developers.cloudflare.com/r2/pricing/) and speaks the S3 protocol, so one implementation also covers other S3-compatible storage. Alchemy can create the bucket.

This covers where the files live. Running the hub itself on Cloudflare, instead of on a machine or VM, is a separate and much larger question.

## Opening items safely

A saved website runs code that an agent wrote, perhaps after reading something hostile. It must never act as the signed-in owner.

FleetFrog serves every saved file with headers that stop the browser guessing its type and put it in a sandbox. A website opens in a sandboxed frame without access to the dashboard's cookies, storage or API. The browser won't send the owner's sign-in with the page's own images and scripts, so the frame uses an address with a short-lived token that opens only that version.

Public links need a separate address, so that a public page never shares one with the dashboard.

## Who can do what

Every account has its own private Library, including people who aren't admins. Nobody else can open its items.

| Action                     | You in the dashboard | Client that can edit | Client that can only read |
| -------------------------- | -------------------- | -------------------- | ------------------------- |
| Browse and download        | Yes                  | Yes                  | Yes                       |
| Save an item or a version  | Yes                  | Yes                  | No                        |
| Delete an item or version  | Yes                  | No                   | No                        |
| Share publicly, once built | Yes                  | No                   | No                        |

A client limited to some projects sees only their items. An item without a project is visible to you and to clients that can read every project. A link to a session follows that session's own access rules.

Deleting a project keeps its items, which then have no project. Deleting an account erases its items and their files, including anything in the trash.

## Order of work

1. Storage in a folder, and saving, searching, reading and downloading from the command line and MCP. The Library page shows documents, images, galleries, PDFs, video and 3D models, and a project's page shows its items.
2. Showing an item in a chat.
3. Websites made of static files.
4. S3-compatible storage, starting with R2.
5. Public links, on their own address, with an expiry and a way to withdraw them.

Comparing two versions side by side, comments that an agent can read back, and saving from a session can follow.

## Left out

- **Running web apps.** An item can link to wherever an app runs. Running it would make FleetFrog a hosting service.
- **A task manager.** A task list is a document with checkboxes.

## Decided

1. **FleetFrog keeps every version** until you delete one, and shows how much space each item uses. Deleting old versions automatically could remove the one a result points to.
2. **Deleted items go to the trash for 30 days**, where you can restore them.
3. **The Library opens as a list**, with a grid in View.
4. **The maximum upload size is 2 GB.** An admin can change it in **Settings › Library**. FleetFrog also refuses a save that would leave the storage nearly full.
5. **Every account gets its own private Library**, including people who aren't admins.
