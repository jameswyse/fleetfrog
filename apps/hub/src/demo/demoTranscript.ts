import { DateTime } from "effect";

import { demoAgents } from "./demoSessionData.ts";
import { digest } from "./demoWorld.ts";

import type { Event, HistoryTool, Usage } from "@fleetfrog/protocol/domain/history";

import type { DemoStep, DemoTurn } from "./demoSessionData.ts";

interface Recording {
  readonly id: string;
  readonly agent: keyof typeof demoAgents;
  readonly folder: string;
  readonly startedAt: DateTime.Utc;
  readonly minutes: number;
  readonly turns: ReadonlyArray<DemoTurn>;
  readonly thread?: string | null;
}

interface Response {
  readonly id: string;
  readonly cached: number;
  readonly added: number;
  readonly output: number;
  readonly reasoning: number;
}

const openingContext = 18_000;
const shareWorked = 0.75;

function between(low: number, high: number, ...seed: ReadonlyArray<string>) {
  const share = Number.parseInt(digest(...seed).slice(0, 8), 16) / 0xff_ff_ff_ff;

  return Math.round(low + share * (high - low));
}

function modelResponses(id: string, count: number) {
  let context = openingContext;

  return Array.from({ length: count }, (_, index): Response => {
    const seed = `${id}-${index}`;
    const cached = index === 0 ? 0 : context;
    const added = index === 0 ? openingContext : between(900, 5_200, seed, "added");
    const output = between(180, 2_600, seed, "output");

    context += index === 0 ? output : added + output;

    return {
      id: digest(seed).slice(0, 24),
      cached,
      added,
      output,
      reasoning: Math.round(output * 0.4),
    };
  });
}

function claudeUsage(responses: ReadonlyArray<Response>) {
  return responses.map(({ id, cached, added, output, reasoning }) => ({
    request: `req_${id}`,
    claude: { message: `msg_${id}`, uncached: 12, cached, cacheWrite: added, output, reasoning },
    last: null,
    total: null,
  }));
}

function responseUsage(responses: ReadonlyArray<Response>) {
  return responses.map(({ id, cached, added, output }) => ({
    request: null,
    response: { message: id, uncached: added, cached, cacheWrite: null, output, reasoning: null },
    last: null,
    total: null,
  }));
}

function codexUsage(responses: ReadonlyArray<Response>) {
  let total = { input: 0, cached: 0, output: 0, reasoning: 0 };

  return responses.map(({ cached, added, output, reasoning }) => {
    const last = { input: cached + added, cached, output, reasoning };

    total = {
      input: total.input + last.input,
      cached: total.cached + cached,
      output: total.output + output,
      reasoning: total.reasoning + reasoning,
    };

    return { request: null, last, total };
  });
}

function toolCall(tool: HistoryTool, step: DemoStep) {
  if ("name" in step) {
    return { name: step.name, body: JSON.stringify(step.input) };
  }

  return tool === "codex"
    ? { name: "exec_command", body: JSON.stringify({ cmd: step.command }) }
    : { name: "Bash", body: JSON.stringify({ command: step.command }) };
}

function shareOut<Item>(items: ReadonlyArray<Item>, weights: ReadonlyArray<number>) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const spare = items.length - total;
  let taken = 0;
  let passed = 0;

  return weights.map((weight) => {
    passed += weight;
    const end = passed + Math.floor((spare * passed) / total);
    const share = items.slice(taken, end);
    taken = end;

    return share;
  });
}

interface Moment {
  readonly event: Event;
  readonly after: number;
}

function threadLookup(thread: string): DemoStep {
  return {
    name: "mcp__t3-code__orchestrator_capabilities",
    input: {},
    output: JSON.stringify({ parentThreadId: thread, inheritedProviderInstanceId: "claudeAgent" }),
    weight: 0.1,
  };
}

