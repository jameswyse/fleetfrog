# Alerts

The hub checks your machines, integrations, backups and database even when nobody has the dashboard open. Admins see what needs attention in the header, with the most serious first. Choose one to open the **Alerts** page, which lists active alerts and the past year's. Choose an alert there to open the place to fix it. Admins also see alerts in a Mac's [menu bar](fleet.md#see-fleetfrog-in-a-macs-menu-bar), which can notify them about new ones.

The bell counts active alerts. An available update on its own gets a dot. If the dashboard loses its connection to the hub, open the bell to check when the readings and alerts last updated. The dashboard reconnects automatically.

An alert ends by itself once its cause clears. To stop seeing one before then, choose **Dismiss** in its menu. That hides it from everyone, though it stays on the Alerts page, where you can restore it. If the cause clears and comes back, that starts a new alert.

To stop an alert for good, choose **Turn off for this disk** in its menu, or for whatever it's about, or **Turn off everywhere**. Past alerts have the same menu. **Settings › Alerts** shows what's off, and lets you turn it on again.

| Alert                                  | When it starts                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| Disk nearly full                       | A disk stays 90% full with under 100 GB free, or 97% full at any size, for 5 minutes      |
| Tailscale key expires soon or expired  | From 14 days before a machine's key expires                                               |
| Agent update failed                    | An update failed and FleetFrog won't try it again, or the agent didn't come back after it |
| Integration not working                | A service refuses its key or token, or reads from it keep failing for an hour             |
| Backup failed                          | A scheduled backup or one you started fails, until the next one works                     |
| Database indexes out of date           | PostgreSQL's rules for sorting text changed after the indexes were built                  |
| Server offline                         | A machine you use as anything but a development computer is out of contact for 5 minutes  |
| GitHub token expires soon              | From 14 days before the token expires                                                     |
| Checkouts unavailable or can't be read | An online machine can't reach or read a repo for 15 minutes                               |

When a machine's main disk is nearly full, the hub measures it again. If one category, folder or file accounts for much of the growth since the disk last had space, the alert names it.

Available disk space on a Mac includes storage macOS can reclaim. The hub only treats a machine as a server once you've said what it's for.

With no dashboard open, the hub still reads Tailscale, GitHub and your sandbox providers every hour, or every 10 minutes while a read fails.

To see alerts in a terminal, run `fleetfrog alerts`, or `fleetfrog alerts --past` to include past ones. Agents can call `alerts-list`, and dismiss an alert or turn it off through the `alerts` area of [`actions-list`](mcp.md). They all need an admin's token that can change settings in all projects.

Problems that agents report about a project are separate. See [Projects](projects.md).
