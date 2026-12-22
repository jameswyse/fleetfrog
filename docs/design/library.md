# Library

Agreed on 23/12/2026. It answers the "Library" question in the [plan](next.md). Nothing is built yet, and the [open questions](#still-to-decide) come first.

## What you get

Agents make things worth keeping: reports, drawings, photos, recordings, printable parts and small websites. Today they stay in a folder on whichever machine made them, or disappear with a worktree. The Library keeps the ones an agent or you choose to save, so you can find and open them from anywhere.

A saved thing is an **item**. It has a title, one or more files, numbered versions and, if it belongs to one, a project. Each version records the session, agent and machine that made it.

- One link always opens the latest version. Another always opens that exact version.
- A project shows its own items.
- A [result](outcomes.md) can point to an exact version, so "this lid fits" still means revision 7 after revision 8 is saved.

## Saving an item

An agent saves with the command line or MCP. Saving to an existing item adds a version. A save that names an out-of-date version is refused, so two agents can't silently replace each other's work.

A file's contents never pass through an MCP message, because the agent would have to write them out as text. MCP returns a one-time upload address instead, and the agent sends the files there. The command line does the same without the agent seeing the address.

Each save has an ID that appears in the agent's own call, and that call is part of the session FleetFrog collects. This links an item to its session in the same way as a decision or result. An item from a machine that isn't collected has no session link and says so.

FleetFrog doesn't collect files by itself. A document that Claude Code wrote in one step is usually in the collected session already, so a "Save to Library" button there can come later.

## Where the files go

Postgres holds titles, versions, sizes, checksums and links. The files go to storage that the owner chooses.

| Storage            | For                                                 | When  |
| ------------------ | --------------------------------------------------- | ----- |
| A folder           | A Docker volume by default, or a mounted NAS        | First |
| S3-compatible (R2) | A hub in a cloud account, or anyone with S3 storage | Later |

Setup creates a separate Docker volume, so most people never choose. Alchemy's Docker volumes also accept driver options, which is how Docker mounts an NFS share. Changing those options replaces the volume, so moving a library must copy and check the files before switching.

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

| Action                     | You in the dashboard | Client that can edit | Client that can only read |
| -------------------------- | -------------------- | -------------------- | ------------------------- |
| Browse and download        | Yes                  | Yes                  | Yes                       |
| Save an item or a version  | Yes                  | Yes                  | No                        |
| Delete an item or version  | Yes                  | No                   | No                        |
| Share publicly, once built | Yes                  | No                   | No                        |

A client limited to some projects sees only their items. An item without a project is visible to you and to clients that can read every project. A link to a session follows that session's own access rules.

## Order of work

1. Storage in a folder, saving from the command line and MCP, and the Library page with documents, images, galleries, PDFs, video and 3D models. Items appear on their project's page.
2. Websites made of static files.
3. S3-compatible storage, starting with R2.
4. Public links, on their own address, with an expiry and a way to withdraw them.

Comments that an agent can read back, and saving from a session, can follow.

## Left out

- **Running web apps.** An item can link to wherever an app runs. Running it would make FleetFrog a hosting service.
- **A task manager.** A task list is a document with checkboxes.

## Still to decide

1. **Old versions.** Keep all of them until you delete one, and show how much space each item uses. Deleting old ones automatically could remove the version a result points to.
2. **Deleting.** Keep a deleted item for 30 days so you can restore it.
3. **Size limits.** Allow 2 GB a file by default, which the owner can change, and refuse a save that would leave the storage nearly full.
