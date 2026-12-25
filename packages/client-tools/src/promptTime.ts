import type { PromptSteps, ToolStep } from "@fleetfrog/protocol/domain/history";

interface Span {
  readonly start: number | null;
  readonly end: number | null;
}

type Interval = readonly [start: number, end: number];

const asksThePerson = new Set([
  "AskUserQuestion",
  "ExitPlanMode",
  "question",
  "request_user_input",
]);

const runsASubagent = new Set(["Agent", "Task", "spawn_agent", "task", "wait_agent"]);

function waitsForThePerson({ name, failure }: ToolStep) {
  return asksThePerson.has(name) || failure?.outcome === "denied";
}

function intervals(spans: readonly Span[]) {
  return spans.flatMap(({ start, end }): Interval[] =>
    start === null || end === null ? [] : [[start, end]],
  );
}

function lengthCovered(spans: readonly Interval[]) {
  let length = 0;
  let reached = 0;

  for (const [start, end] of spans.toSorted(([left], [right]) => left - right)) {
    length += Math.max(0, end - Math.max(start, reached));
    reached = Math.max(reached, end);
  }

  return length;
}

export function timeTaken({ start, end }: Span) {
  return start === null || end === null || end <= start ? null : end - start;
}

function toolsIn({ steps }: PromptSteps["runs"][number]) {
  return steps.filter((step) => step.kind === "tool");
}

export function promptTime({ runs }: PromptSteps) {
  const [prompt, ...subagents] = runs;
  const { steps } = prompt;
  const durationMs = timeTaken(prompt);
  const tools = toolsIn(prompt);

  if (durationMs === null || intervals(steps).length === 0) {
    return { durationMs, time: null };
  }

  const covered: Interval[] = [];

  const uncoveredBy = (spans: readonly Span[]) => {
    const before = lengthCovered(covered);
    covered.push(...intervals(spans));

    return lengthCovered(covered) - before;
  };

  const askedByPromptMs = uncoveredBy(tools.filter(waitsForThePerson));

  const toolsMs = uncoveredBy(
    tools.filter((tool) => !waitsForThePerson(tool) && !runsASubagent.has(tool.name)),
  );

  const modelMs = uncoveredBy(steps.filter(({ kind }) => kind === "reply"));

  const askedBySubagentsMs = uncoveredBy(
    subagents.flatMap((run) => toolsIn(run).filter(waitsForThePerson)),
  );

  const subagentsMs = uncoveredBy([
    ...tools.filter(({ name }) => runsASubagent.has(name)),
    ...subagents,
  ]);

  return {
    durationMs,
    time: {
      modelMs,
      toolsMs,
      subagentsMs,
      personMs: askedByPromptMs + askedBySubagentsMs,
      otherMs: Math.max(0, durationMs - lengthCovered(covered)),
    },
  };
}
