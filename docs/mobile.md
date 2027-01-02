# Connect a phone or tablet

Enter your hub hostname or the HTTPS address you use to open the dashboard. For a private hub, join its Wi-Fi or VPN and allow local network access. If your hub uses a private certificate authority, the device and its browser both need to trust it.

Start sign-in in the FleetFrog app. The browser opens your hub so you can sign in as usual, including through your identity provider. Check the address and account before connecting. Each hub has its own sign-in. You stay signed in for 30 days after the app last connects.

The app can read machines, alerts, requests, usage, plan limits, session conversations, projects, pull requests and your Library. When you open a request, the hub checks the account in your browser before showing what will change. If asked, sign in with the account you connected. Close the review to refresh the list.

On iPhone and iPad, the app reopens on your last tab. Tap the frog to switch hubs or sign out. In Library, Projects and Pull requests, tap the button beside the frog to fit more rows on the screen. Open a machine to see the last minute of live readings while you watch, or choose a longer period to see its history. Tap a reading to graph it. Hubs without live readings show history only.

On iPhone and iPad, a hub that [sends notifications](hosting.md#send-notifications-to-an-iphone-or-ipad) can tell you when a request is waiting for you or a plan limit has reset. Tap the frog and turn on **Approvals** or **Limit resets**. If the app asks you to connect again, select the notifications checkbox in the browser. Tap a notification to open the waiting requests or Limits. Each hub has its own switches.

To pin, edit, move, archive or trash something in your Library, touch and hold it, or open it and tap ••• on iPhone or iPad, or **More** (⋮) on Android. On iPhone and iPad, touching and holding a file also shows a preview. You can undo your latest change while its message shows. If the only choice is **Connect again**, your sign-in is from before the app could make changes.

Open a file and tap **Comments** to read, add and resolve comments. A half-written comment stays on that device until you send it, sign out or disconnect the device.

A file saved more than once also shows its version. Tap it to open an earlier one, then tap **View latest** to return. **Save offline** always keeps the latest version.

If you manage sandboxes, open **Sandboxes** in Fleet. The count disappears when a provider can't report its total.

Drag across a machine's history to compare processor, memory and graphics readings at the same time. The average uses stored readings. Peak also includes the last reading if it falls within the selected period. If the hub stops responding, Fleet keeps the last readings on screen until you sign out or close the app.

On iPhone and iPad, Usage shows what your agents used over the dates you choose, in your device's time zone, with the change since the period before. Group it by provider, project or model, and tap a row to see that one on its own. Tap a bar to see one day, and tap it again to return to the whole period. Estimated costs are in US dollars. A + after a cost means some prices are missing, so the real cost is higher.

Limits shows how much of each plan is left and when it resets. The mark on a bar shows how much of the time is left. If the bar ends before the mark, the plan will run out before it resets at the rate you're using it. The hub checks Grok every hour and the other providers every 10 minutes, so refreshing shows its latest reading.

On Android, or with an older hub, Usage shows the last seven days and weekly limits together. A ≥ there marks a minimum when some prices are missing.

On iPhone and iPad, the Limits widget shows the plans with the least left and when each resets. To choose the providers yourself, touch and hold the widget and tap **Edit Widget**. For a Lock Screen widget, touch and hold the Lock Screen, tap **Customise**, tap the widgets, then tap the one to change. Larger sizes show more plans and their shorter limits, and the Lock Screen sizes show one or two. Open Limits in the app to update the widget. The time on it is the oldest reading shown, and a limit that has reset shows – until the app reads it again. The Lock Screen circle has no room for a time, so it dims when its reading is old.

On Android, the Weekly limits widget shows up to three plans, starting with the least remaining, or two on the small widget. Open Usage to update it.

Anyone who can see your widget can see these balances. The widget stores no sign-in details.

Open **Library** to read saved documents, pictures, videos and websites. **Recent** lists what was last saved or opened, and **Folders** shows each project's files. Search covers names and text, and you can filter by type. Scripts and outside links don't work in saved websites.

To read a file without a connection, open it and choose **Save offline**. Saved files are listed under **Offline** and open for 30 days after the app last reached your hub, then lock until you sign in again. Signing out or disconnecting the app removes them.

Search across pull requests or filter by **Review** or **Blocked**. On older hubs, search covers only the current page. Keep your search open and choose **Next page** to check the next set of results. Open checks on GitHub to see which jobs failed. Open a review or the comment count to read the conversation.

In a pull request, open a session under Local work to read where the agent left off. In a long conversation, tap the down arrow to jump to the latest message. Scroll up and choose **Read earlier** to go back through the session. On wide screens you can keep the list open beside the conversation.

Open **Repos** from a project to compare branches and uncommitted changes across machines. Open it from a machine to see just the copies on that machine. In a long list, tap the page number to jump to another page.

To revoke access from a lost device, open your profile in the dashboard and disconnect it under Connected devices. Signing out in the app ends that connection. The browser keeps its own sign-in. If the hub is offline, you can remove it from the device. On iPhone and iPad, the app ends that connection the next time it reaches the hub. On Android, it lasts until it expires.
