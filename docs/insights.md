# Insights

To investigate a slowdown, choose a project and compare it with the previous period. Open a time or failure to see an example in [Sessions](sessions.md).

A turn runs from a prompt to the agent's reply or stop. FleetFrog adds up turns across agents, so two agents working together for a minute can contribute two minutes. Parallel tools count once within a turn, but each tool keeps its own time. Call times can include waiting for approval. FleetFrog leaves background calls out of timing because some logs only record when they launch.

Compare failures within one provider. A search with no matches can count as a failure, and some providers put a whole script into one call. Calls without a result don't affect the failure rate.

Model times include tools. Compare similar work, since a longer task can make a model look slower. Cost per prompt uses [estimated API prices](usage.md) and only includes prompts with complete usage for one model.

To find skills worth shortening, sort by total text. Filter by provider or machine if different skills share a name. A repeat can follow an earlier load outside the selected dates. Open one to check why the agent read it again.

Logs can omit skill loads or include extra text around the instructions. A change in size alone can't tell you whether the file changed. A missing skill may still be installed and in use.

Claude Code can add a shorter copy of a skill or send a brief reminder when you invoke it again. Both contribute to the text total. Compare full loads to see whether the instructions got shorter.
