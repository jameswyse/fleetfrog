# Library

The Library keeps files worth keeping, such as documents, images, videos, 3D models and small websites. They're saved on your hub, so you can open them from any computer.

Your Library is private. Other people on the same hub can't see it.

## Save something

Choose **Save item** to add files or a folder yourself, or ask an agent, such as "Save that report to the Library". Agents need to be [connected](mcp.md) and allowed to save.

If the connection drops, leave the page open. The dashboard keeps trying until it reconnects, you cancel or the save expires. For files of 8 MiB or more, the hub keeps the part it received for up to 24 hours after the last attempt. The dashboard checks that part against your file before continuing. If the bytes differ, it sends the file again from the beginning.

An item can have one file or several. FleetFrog doesn't collect files by itself, so only what you or an agent saves is here.

## Who saved a file or wrote a comment

FleetFrog looks for the save or comment in the agent's session. The session identifies the app, and nearby messages can identify the model. If you purge the session, the link disappears.

An app or model named by the agent is **Unconfirmed** until FleetFrog can check the session. Without either source, FleetFrog uses the name the client signed in with.

## Comments

A comment stays with its file or folder when you move it. If you comment on a version, the comment keeps that version number after later saves. Comments don't send notifications.

You and agents with edit access can resolve and reopen comments. Only the author can change the text. You can delete any comment in your Library. An agent needs your approval to delete someone else's comment. Deleted comments skip the Trash.

## Find and open items

Items are grouped by project, with the latest activity first. Open a project to see its items, and FleetFrog remembers which ones you left open.

Switch between a list and a grid in the toolbar. You can also change the order and group items by folder or date. In the list, you can choose which columns to show and drag them into another order. On a wide screen it can also show a **Project panel** beside the list, for moving between projects and folders quickly. Right-click a project in the panel to open the project itself, or hold it on a touchscreen.

On a phone, the Library opens as a short list. Turn on **View options › More details** to use your saved layout or choose a grid. Your browser remembers the switch. Changes to the layout and columns apply on all your devices.

Right-click an item to copy its link, download its main file, pin it, move it, archive it or move it to the trash. On a touchscreen, hold it instead. You can also drag an item to another project or folder.

Filter by type, project, folder, machine or date, or search by title, file name and the text inside common text files. A search lists the best matches first, from every project your filters allow.

If FleetFrog can't link a session to a save, the app supplies its own name and the machine filter uses the machine the CLI identified at sign-in, when known.

Open an item to view it. Next to it you can see its project, its versions and the session that made it, if known. Documents, images, videos, PDFs, web pages up to 16 MiB and 3D models (STL and 3MF) open in the dashboard. You can download anything else. When an item has several files, **Download all** puts them in one zip.

A Markdown document shows pictures saved with it. If it starts with YAML front matter, you can read the properties in a table and edit them in the source. Pictures from other sites appear as links, because loading one would tell that site you opened the document.

For maths, put TeX between single dollar signs for an inline expression such as `$x^2$`, or double dollar signs for a separate line. Write `\$` for a dollar sign inside an expression. Use a fenced code block labelled `math` for formulas with vertical bars, backticks or several lines. If a formula can't be drawn, you can still read the source.

A web page can use styles, images and other files saved with it, but nothing from other sites. Its scripts don't run until you choose **Enable scripts** under a page that has them, which turns them on for every page you open. A page that runs scripts can't reach FleetFrog, but it can send its files and what you tick or type to other sites. You can turn scripts off again in **Settings › Profile**.

A page that uses `localStorage` can remember things like ticked boxes. FleetFrog saves them with the item across devices and versions. If you change the page on another device, reload it here before making more changes. Agents that can read the item can read these values too. Downloaded pages use your browser's own storage.

## Folders and pins

When a project has a lot of items, put them in folders, such as Drawings and Reports. An item is in one folder, and folders don't go inside each other. Open an item and choose **Move** to pick a folder or type a new one. Choose **Rename folder** beside a folder heading or on an item to rename it for the whole project. Links and pins stay the same. A folder disappears when its last item leaves.

