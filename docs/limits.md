# Limits

Limits shows how much of each plan you have left. A model can have its own limit as well as the one it shares with other models.

The mark on each bar shows how much time was left at the last check. If the bar stops short of the mark, you may run out before the reset. For example, if you've used 62% halfway through the week, you're 12% ahead of pace. Forecasts use your average rate so far and start after a tenth of the period.

A missing Codex credit balance doesn't mean zero. For Claude Code, the amount left under the monthly cap tells you how much more you can spend on extra usage. It doesn't tell you how much prepaid credit you have.

**Recent resets** covers the last 90 days and shows what was left when each limit reset. The hub notices a reset by comparing one reading with the next, so it can miss one while all your computers are off.

To read the limits, the agent on your computer asks the `claude`, `codex` or `grok` program that's already signed in there. It never reads or sends your sign-in. Choose **Refresh** to check again.

If a check fails or a reading gets old, the last figures stay visible without a forecast. Once a reset is due, wait for a new reading before relying on that limit. Choose the reset time for the exact date and time, or the check time for home folders and details of any spare resets.

Antigravity's limits come from [T3 Code](https://github.com/pingdotgg/t3code) instead, on a machine that has both T3 Code and `agy`. T3 Code checks them on its own schedule, so they can be older than the rest, even after a refresh.

## If a plan is missing

- Check that its program is installed and signed in on a machine in your fleet, and that you've used it in the last week. For Antigravity, check that T3 Code is running there and shows the limits itself.
- Check that the machine [allows sessions](fleet.md#choose-what-the-hub-can-do) and that the tool is on for it in **Settings › Sessions**.
