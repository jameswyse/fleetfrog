# Limits

Limits shows how much of your Claude Code, Codex, Grok Build and Antigravity plans you've used, and when each limit resets. The mark on a bar shows how much of the period had passed when the agent checked. If the bar is ahead of the mark, you may run out before it resets.

FleetFrog also shows Codex credits, available Codex limit resets and pay-as-you-go spending, if your account has them.

To read the limits, the agent on your computer asks the `claude`, `codex` or `grok` program that's already signed in there. It never reads or sends your sign-in. Choose **Refresh** to check again.

If a check fails or a reading gets old, the last figures stay visible without a forecast. Once a reset is due, wait for a new reading before relying on that limit. Choose the account name for exact times and home folders.

Antigravity's limits come from [T3 Code](https://github.com/pingdotgg/t3code) instead, on a machine that has both T3 Code and `agy`. T3 Code checks them on its own schedule, so they can be older than the rest, even after a refresh.

## If a plan is missing

- Check that its program is installed and signed in on a machine in your fleet, and that you've used it in the last week. For Antigravity, check that T3 Code is running there and shows the limits itself.
- Check that the machine [allows sessions](fleet.md#choose-what-the-hub-can-do) and that the tool is on for it in **Settings › Sessions**.