export function demoTranscript(recording: Recording): ReadonlyArray<Event> {
  const { id, agent, folder, startedAt, minutes, thread = null } = recording;
  const { tool, model } = demoAgents[agent];

  const at = DateTime.formatIso(startedAt);
  const events: Event[] = [{ kind: "session", at, model: null, turn: null, body: folder }];

  if (tool === "grok-build") {
    const reports = responseUsage(modelResponses(id, recording.turns.length));

    for (const [index, usage] of reports.entries()) {
      const minutesSpent = (minutes * (index + 1)) / reports.length;
      const finished = DateTime.formatIso(DateTime.add(startedAt, { minutes: minutesSpent }));
      events.push({ at: finished, model, turn: null, kind: "usage", ...usage });
    }

    const about = { at: null, model: null, turn: null };

    for (const { prompt, steps = [], reply } of recording.turns) {
      events.push({ ...about, kind: "user", body: prompt });

      for (const step of steps) {
        events.push({
          ...about,
          kind: "call",
          call: `grok:${events.length}`,
          ...toolCall(tool, step),
        });
      }

      events.push({ ...about, kind: "assistant", body: reply });
    }

    return events;
  }

  const turns = recording.turns.map((turn, index) =>
    index === 0 && thread !== null
      ? { ...turn, steps: [threadLookup(thread), ...(turn.steps ?? [])] }
      : turn,
  );

  const needed = turns.reduce((sum, { steps = [] }) => sum + steps.length + 1, 0);
  const responses = modelResponses(id, Math.max(needed, Math.round(minutes * 0.7)));

  const report = { codex: codexUsage, "claude-code": claudeUsage, deepseek: responseUsage }[tool];

  const usages = shareOut<Pick<Usage, "request" | "claude" | "response" | "last" | "total">>(
    report(responses),
    turns.map(({ steps = [] }) => steps.length + 1),
  );

  const worked = turns.map(({ prompt, steps = [], reply }, index): ReadonlyArray<Moment> => {
    const about = { at, model, turn: `turn-${digest(id).slice(0, 8)}-${index + 1}` };

    const reports = shareOut(
      usages[index] ?? [],
      [...steps, reply].map(() => 1),
    );

    const respond = (
      step: number,
      said: ReadonlyArray<Event>,
      asked: ReadonlyArray<Event>,
    ): ReadonlyArray<Moment> => {
      const reported = (reports[step] ?? []).map(
        (usage) =>
          ({
            ...about,
            kind: "usage",
            ...usage,
            ...(agent === "sol" && { speed: "fast" }),
          }) satisfies Usage,
      );

      const writing = (part: number) =>
        between(20, 60, id, String(index), String(step), String(part), "writing") / 10;

      const earlier = reported.slice(0, -1);
      const last = reported.slice(-1);

      const written =
        tool === "deepseek" ? [...said, ...last, ...asked] : [...said, ...asked, ...last];

      return [
        ...earlier.map((event, part) => ({ event, after: writing(part + 1) })),
        ...written.map((event, part) => ({ event, after: part === 0 ? writing(0) : 0 })),
      ];
    };

    return [
      { event: { ...about, model: null, kind: "user", body: prompt }, after: 0 },
      ...steps.flatMap((step, position) => {
        const call = `call_${digest(id, String(index), String(position)).slice(0, 20)}`;

        return [
          ...respond(
            position,
            step.note === undefined ? [] : [{ ...about, kind: "assistant", body: step.note }],
            [{ ...about, kind: "call", call, ...toolCall(tool, step) }],
          ),
          {
            event: { ...about, model: null, kind: "result", call, body: step.output } as const,
            after: step.weight ?? between(5, 80, call, "running") / 10,
          },
        ];
      }),
      ...respond(steps.length, [{ ...about, kind: "assistant", body: reply }], []),
    ];
  });

  const length = minutes * 60_000;
  const work = worked.flat().reduce((sum, { after }) => sum + after, 0);
  const wait = (length * (1 - shareWorked)) / turns.length;
  let passed = 0;

  for (const [index, moments] of worked.entries()) {
    passed += (turns[index]?.hoursAway ?? 0) * 3_600_000;

    for (const { event, after } of moments) {
      passed += (after * length * shareWorked) / work;

      events.push({
        ...event,
        at: DateTime.formatIso(DateTime.add(startedAt, { milliseconds: Math.round(passed) })),
      });
    }

    passed += wait;
  }

  return events;
}
