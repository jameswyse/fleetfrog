# Usage

How the hub works out tokens, costs and plan limits. The dashboard's [Usage](../usage.md) guide covers what people see.

## Counting tokens

The hub calculates usage from the usage events in collected sessions, and the agent keeps no separate count. A repeated delivery and a repeated charge are different problems. Codex reports a running total with each response. Claude repeats usage across content blocks. Both copy earlier responses into a session that you fork or resume. [`modelResponses`](../../apps/hub/src/usage/modelResponses.ts) turns one session's events into responses, and the [usage counter](../../apps/hub/src/usage/usageCounter.ts) counts each response once across all of the owner's sessions.

For Codex, a response is the rise in the running total since the previous one, or the last response's own counts after the total resets. A repeated total adds nothing. The hub credits the recorded model when that response explains the whole rise. A larger rise can include responses from another model, so its model stays unknown. The turn and running total identify the response when another session holds a copy. Reports without a running total can't be told apart from repeats, so the hub leaves them out.

For Claude Code, the [agent](../../apps/agent/src/history/claude.rs) records each usage report as it arrives and keeps each count separate, so a later block can add output without repeating the input. The hub matches reports by message ID, request ID and advisor position, then takes the highest count for each part. It leaves out reports with neither ID, or with no input or output count.

When several sessions hold the same response, the earliest copy counts and the others add nothing. A subagent can copy a response before it finishes, so when copies share a time, the one with the most output counts. A response with no time takes the time of the dated response before it. Responses at the start of a session take the first time recorded after them. A session with no times adds no usage, because it has no day to belong to.

Purging the session that counted a response passes it to the next session that holds a copy. The agent doesn't send usage for responses Claude Code marks as copied from the session it forked, so those count only through the original. It does the same for a [Pi fork](session-formats.md#branches-and-forks) or an [OpenCode fork](session-formats.md#undo-and-forks), but only while the original still holds them on the machine. Their tokens are missing when the original is purged, or when Claude Code deleted it before the agent could collect it.

Someone who can read only some of the sessions sees a response in Usage only when they can read the session that counts it. If a session's own total is higher than its share of Usage, they can tell that another session holds a copy, but not which one.

[Claude input](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) splits into ordinary input, cache writes and cache reads. Usage keeps those three apart for both tools and adds them to output for the total. Codex counts cache reads and writes as part of its input, so the hub takes both out. Reasoning is already part of output. It shows as not reported when none of the responses gave a count, which is different from zero. Model names come from each tool's log. These counts can't tell you which subscription paid for the work.

The hub saves each session's responses in 15-minute steps by model, speed and prompt size, so the Usage page doesn't read events. Every time zone's days start on one of those steps. The hub checks for changed sessions every two seconds and recounts each one in its own transaction. New events, a replaced file and a purge all change `history_sessions.chain`, and a session waits for a recount whenever `counted_chain` differs from it. Usage reports how many sessions are waiting. A purge deletes the session's events at once. Its response IDs, times and token counts stay in the database until the next recount, which also passes its responses to other copies. Usage never reads the purged session's rows in the meantime. [Reading usage](../../apps/hub/src/usage/readUsage.ts) applies the same access rules as reading sessions, using the session's current project.

If the counting rules change, add a migration that sets `counted_chain` to null so the hub counts every session again. [Migration 0025](../../apps/hub/src/persistence/migrations/0025_usage.ts) is an example.

## Timing the steps of a prompt

A session's timeline shows one prompt at a time. `PromptTotals` gives how long each prompt took and what it cost, and `PromptSteps` gives one prompt's replies, tool calls and subagents. The [hub works both out](../../apps/hub/src/history/timeline) from the stored events when someone opens the timeline, and saves nothing extra. The [usage format for each agent](../../apps/hub/src/history/usageFormats.ts) determines whether the timeline can assign reports to prompts.

