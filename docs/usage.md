# Usage

Usage estimates coding agent costs from your [sessions](sessions.md). Admins with [GitHub billing access](repos.md#show-pull-requests-from-github) can also check [GitHub Actions](#github-actions) separately.

## Coding agents

The estimate uses each provider's API prices in US dollars. If you pay for a subscription, it isn't what you're charged.

**Cache hit rate** is the percentage of prompt tokens read from cache, counting only responses that report cache reads.

Group by **Type** to see what input, cache reads, cache writes and output cost. Output includes reasoning. **Speed** groups fast and ultrafast responses together. **Extra for fast** is how much less the same tokens would have cost at standard speed. It's already in the total. A session can appear in several rows.

You can also group by provider, model, project, repository, branch, machine or day. A session belongs to the repository it started in. Below the chart, a table lists the totals, and another lists the sessions that cost the most. Each session includes its subagents and earlier copies. In **View options**, choose which extra columns to show and drag them into order. Hiding a column keeps the same sort order. To open the totals in a spreadsheet, choose **Export CSV**.

On a phone, turn on **View options › More details** for the provider breakdown, cache savings and extra columns. Your browser remembers this choice for Usage.

After you open a breakdown from the totals table, use your browser's Back button to return to the previous grouping and dates. When you open a session from Usage, returning to Usage or deleting the session restores the same report and filters.

FleetFrog remembers the period, grouping and order you choose, and whether you look at cost or tokens. It doesn't keep filters or a custom range, so nothing recent is hidden when you come back. To keep or share those, copy the page's address.

**Branch** shows what the work on each branch cost, with a link to its pull request if FleetFrog knows of one. For a fork, FleetFrog checks the fork first, then links to the upstream pull request if it knows of just one open match you can see.

Only Claude and Codex record a branch:

- Claude records the branch of the folder it's working in, so a session that switches branch counts towards both.
- Codex records the branch it started on. Once it runs a command to switch branch or add a worktree, the rest of the session has an unknown branch.

Everything else is under **Unknown branch**, so a branch or pull request may have cost more than it shows.

Codex can repeat a response in another session with a different turn ID. When the logs include a matching response ID and token counts, FleetFrog counts it once.

A cost with a `+` is at least that much. Some models have no known price, so FleetFrog counts their tokens and leaves them out of the cost. Group by **Model** to see which. FleetFrog rounds these minimums down to whole cents, so the rows can add up to slightly less than the total.

An admin can set a price for a model FleetFrog doesn't know, such as one you host yourself, in **Settings › Prices**. It changes the cost of past sessions too. If FleetFrog adds its own price for that model later, yours stays in use until you remove it.

Claude Code can record a subagent's progress in the parent session before it saves the full response. Usage counts the response once, using the copy with the most output. It prices five-minute and one-hour cache writes separately.

Claude deletes its own sessions after 30 days by default. FleetFrog keeps what it has collected, but it can't count sessions that were deleted before you added the machine.

To see how much of a plan you have left, open [Limits](limits.md).

## GitHub Actions

Choose **GitHub Actions** to check runner costs across the GitHub accounts the hub can read. Days start at midnight UTC. Open a repo to see the runner types and sizes GitHub reports.

GitHub reports one count of minutes per runner. **Cost** is what you pay in US dollars. **Before discounts** shows the full price. **Discounts** includes the value of your included minutes. GitHub can take time to report usage, so the hub checks recent days again when you open them.

[Fleet](fleet.md#see-cloud-sandboxes) includes Actions storage in the monthly bill. It estimates jobs still running by rounding each job up to a whole minute before any included minutes. Changing a runner price in **Settings › Prices** affects estimates only.
