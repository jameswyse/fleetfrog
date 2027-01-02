# Library

The Library keeps files worth keeping, such as documents, images, videos, 3D models and small websites. They're saved on your hub, so you can open them from any computer.

Your Library is private. Other people on the same hub can't see it.

## Save something

Choose **Add** to add files or make a folder yourself, or ask an agent, such as "Save that report to the Library". Agents need to be [connected](mcp.md) and allowed to save.

If the connection drops, leave the page open. The dashboard keeps trying until it reconnects, you cancel or the save expires. For files of 8 MiB or more, the hub keeps the part it received for up to 24 hours after the last attempt. The dashboard checks that part against your file before continuing. If the bytes differ, it sends the file again from the beginning.

The Library holds files and folders. A website, a wiki or a model with several parts is a folder. Saving several files at once is one save, so they all appear together or not at all. A single file doesn't need a folder of its own. FleetFrog doesn't collect files by itself, so only what you or an agent saves is here.

## Who saved a file or wrote a comment

FleetFrog looks for the save or comment in the agent's session. The session identifies the app, and nearby messages can identify the model. If you purge the session, the link disappears.

An app or model named by the agent is **Unconfirmed** until FleetFrog can check the session. Without either source, FleetFrog uses the name the client signed in with.

## Comments

A comment stays with its file or folder when you move it. If you comment on a version, the comment keeps that version number after later saves. Comments don't send notifications.

You and agents with edit access can resolve and reopen comments. Only the author can change the text. You can delete any comment in your Library. An agent needs your approval to delete someone else's comment. Deleted comments skip the Trash.

## Find and open files and folders

The Library opens on **Recent**, which shows the newest 100 rows across every project, grouped by date. Files saved in the same session fold into one row, and each file appears once however often it changes. Recent includes what changed and what was opened in the dashboard or an app, or shown to you in a chat. An agent reading a file for its own work doesn't count.

Press `/` to search. Search and filters cover the whole Library in **Recent**, **Folders** and the **Projects** list. Open an individual project or folder to search just its contents. On a phone, tap outside the search field to use filters without clearing your search.

Use **View options** to change the layout, sort order and list columns. In lists, choose which columns to show and drag them into another order. Changes to the layout and columns apply on all your devices.

In Folders, select a sortable column heading to sort the list. Select it again to reverse the order. In a grid, choose the order beside the layout buttons. The **Created** column shows when an item was first saved. **Updated** shows its latest change.

Choose **Compact** to browse by file type without loading thumbnails. Choose **Regular** or either grid to see previews. On a computer, these layouts download a 3D model of up to 25 MB once, to draw a preview it doesn't have yet.

On a phone, the Library opens as a short list. Turn on **View options › More details** to use your saved layout or choose a grid. Your browser remembers the switch.

Right-click a file or folder for its actions, or hold it on a touchscreen. Drag a file or folder to another folder to move it, and drop files onto a folder to add them.

Filter by type, pins, project, date or who saved the file, or search names, descriptions, the text inside common text files and save notes. A search lists the best matches first. Filtering inside a folder shows everything below it, with each file's path.

If FleetFrog can't link a session to a save, the app supplies its own name and uses the machine the CLI identified at sign-in, when known.

Open a file to view it. Next to it you can see its project and the session that made it, if known. Documents, code, images, videos, audio, PDFs, web pages up to 16 MiB and 3D models (STL, 3MF, OBJ, GLB and glTF) open in the dashboard. CSV and TSV files open as tables you can sort, and so do Excel workbooks (`.xlsx`), one sheet at a time. A formula shows the result saved in the file, or the formula itself when the file holds no result. Word documents (`.docx`) open as text, with their headings, lists, tables, links and pictures, not as laid-out pages. Models show their shape and plain colours, without textures. Save a glTF file in one folder with the files it names, and export GLB and glTF files without Draco or Meshopt compression. You can download any file from its menu or page, including types the dashboard can't open.

Use **Open in new tab** to give a file or a folder with **Keep together** the whole tab. Web pages use the same scripts and saved page data as they do in the dashboard. If a long text preview ends early, choose **Open in Library** to download the full file.