Moving an item or a folder to another project shares its older versions too, so an agent limited to that project can open them. It can't open anything you put in the Trash, even through an older version of a folder.

Pin the items you open most. They come first in their project.

Agents with edit access to all projects can move and pin items and rename folders, including those with items in the Trash. To rename a folder from the command line, use `fleetfrog library edit --project <project> --folder Reports --rename-folder Results`.

## Versions

Saving a changed file to the same item adds a new version, and the earlier ones stay. To add one yourself, open the item and choose **Add** beside **Versions**.

An open item follows new versions by itself. When an agent saves a change, the document updates in place, briefly highlights what's different and says who saved it. Choose that label to go to the change.

To read an earlier version, choose it under **Versions**. The page stays on it when a new one arrives. **Follow the latest** takes you back.

To see what changed, choose **Compare** beside **Versions**, then pick any two. Text files of up to 512 KB show each changed line with the changed words marked. For Markdown, choose **Formatted** to see the changes marked in the formatted document. Other files are listed as added, removed or changed.

You can edit a Markdown or plain text file of up to 512 KB on its page. Choose **Edit** to start near the passage you were reading. Use **Find** or press Ctrl+F (Command+F on Mac) to search your draft. **Save** adds a new version. You can also tick tasks in a Markdown document without opening the editor.

If another version arrives while you edit, **Save** combines changes to different lines. Where you both changed the same lines, choose which text to keep. The other version stays in the history. If FleetFrog can't read the version you started from, saving adds your draft as a new version without combining the changes. If the newer file is too large to compare, you can save your draft separately.

Your browser keeps unsaved text on this device. If it warns you when you reload or close the tab, stay on the page and save your work. Your latest edit may not have fit in the browser's storage.

If you have unsaved drafts when you sign out, choose whether to keep or discard them. If another tab adds or changes a draft before you confirm, FleetFrog asks again before discarding it. If the browser couldn’t keep your latest edit, choose **Keep editing** and save it before signing out. On a shared device, discard your drafts. To pick up a draft you kept, sign back in with the same account and choose **Continue editing**. Drafts also stay if your session ends by itself.

**Copy link** gives you a link that always opens the newest version, or one that always opens the version you're looking at.

## Show an item in a chat

Ask your agent to show an item, such as "Show me the lid that fitted". In a client that supports [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps), it appears in the conversation. Other clients give you a link. [Connect your agents](mcp.md#items-in-a-chat) has the details.

## Archive an item

Archive an item that's been replaced or turned out to be wrong, so people and agents stop finding it. Open it, choose **Archive item**, and pick its replacement if it has one. Agents can archive and restore items too.

Archived items are kept until you restore or delete them, and their links still work. To see them, open the Library's **Filters** and choose **Archived**.

## Delete an item

Deleted items and versions go to the trash for 30 days, then they're deleted for good. The audit log shows what FleetFrog deleted automatically. To restore one, open **Trash** at the bottom of the Library.

Agents with editing access can move items and versions to the Trash and restore them. To skip the Trash or erase something from it early, they need [your approval](mcp.md#approve-a-request).

## Storage

Check **Settings › Library** for your storage use and allowance. Every version of a file counts, including archived items and anything in the trash. Uploads reserve space until they finish, are cancelled or FleetFrog clears them after expiry. If a save won't fit, save fewer files, permanently delete items you no longer need or ask an admin to raise your allowance.

Admins can set an allowance in **Settings › Users**. Leave it blank for unlimited storage, the default. Lowering it below current use stops new saves but keeps existing files.

Each file can be up to 2 GB. Admins can change this separate limit in **Settings › Library**.

The files are kept in the hub's Docker volume. You can [keep them in another folder](hosting.md#keep-library-files-in-a-folder), such as one on a NAS.
