import { Array as Arr, DateTime } from "effect";

import { demoAgents } from "./demoSessionData.ts";
import { digest } from "./demoWorld.ts";

import type { Event, HistoryTool, Usage } from "@fleetfrog/protocol/domain/history";

import type { DemoTurn } from "./demoSessionData.ts";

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

function between(low: number, high: number, ...seed: ReadonlyArray<string>) {
  const share = Number.parseInt(digest(...seed).slice(0, 8), 16) / 0xff_ff_ff_ff;

  return Math.round(low + share * (high - low));
}

function modelResponses({ id, agent, minutes, turns }: Recording) {
  const count =
    demoAgents[agent].tool === "grok-build"
      ? turns.length
      : Math.max(turns.length * 2, Math.round(minutes * 0.7));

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

function toolCall(tool: HistoryTool, command: string) {
  return tool === "codex"
    ? { name: "exec_command", body: JSON.stringify({ cmd: command }) }
    : { name: "Bash", body: JSON.stringify({ command }) };
}

function threadLookup(thread: string) {
  const call = `call_${digest(thread).slice(0, 20)}`;

  return [
    { kind: "call", call, name: "mcp__t3-code__orchestrator_capabilities", body: "{}" },
    {
      kind: "result",
      call,
      body: JSON.stringify({ parentThreadId: thread, inheritedProviderInstanceId: "claudeAgent" }),
    },
  ] as const;
}

export function demoTranscript(recording: Recording): ReadonlyArray<Event> {
  const { id, agent, folder, startedAt, minutes, turns, thread = null } = recording;
  const { tool, model } = demoAgents[agent];
  const responses = modelResponses(recording);

  const usages = {
    codex: codexUsage,
    "claude-code": claudeUsage,
    deepseek: responseUsage,
    "grok-build": responseUsage,
  }[tool](responses);

  const perTurn = Math.ceil(usages.length / turns.length);

  const events: Event[] = [{ kind: "session", at: null, model: null, turn: null, body: folder }];

  if (tool === "grok-build") {
    for (const usage of usages) {
      events.push({ at: null, model, turn: null, kind: "usage", ...usage });
    }
  }

  for (const [index, { prompt, steps = [], reply }] of turns.entries()) {
    const about = { at: null, model, turn: tool === "grok-build" ? null : `turn-${index + 1}` };

    const worked = steps.flatMap(({ command, output }, step) => {
      const call = `call_${digest(id, String(index), String(step)).slice(0, 20)}`;

      return [
        { ...about, kind: "call", call, ...toolCall(tool, command) } as const,
        { ...about, model: null, kind: "result", call, body: output } as const,
      ];
    });

    const lookup = index === 0 && thread !== null ? threadLookup(thread) : [];
    const looked = lookup.map((event) => ({ ...about, ...event }));

    events.push({ ...about, model: null, kind: "user", body: prompt });
    const answer = { ...about, kind: "assistant", body: reply } as const;

    if (tool === "grok-build") {
      events.push(...worked.filter(({ kind }) => kind === "call"), answer);
    } else {
      const reported = usages
        .slice(index * perTurn, (index + 1) * perTurn)
        .map((usage) => ({ ...about, kind: "usage", ...usage }) satisfies Usage);

      events.push(...looked, ...worked, ...reported, answer);
    }
  }

  const step = (minutes * 60_000) / events.length;

  return Arr.map(events, (event, index) => {
    if (tool === "grok-build" && event.kind !== "session" && event.kind !== "usage") {
      return { ...event, model: null };
    }

    return {
      ...event,
      at: DateTime.formatIso(DateTime.add(startedAt, { milliseconds: Math.round(index * step) })),
    };
  });
}
