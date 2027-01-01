# Projects

A project groups everything about one thing you're working on. It can hold:

- **Repos**, with every copy on your computers
- **Sessions** from your coding agents
- **Library** files and folders, such as reports and drawings
- **Problems** that need fixing
- **Services and folders**, such as a Jira board, a Sentry project or a folder on one computer
- **Usage**, with what the work cost

Your projects are private. Other people on the same hub can't see them.

## Create a project

Open **Projects** and choose **Create project**. To start with several at once, choose **Create from repositories**, which makes one project for each repo you pick.

Then open the project and add its repos, services and folders. You can also organise projects into groups.

You can try several icons before saving a project or applying group changes. Press Escape to return to the editor with your choice.

To find a logo, search for the brand, a short name such as `postgres` or a category such as `cloud`. A project uses its group colour for symbols. Device illustrations, logos and uploaded pictures keep their own colours. FleetFrog sends these to T3 Code as pictures. Resetting the icon in FleetFrog leaves the existing T3 Code icon alone.

On a narrow phone, **Sync to T3 Code** moves into **View options** while a search is active.

On a phone, choose **View options › More details** to see machines, repo totals and costs in the project list. Your browser remembers this choice for Projects. Inside a project, swipe along the tabs to reach more sections. Tap **Project list** to search for another project.

The first services in Resources appear on the project overview. Drag a service by its handle to move it. With the keyboard, focus the handle, press Enter, use the arrow keys and press Enter again to drop it. Escape cancels the move.

In the list beside an open project, your browser remembers which groups you collapse. Opening a project reveals its group.

Right-click a project or group for its actions, or hold it on a touchscreen. To move a project to another group, drag it there or choose **Move to group**. Drag a group's heading to change the order of your groups. This works in the list of projects and in the one beside an open project.

Use **View options › Groups** to create a group or edit several groups together. On a touchscreen, tap a group's move handle, then tap the handle at its new position. Deleting a group keeps its projects. You can undo the deletion until you choose **Apply**.

## How sessions join a project

When you link a repo, sessions that ran in any copy of it join the project. Sessions that ran in one of the project's folders join too. If FleetFrog gets one wrong, open the session and move it.

## Work in a project

In a project's Library, Repos or Sessions tab, press `/` to search that list. In **Repos**, search by name or purpose. Choose **View options** to show, hide or reorder machine columns. The [Repos grid](repos.md) and all projects share those settings. On a phone, open **Actions** to fetch or pull. Fetch and Pull apply to the repos that match your search and filters, including copies on hidden machines.

**Usage** starts with the last 30 days by model. Changing the period, grouping or sort order here leaves your main [Usage](usage.md) view unchanged. Both views share your columns and choice of cost or tokens.

**Library** shows the project's folder, the same folder as under **Projects** in the [Library](library.md)'s **Folders** view. Files and folders inside it belong to the project, and moving one in or out changes its project.

## Problems

A problem is something broken in the project that keeps getting in the way, such as a flaky test or a misleading guide. Agents often work around these without telling you, so FleetFrog gives them somewhere to report it.

Open **Projects › Problems** to see problems across your projects. Search matches project names, titles, descriptions and workarounds, including those of merged problems. To find closed problems, open **Filters › Status** and choose **Fixed** or **Not worth fixing**.

Agents can use `problems-list` with the same filters. In a terminal, [`fleetfrog problems`](cli.md#find-your-work) groups matches by project.

Name the symptom in a short title (up to 80 characters). Use the optional description for the circumstances, errors and any known cause. Put the steps that worked in the workaround. A repeat report keeps the title and updates only the details it supplies.

Each problem shows how often it's been reported. Agents can mark an open problem as fixed. If it's reported again after that, it reopens. Editors can correct a title, description or workaround without adding another report. They need your approval to mark a problem as **not worth fixing** or reopen it manually.

Add an update when you have something the next person can act on, such as a proposed fix to test. An update can have up to 500 characters. It leaves the report count and status alone. You can edit or delete updates you wrote. Each connected client can change only its own updates.

When two problems describe the same failure, merge the duplicate into the one whose title and status you want to keep. Both IDs still work. You can separate the original reports again. Updates appear together in the order they were posted. If you separate the problems, each gets its original updates back. New reports and updates made after the merge stay with the problem you kept.

## Sync your projects to T3 Code

If you use [T3 Code](https://t3.codes), FleetFrog can give it the same projects. Each FleetFrog project becomes one T3 Code project on each computer that has its repos, with the same name, icon, group colour and folders. Changes go one way, so nothing you change in T3 Code comes back.

1. In **Settings › Agents**, turn on **Sync projects to T3 Code** for each computer.
2. Open **Projects** and choose **Sync to T3 Code**. FleetFrog lists what it would change on each computer. Nothing changes yet.
3. Open a project to see its folders and old projects, and untick any change you don't want. Folders that aren't repos are marked, because T3 Code's agents can change files in them.
4. Choose **Sync to T3 Code**.

Old projects are selected for archiving when the combined project covers their folders. Untick any you want to keep in T3 Code's project pickers. Their threads stay in the sidebar under the old names, and you can still reply. Custom scripts and settings stay with the archived project. To bring a project back, choose **Unarchive** in T3 Code's **Settings › Projects**.

FleetFrog never deletes a T3 Code project, thread or file. It leaves pins, default models and scripts alone, along with projects that match nothing in FleetFrog. The audit log keeps the old names and icons.

You need to be signed in as an admin. An agent can also ask for a sync [through MCP](mcp.md) or [the CLI](cli.md), and you approve its list of changes first. [How the agent reaches T3 Code](fleet.md#how-the-agent-reaches-t3-code) explains what it reads.

## How agents use projects

Once you [connect an agent](mcp.md), it can look up the project it's working in and read its problems and links. If you allow it to edit, it can also create projects and report problems.

## Delete a project

Deleting a project removes its problems and links. Your files and sessions stay. The project's Library folder becomes an ordinary folder named after the project.
