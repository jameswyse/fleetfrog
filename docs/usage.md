# Usage

Usage shows what your coding agents have used, from the [sessions](sessions.md) FleetFrog has collected.

## Cost

The cost is an estimate of what the same work would cost through each provider's API, in US dollars. If you pay for a subscription, it isn't what you're charged.

You can see it by provider, model, project, repository, branch, machine or day. A session belongs to the repository it started in. Below the chart, a table lists the totals, and another lists the sessions that cost the most. **View** chooses which extra columns to show, and you can drag them into another order. To open the totals in a spreadsheet, choose **View › Download as CSV**.

FleetFrog remembers the period, grouping and order you choose, and whether you look at cost or tokens. It doesn't keep filters or a custom range, so nothing recent is hidden when you come back. To keep or share those, copy the page's address.

**Branch** shows what the work on each branch cost, with a link to its pull request if FleetFrog knows of one. Only Claude Code and Codex record a branch:

- Claude Code records the branch of the folder it's working in, so a session that switches branch counts towards both.
- Codex records the branch it started on. Once it runs a command to switch branch or add a worktree, the rest of the session has an unknown branch.

Everything else is under **Unknown branch**, so a branch or pull request may have cost more than it shows.

A cost with a `+` is at least that much. Some models have no known price, so FleetFrog counts their tokens and leaves them out of the cost. Group by **Model** to see which.

An admin can set a price for a model FleetFrog doesn't know, such as one you host yourself, in **Settings › Prices**. It changes the cost of past sessions too. If FleetFrog adds its own price for that model later, yours stays in use until you remove it.

Claude Code deletes its own sessions after 30 days by default. FleetFrog keeps what it has collected, but it can't count sessions that were deleted before you added the machine.

## Plan limits

Plan limits show how much of your Claude Code, Codex, Grok Build and Antigravity plans you've used, and when each limit resets. The mark on each bar shows how much of the period has passed. If the bar is ahead of the mark, you may run out before it resets.

FleetFrog also shows Codex credits, available Codex limit resets and pay-as-you-go spending, if your account has them.

To read the limits, the agent on your computer asks the `claude`, `codex` or `grok` program that's already signed in there. It never reads or sends your sign-in. Choose **Refresh** to check again.

Antigravity's limits come from [T3 Code](https://github.com/pingdotgg/t3code) instead, on a machine that has both T3 Code and `agy`. T3 Code checks them on its own schedule, so they can be older than the rest, even after a refresh.

If a plan is missing:

- Check that its program is installed and signed in on a machine in your fleet, and that you've used it in the last week. For Antigravity, check that T3 Code is running there and shows the limits itself.
- Check that the machine [allows sessions](fleet.md#choose-what-the-hub-can-do) and that the tool is on for it in **Settings › Sessions**.
