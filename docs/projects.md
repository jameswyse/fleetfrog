# Projects

A project groups everything about one thing you're working on. It can hold:

- **Repos**, with every copy on your computers
- **Sessions** from your coding agents
- **Library** items, such as reports and drawings
- **Records** of decisions and results
- **Problems** that need fixing
- **Services and folders**, such as a Jira board, a Sentry project or a folder on one computer
- **Usage**, with what the work cost

Your projects are private. Other people on the same hub can't see them.

## Create a project

Open **Projects** and choose **Create project**. To start with several at once, choose **Create from repositories**, which makes one project for each repo you pick.

Then open the project and add its repos, services and folders. You can also organise projects into groups.

## How sessions join a project

When you link a repo, sessions that ran in any copy of it join the project. Sessions that ran in one of the project's folders join too. If FleetFrog gets one wrong, open the session and move it.

## Records

A record is something worth remembering, so the next person or agent doesn't have to work it out again.

- A **decision** says what you chose and why, such as "Stop retrying webhooks after 24 hours".
- A **result** says what happened, such as "Lid revision 7 fits the plug". It can link to a version in the [Library](library.md).

You can add records yourself, and agents can add them as they work. An agent's result is shown as **claimed** until you choose **Confirm**. Agents can't confirm results.

When something changes, a new record replaces the old one. The earlier versions stay available.

An agent's record or problem links to the session it came from, when FleetFrog can tell which session that was.

## Problems

A problem is something broken in the project that keeps getting in the way, such as a flaky test or a misleading guide. Agents often work around these without telling you, so FleetFrog gives them somewhere to report it.

Each problem shows the workaround and how often it's been reported. Agents see the open ones when they start work, and can mark one as fixed. If it's reported again after that, it reopens. Only you can mark a problem as **not worth fixing**.

## How agents use projects

Once you [connect an agent](mcp.md), it can look up the project it's working in and read its records, problems and links. If you allow it to edit, it can also create projects, add records and report problems.

## Delete a project

Deleting a project removes its records, problems and links. Your files, sessions and Library items stay.