Choose **Download** from a folder's menu to save it as a zip. This works for project folders and nested folders too. The zip keeps the folder structure and includes the latest files you can read. Folders with **Keep together** on contribute their latest saved set. The download may adjust names so they can be extracted on Windows.

A Markdown document shows pictures saved with it when it's in a folder with **Keep together** on. If it starts with YAML front matter, you can read the properties in a table and edit them in the source. Pictures from other sites appear as links, because loading one would tell that site you opened the document.

For maths, put TeX between single dollar signs for an inline expression such as `$x^2$`, or double dollar signs for a separate line. Write `\$` for a dollar sign inside an expression. Use a fenced code block labelled `math` for formulas with vertical bars, backticks or several lines. If a formula can't be drawn, you can still read the source.

In a folder with **Keep together** on, a web page can load styles, images and other files in the folder, but nothing from other sites. Everywhere else, a page can use only itself. A page that runs scripts can read every file in a folder with **Keep together** on. Its scripts don't run until you choose **Enable scripts** under a page that has them, which turns them on for every page you open. A page that runs scripts can't reach FleetFrog, but it can send its files and what you tick or type to other sites. You can turn scripts off again in **Settings › Profile**.

A page that uses `localStorage` can remember things like ticked boxes. FleetFrog saves them with the file across devices and versions. If you change the page on another device, reload it here before making more changes. Agents that can read the file can read these values too. Downloaded pages use your browser's own storage.

## Folders and pins

**Folders** works like a file system. The top level holds only folders. **Projects** has a folder for every project. A project's folder follows the project's name and can't be moved or deleted from here. It's the same folder as the project's **Library** tab. Projects with nothing in their folder are hidden. Choose **Show empty projects** to see them, and they appear below your folders while you're dragging, and when you're choosing where to upload.

Choose **Open project** from a project folder's menu to go to the project.

You can put folders inside other folders. Older clients show nested folders within a project as paths, such as `Photos/2026`. Folders you make stay even when empty.

Anything inside a project's folder belongs to that project. Moving a file or folder into or out of a project's folder changes its project. Dropping files at the top level asks which folder to use.

Pin files and folders to keep them at the top of the folder they're in. Choose **Pinned** to see every pin, grouped by folder.

## Names and descriptions

Choose **Edit** in a file or folder's menu, or **Edit details** on a file's page, to change its name, icon, description or location. For folders, **Edit** also has **Opens to** and **Keep together**. Changing these details doesn't add a version. A project's own folder uses the project's icon.

The extension is part of the name but hidden, so `Backup diagram.png` and `Backup diagram.pdf` can sit together. Two files or folders in the same folder can't share a name, capitals don't count as a difference, and names can't contain slashes.

Descriptions are optional, and work the same for files and folders: one or two lines about the file or what belongs in the folder. They show in lists where there's room, and search covers them.

## Folder settings

Any folder can have either, both or neither. Both are off for a new folder, and you can change them at any time. A project's folder can't be kept together.

**Opens to** picks a file to show when the folder is opened, instead of its list of files. You can always switch to the files, or turn it off so the folder works like any other. If that file is renamed or moved within the folder, the setting follows it. If it's archived or deleted, the folder goes back to its list.

When you change the opening page of a website, it opens on the new page straight away. Earlier versions keep their own opening page.

**Keep together** treats the folder as one thing.

- Recent, search and type filters show the folder, not each file in it. A search that matches a file inside finds the folder and says which file.
- A folder inside it belongs to it and doesn't have the setting itself.
- A web page inside can load the other files in the folder. Everywhere else, a page can use only itself.
- It downloads as one zip.

## Move and undo

Drag a file or folder to another folder to move it, or change its location in **Edit**. Moving into or out of a project's folder changes its project. Renaming or moving keeps links and pins. Moving an item or folder into another project shares its older versions with that project's agents too. They can't open anything you put in the Trash, even through an older version of a folder.

**Undo** can return an item to a folder in the same project. When returning it would put it in a different project, choose **Move back** to check the location and who would gain access. If the item is in the Archive or Trash, moving it back also restores it. If several items moved together, you can move them back one at a time.

## Versions