- A reply starts when the step before it ends, because agents record only when a reply finishes. A tool's time runs from its call to its result, so it includes any wait for approval.
- A time that is missing, or earlier than the one it follows, stays unknown. So does the start of a reply that follows a step with an unknown end. When the prompt itself has no time, none of its steps do.
- A subagent belongs to the prompt that was running when it started. A prompt lasts until its last subagent finishes, even when that is after the next prompt. Sessions that an app started aren't included, because their cost isn't in the header either.
- Costs come from the same responses and prices as [usage](#counting-tokens). A reply whose response was copied from another session shows that its cost is counted there, so it contributes to the cost only once. When all reports belong to prompts, their costs add up to the total in the session header, unless the conversation has [earlier copies](sessions.md#copies-of-a-conversation), whose costs the header includes.
- Codex and Claude Code report a reply's tokens after its tool calls. DeepSeek, Pi and OpenCode report them before the calls. So once a prompt has a report with `response` counts, the calls after it belong to the reply it covers. Grok Build uses the same counts as DeepSeek, but a run can span several prompts. Its reports follow the session header and count only towards the session total. They don't start replies or assign costs, tokens or times to prompts.
- A step's `ordinal` is its first text or call, because the conversation doesn't show usage reports. A reply with neither keeps the ordinal of its report.
- Without [activity](sessions.md#activity), a tool call counts as failed only when its output starts or ends with a non-zero exit code or a failure in the form the agent itself writes. A command that prints "error:" and exits with 0 hasn't failed.
- An open timeline follows a running session through its `Outline`. `eventsWithSubagents` counts the events of the session and the subagents the reader can see, and `counted` says whether the hub has counted all of their usage. `activityVersion` changes whenever their [activity](sessions.md#activity) does. The timeline reads its prompts again when any of these changes, or when the cost does. The cost alone isn't enough, because one prompt without a price keeps the session's cost incomplete after the rest is counted.

## Comparing the sessions a session started

The Sessions view of a session's page has a row for each session it started directly, as a subagent or through an app. `StartedTotals` gives each one's title, agent, machine, start, last activity and cost, and how many sessions it started in turn. The browser puts them on a time scale.

- A row's cost comes from the query behind the header of that session's own page, so the two match. It includes the session's own subagents. A subagent's cost is already in the header of the session that started it. The cost of a session that an app started isn't.
- A row's time runs from its start to its last activity, so it includes any wait between its prompts.
- Some Codex subagents recorded the same time for every event. Their rows mark when they started and show their time as unknown, and so does the timeline of the session itself.
- A subagent can begin with a copy of its parent's conversation, and the copied events keep their original times. Its row starts at the last response it shares with its parent, because its own work follows that one.
- Rows share a scale until no started session has run for five minutes, then a new group starts. A session can start others over several days, and one scale for all of them would leave most bars too short to see. The session's own work doesn't hold a group open, because a long prompt that starts many short sessions would have the same effect.
- The session's own row shows when it was working, within each group. It uses `ownDuration` from `PromptTotals`, which ends at the prompt's last event in the session itself. `duration` also covers subagents that keep running after the session has replied.

## Estimating cost

Cost is an estimate of what the tokens would cost through each provider's API at its list prices, in US dollars. It isn't a charge, and it says nothing about what a subscription costs. The prices are in [`modelPrices.ts`](../../packages/protocol/src/domain/modelPrices.ts), copied from the [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [OpenAI](https://developers.openai.com/api/docs/pricing) price lists. The hub applies them when it reads usage and saves no cost, so adding or correcting a price also changes past days. It keeps one price for each model, so after a provider changes a price, earlier days show the new one.

A price depends on the model, its speed, the size of the prompt and how long a cache write lasts:

- A response with no recorded speed gets the standard price.
- Some models charge more for the whole response once its prompt passes 100,000 or 272,000 tokens. The hub saves the highest of those steps each prompt passed, even for a model without a long-prompt price.
- Claude cache writes cost 1.25 times the input price when they last five minutes and twice the input price when they last an hour. Logs that don't split the two get the five-minute price. Codex cache writes cost 1.25 times the input price, which is OpenAI's price for a 30-minute write, because the logs don't say how long each lasts.

Cache savings compare cache reads with the input price, less the extra paid for cache writes, so they can be negative.

Tokens have no price when the model isn't in the list, when its speed has no listed price, or when a Codex rise covers several responses and its model is unknown. Usage reports those tokens as unpriced and leaves them out of the cost. A group with no priced tokens has no cost, which is different from zero.

Fleet and Projects show each machine's and project's cost for the last 30 days, and a machine's or project's own page charts it by model. They read the same report as the Usage page, so the figures agree. Fleet and Projects stop reading it when the Cost column is hidden and the list isn't sorted by cost.

An admin can set a price for a model that isn't in the list. The hub keeps it in its settings under the model's name without a date, and [`pricedUsage`](../../apps/hub/src/usage/pricedUsage.ts) uses it at every speed and prompt size, in place of any price in `modelPrices.ts`. A blank cache price is the input price. So a price added to the list later doesn't change a cost that uses the admin's, and **Settings › Prices** and the note on Usage say that both exist.

To price a new model, add it to `modelPrices.ts`. The hub doesn't need to count sessions again unless the model charges by a prompt size other than those two steps, which needs a new step and a migration that sets `counted_chain` to null.

## Reading subscription limits

No provider has a public API for a subscription's limits, so the agent asks the program that is already signed in, as [T3 Code](https://github.com/pingdotgg/t3code) does. It runs `claude` with JSON input and sends a `get_usage` request, runs `codex app-server` and calls `account/rateLimits/read`, or runs `grok usage --json`. None of them starts a model turn. The program keeps its own sign-in, so the agent never reads, stores or sends a token. Each read starts the program, which writes the same files as whenever it starts and may refresh its own sign-in. Anthropic doesn't document `get_usage`, so the agent treats every field as optional and sends nothing it can't read. Codex includes the account's credits and available limit resets in the same reply, and the agent only reads them. It never sends the request that spends a reset. Claude Code and Grok Build don't report resets. The code is in [`apps/agent/src/limits`](../../apps/agent/src/limits/mod.rs).

Codex sells credits, which are a balance. Claude Code and Grok Build charge money for extra use, so their readings have `payAsYouGo` with the amount spent, any spending limit and the currency. It appears only for a Claude account that turned usage credits on, and a Grok account whose reply includes the spending.

Grok answers from a background service, and each `grok usage` starts its own and stops it before exiting. It has its own socket, so it doesn't touch a Grok session in use, and it stops at once if the agent gives up on the read. One read took 6 to 12 seconds, up to 4 seconds of processor time and about 350 MB of memory on Linux and macOS with Grok 2.0.25. Its limit covers a week or a month, so each account is read once an hour instead of every 10 minutes. The agent runs `grok whoami` first, which takes under a second, and goes no further when nobody is signed in.

The agent checks each Codex or Claude Code folder that had a session in the last week. Grok Build's sessions through T3 Code and the Cursor CLI are under `~/.cursor`, but its sign-in is in `$GROK_HOME` or `~/.grok`. When there was a session in the last week, the agent reads the limit of the account signed in there. It leaves out a folder with no plan limits, such as one that uses an API key, whose program is missing or signed out, or whose limits a team manages. A failed read keeps the last reading, and the agent logs the first failure until a read works again. Limits belong to session collection: turning off a tool for a machine, or running `fleetfrog deny sessions` there, stops them too.

An installed service searches the `PATH` it was given when it was installed. If `claude`, `codex` or `grok` moved since then, run `fleetfrog service install` again. The service doesn't inherit `GROK_HOME` from your shell, so it reads the account in `~/.grok` unless the service sets the variable.

A limit belongs to an account, not a machine. People in one workspace can each have their own limits, so the agent matches folders by workspace ID and email address together, or by user ID and email address for Grok. It sends the hub a SHA-256 hash of the two, never the address itself. A folder whose program doesn't report both is treated as an account of its own. Folders that share an account take turns 10 minutes apart, or an hour for Grok, and a machine that is offline doesn't hold its place in the queue. A folder whose read failed rests for 20 minutes, doubling to an hour, while the others carry on. A Grok folder already waits an hour.

The hub keeps this schedule and the agent keeps none, so reconnecting never brings a read forward. The agent reports each folder with the result of any read it just made. The hub answers with one folder to read now, or how long to wait before asking again. It saves the turn as it gives it, holding a lock for the owner, so two machines never get the same turn. The hub doesn't know a folder's account until its first read, so that read can come close to another machine's.

Refresh on the Usage page reads every account shown before it's due. For each account the hub picks one machine that is online and whose agent can refresh. It prefers a machine whose last read worked, then the one with the newest reading. The hub marks that folder on the machine's row and tells the agent to ask for its turn. The mark lasts two minutes and stops the account's other machines from reading it meanwhile. A turn the hub has given lasts one minute. Pressing Refresh again during either, or within a minute of the last read, starts nothing. The page shows ages in whole minutes, so an earlier read would still say "just now". A refreshed account's next scheduled read counts from the refresh. The hub sends the request only to agents that say they understand it.

The hub names the tools whose limits it can store when it configures an agent, because it rejects a whole report that names a tool it doesn't know. An agent whose hub names none sends only Codex and Claude Code.

The hub refuses limits wherever it refuses sessions, such as for a tool that is turned off or from a machine without an owner. The hub keeps the latest reading for each folder on its machine's row, and [reading limits](../../apps/hub/src/limits/machineLimits.ts) returns the newest one for each account from the last week. Agents send the provider's own name for a plan, and the hub [turns it into the public name](../../apps/hub/src/limits/planName.ts), so a new name doesn't need an agent update. Only the machine's owner can read the full report, including machine IDs and folder paths. Clients that can read sessions in all projects can use [`plan-limits`](../cli.md#sessions-and-usage) to read the limits without those details.

Limits never mix with cost. A percentage of a plan says nothing about dollars, and an estimated cost says nothing about how much of a plan is left.
