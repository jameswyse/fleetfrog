# Insights

Choose a period and narrow it to a project or provider. Each report keeps your selection, including when you follow the link to [Usage](usage.md). Changes compare the same number of days immediately before your selection.

For Today, 7, 30 and 90 days, Insights can show the last report while it updates, even after a hub update. If a calculation has changed, that section waits for new figures. When the hub starts and just after midnight in your time zone, it prepares the reports you opened in the past week. Filters and custom dates always run a new report.

[Sessions](sessions.md) counts each conversation active in the period once, even if it has several copies. Open Sessions from the activity totals to see those conversations for the same dates and filters. The link is unavailable when you filter by model or repository.

Time worked adds up the time agents spent responding to prompts within the period. A model filter selects sessions with recorded usage for that model. Their working time can include other models.

To investigate a slowdown, open a time or failure to see an example in Sessions.

A turn runs from a prompt to the agent's reply or stop. FleetFrog adds up turns across agents, so two agents working together for a minute can contribute two minutes. Parallel tools count once within a turn, but each tool keeps its own time. Call times can include waiting for approval. FleetFrog leaves background calls out of timing because some logs only record when they launch.

Compare failures within one provider. A search with no matches can count as a failure, and some providers put a whole script into one call. The failure and refusal rates use calls with a known outcome. In the `insights-show` tool, the refusal rate is `denied / (calls - unknown)` when the report includes successful calls. When a timed-out call has a recorded duration, Sessions and `fleetfrog insights failures` show how long it ran.

Model times include tools. Compare similar work, since a longer task can make a model look slower. Cost per prompt uses [estimated API prices](usage.md) and only includes prompts with complete usage for one model.

To find skills worth shortening, sort by total text. Filter by provider or machine if different skills share a name. Size changes compare the first and latest full loads when all full loads come from one provider. Open a repeat to see why the agent read the skill again. The original load can predate the selected period.

Logs can omit skill loads or include extra text around the instructions. A change in size alone can't tell you whether the file changed. A missing skill may still be installed and in use.

After you update the hub and agent, the agent rereads the Claude logs still on that machine. Sizes for earlier sessions appear as it works. If the log is gone, the hub keeps what it already knows.

Claude can add a shorter copy of a skill or send a brief reminder when you invoke it again. Both contribute to the text total. Compare full loads to see whether the instructions got shorter.