Each file has its own versions. Saving a change to a file adds a new version and leaves earlier ones in place. To add one yourself, open the file and choose **History**, then **Add version**.

An open file follows new versions by itself. When an agent saves a change, the document updates in place, briefly highlights what's different and says who saved it. Choose that label to go to the change.

A label by the title says whether you're reading the latest version. To read an earlier one, choose it in **History**, which lists saves newest first. The page stays on it when a new one arrives. **View latest** takes you back.

To see what changed, open **History** and choose the compare button beside a version. It compares that version with the one you're reading, and you can then pick any two. Text files of up to 512 KB show each changed line with the changed words marked. For Markdown, choose **Formatted** to see the changes marked in the formatted document. Other files are listed as added, removed or changed.

You can edit a Markdown or plain text file of up to 512 KB on its page. Choose **Edit** to start near the passage you were reading. Use **Find** or press Ctrl+F (Command+F on Mac) to search your draft. **Save** adds a new version. You can also tick tasks in a Markdown document without opening the editor.

If another version arrives while you edit, **Save** combines changes to different lines. Where you both changed the same lines, choose which text to keep. The other version stays in the history. If FleetFrog can't read the version you started from, saving adds your draft as a new version without combining the changes. If the newer file is too large to compare, you can save your draft separately.

Your browser keeps unsaved text on this device. If it warns you when you reload or close the tab, stay on the page and save your work. Your latest edit may not have fit in the browser's storage.

If you have unsaved drafts when you sign out, choose whether to keep or discard them. If another tab adds or changes a draft before you confirm, FleetFrog asks again before discarding it. If the browser couldn't keep your latest edit, choose **Keep editing** and save it before signing out. On a shared device, discard your drafts. To pick up a draft you kept, sign back in with the same account and choose **Continue editing**. Drafts also stay if your session ends by itself.

**Copy link** gives you a link that always opens the newest version, or one that always opens the version you're looking at.

## Show an item in a chat

Ask your agent to show an item, such as "Show me the lid that fitted". In a client that supports [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps), it appears in the conversation. Other clients give you a link. [Connect your agents](mcp.md#items-in-a-chat) has the details.

## Archive a file or folder

Archive a file or folder that's been replaced or turned out to be wrong, so people and agents stop finding it. Choose **Archive**, and pick its replacement if it has one. Archiving moves it out of the folder it was in and frees its name. Agents can archive and restore files and folders too.

Archived files and folders are kept until you restore or delete them, even if you delete the folder they came from, and their links still work. To see them, open **Archive** at the end of **Folders**. It lists where each one came from and what replaced it, newest first. To restore one or move it to the Trash, open its menu. If its old folder has been deleted, you may need to choose where it goes. If its name has been taken, it gets a new name such as **Backlog 2**.

## Delete a file or folder

Deleted files, folders and versions stay in the Trash for 30 days. To restore one, open **Trash** at the end of **Folders** and choose **Restore** from its menu. You can search by name or location. **Trash** in your account menu also lists what you deleted in the rest of FleetFrog. If restoring a version gives an agent access to it again, you can check who will gain access before confirming.

When a file expires from the Trash, earlier versions of websites and folders that included it can still open it. To remove the file from those versions too, choose **Delete permanently** before it expires. Its name stays in the list of files. The audit log shows what FleetFrog deleted automatically.

Agents with editing access can move files, folders and versions to the Trash and restore them. To skip the Trash or erase something from it early, they need [your approval](mcp.md#approve-a-request).

## Storage

Check **Settings › Library** for your storage use and allowance. Every version of a file counts, including archived files and anything in the trash. Uploads reserve space until they finish, are cancelled or FleetFrog clears them after expiry. If a save won't fit, save fewer files, permanently delete files or folders you no longer need or ask an admin to raise your allowance.

Admins can set an allowance in **Settings › Users**. Leave it blank for unlimited storage, the default. Lowering it below current use stops new saves but keeps existing files.

Each file can be up to 2 GB. Admins can change this separate limit in **Settings › Library**.

The files are kept in the hub's Docker volume. You can [keep them in another folder](hosting.md#keep-library-files-in-a-folder), such as one on a NAS.
