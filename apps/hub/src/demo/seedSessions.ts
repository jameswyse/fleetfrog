import { Array as Arr, DateTime, Effect, Schema } from "effect";

import { HistoryTool, NativeSessionId, SubagentId } from "@fleetfrog/protocol/domain/history";

import { HistoryIngest } from "../history/historyIngest.ts";
import { toolFailure } from "../history/toolFailure.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { demoPastedSession } from "./demoPastedSession.ts";
import { demoAgents, demoSessions, demoToolVersion } from "./demoSessionData.ts";
import { demoSessionId, demoThreadId } from "./demoT3Code.ts";
import { demoTranscript } from "./demoTranscript.ts";
import { digest, uuidFrom } from "./demoWorld.ts";

import type { HistoryOrigin } from "@fleetfrog/protocol/agent/history";
import type { Event } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";

import type { DemoMachineKey } from "./demoFleetData.ts";
import type { DemoEarlierCopy, DemoSession } from "./demoSessionData.ts";
import type { DemoWorld } from "./demoWorld.ts";

const piecesPerBatch = 64;

interface Upload {
  readonly machineId: MachineId;
  readonly tool: HistoryTool;
  readonly session: typeof NativeSessionId.Type;
  readonly subagent: typeof SubagentId.Type | null;
  readonly origin: HistoryOrigin & { readonly folder: string };
  readonly branch: string;
  readonly events: ReadonlyArray<Event>;
  readonly version: string | undefined;
}

const Edit = Schema.fromJsonString(
  Schema.Struct({
    file_path: Schema.String,
    old_string: Schema.optionalKey(Schema.String),
    new_string: Schema.optionalKey(Schema.String),
    content: Schema.optionalKey(Schema.String),
  }),
);

const lines = (text = "") => (text === "" ? 0 : text.split("\n").length);

function changedFile(body: string) {
  const edit = Schema.decodeSync(Edit)(body);

  return {
    path: edit.file_path,
    added: lines(edit.new_string ?? edit.content),
    removed: lines(edit.old_string),
  };
}

function activityOf(events: ReadonlyArray<Event>, folder: string): ReadonlyArray<SessionActivity> {
  const failures = new Map(
    events.flatMap((event) => {
      const failure = event.kind === "result" ? toolFailure(event.body) : null;

      return event.kind === "result" && failure !== null ? [[event.call, failure]] : [];
    }),
  );

  return events.flatMap((event, ordinal): ReadonlyArray<SessionActivity> => {
    if (event.kind === "user") {
      const [answers] = Arr.span(events.slice(ordinal + 1), ({ kind }) => kind !== "user");
      const until = answers.at(-1)?.at ?? null;

      return [
        {
          kind: "turn",
          key: event.turn ?? `run-${ordinal}`,
          event: ordinal,
          ...(event.at !== null && { at: event.at }),
          ...(until !== null && { until }),
          outcome: answers.some(({ kind }) => kind === "assistant") ? "finished" : "interrupted",
        },
      ];
    }

    if (event.kind !== "call") {
      return [];
    }

    const step = { kind: "tool", key: event.call, event: ordinal } as const;
    const failure = failures.get(event.call);

    if (failure !== undefined) {
      return [
        {
          ...step,
          outcome: failure.outcome,
          ...(failure.exitCode !== null && { exitCode: failure.exitCode }),
        },
      ];
    }

    const file = event.name === "Edit" || event.name === "Write" ? changedFile(event.body) : null;

    return file === null
      ? []
      : [
          {
            ...step,
            ...(event.at !== null && { at: event.at }),
            outcome: "ok",
            files: [{ ...file, path: `${folder}/${file.path}` }],
          },
        ];
  });
}

const branchTools: ReadonlySet<HistoryTool> = new Set(["claude-code", "codex"]);

function settingsOf({ tool, branch, version, events }: Upload): ReadonlyArray<SessionActivity> {
  const at = events.find((event) => event.at !== null)?.at ?? null;

  const settings = {
    ...(branchTools.has(tool) && { branch }),
    ...(version !== undefined && { version }),
  };

  return at === null || Object.keys(settings).length === 0
    ? []
    : [{ kind: "settings", key: at, at, ...settings }];
}

const upload = Effect.fnUntraced(function* (item: Upload) {
  const { machineId, events, origin, tool, session, subagent } = item;
  const recording = { tool, session, subagent };
  const history = yield* HistoryIngest;
  const target = events.length;
  let position = { pieces: 0, chain: "" };

  for (const batch of Arr.chunksOf(events, piecesPerBatch)) {
    const pieces = batch.map((event) => JSON.stringify(event) + "\n");
    const shared = { version: 4, ...recording, target, pieces };

    const reply = yield* history.append(
      machineId,
      position.pieces === 0
        ? { _tag: "Start", ...shared, origin }
        : { _tag: "Continue", ...shared, position },
    );

    if (reply._tag !== "Position") {
      return yield* Effect.die(new Error(`The hub refused a demo session: ${reply._tag}`));
    }

    ({ position } = reply);
  }

  const rows = [...settingsOf(item), ...activityOf(events, origin.folder)];
  const read = { reader: 1, events: 0, rows: 0, chain: "" };

  const activity = yield* history.saveActivity(machineId, {
    version: 4,
    ...recording,
    transcript: position,
    from: read,
    to: { ...read, events: target, rows: rows.length, chain: digest(position.chain).slice(0, 32) },
    rows,
  });

  if (activity._tag !== "Position") {
    return yield* Effect.die(new Error(`The hub refused a demo session's work: ${activity._tag}`));
  }

  return undefined;
});

function placeOf(world: DemoWorld, { machine, repository }: DemoSession) {
  const found = world.machines
    .find(({ spec }) => spec.key === machine)
    ?.repositories.find(({ remote }) => remote.spec.key === repository);

  if (found === undefined) {
    throw new Error(`The demo has no copy of ${repository} on ${machine}.`);
  }

  return { folder: found.main.path, repository: found.remote.identity };
}

function eventsBeforeCopy(
  events: ReadonlyArray<Event>,
  { turns, interruptedPrompt }: DemoEarlierCopy,
): ReadonlyArray<Event> {
  const prompts = events.flatMap(({ kind, at, turn }, index) =>
    kind === "user" ? [{ at, turn, index }] : [],
  );

  const next = prompts[turns];

  if (next === undefined) {
    throw new Error(`The demo session has no prompt after its first ${turns}.`);
  }

  const { at, turn, index } = next;

  return [
    ...events.slice(0, index),
    { at, model: null, turn: `${turn}-interrupted`, kind: "user", body: interruptedPrompt },
  ];
}

export const seedSessions = Effect.fn("seedSessions")(function* ({
  world,
  machineIds,
}: {
  readonly world: DemoWorld;
  readonly machineIds: ReadonlyMap<DemoMachineKey, MachineId>;
}) {
  const machines = yield* MachineStore;
  const now = yield* DateTime.now;

  const uploads = [...demoSessions, demoPastedSession].flatMap((demo): ReadonlyArray<Upload> => {
    const { machine, agent, hoursAgo, minutes, turns, helper, handovers = [], earlierCopy } = demo;
    const machineId = machineIds.get(machine);

    if (machineId === undefined) {
      return [];
    }

    const id = demoSessionId(demo);
    const { tool } = demoAgents[agent];
    const place = placeOf(world, demo);
    const hoursAway = turns.reduce((sum, turn) => sum + (turn.hoursAway ?? 0), 0);

    const startedAt = DateTime.subtract(now, {
      minutes: Math.round((hoursAgo + hoursAway) * 60) + minutes,
    });

    const { branch = "main" } = demo;

    const recording = {
      machineId,
      tool,
      branch,
      version: demoToolVersion(machine, tool),
      session: NativeSessionId.make(id),
    };

    const thread = demo.thread === undefined ? null : demoThreadId(demo);
    const copied = NativeSessionId.make(uuidFrom("copy", id));

    const events = demoTranscript({
      id,
      agent,
      folder: place.folder,
      startedAt,
      minutes,
      turns,
      thread,
    });

    return [
      ...(earlierCopy === undefined
        ? []
        : [
            {
              ...recording,
              session: copied,
              subagent: null,
              origin: { ...place, parent: null, forkedFrom: null },
              events: eventsBeforeCopy(events, earlierCopy),
            },
          ]),
      {
        ...recording,
        subagent: null,
        origin: {
          ...place,
          parent: null,
          forkedFrom: earlierCopy === undefined ? null : copied,
        },
        events,
      },
      ...(helper === undefined
        ? []
        : [
            {
              ...recording,
              subagent: SubagentId.make(`agent-${id.slice(0, 8)}`),
              origin: { ...place, parent: recording.session, forkedFrom: null },
              events: demoTranscript({
                id: `${id}-helper`,
                agent,
                folder: place.folder,
                startedAt: DateTime.add(startedAt, { seconds: 65 }),
                minutes: 6,
                turns: [helper],
              }),
            },
          ]),
      ...handovers.map(({ after, turn, ...handover }): Upload => {
        const handedOver = uuidFrom("handover", id, String(after));

        return {
          machineId,
          branch,
          tool: demoAgents[handover.agent].tool,
          version: demoToolVersion(machine, demoAgents[handover.agent].tool),
          session: NativeSessionId.make(handedOver),
          subagent: null,
          origin: { ...place, parent: null, forkedFrom: null },
          events: demoTranscript({
            ...handover,
            id: handedOver,
            folder: place.folder,
            startedAt: DateTime.add(startedAt, { minutes: after }),
            turns: [
              {
                ...turn,
                prompt: `[T3 Code: the agent in T3 thread "${thread}" sent this message, not the user.]\n\n${turn.prompt}`,
              },
            ],
          }),
        };
      }),
    ];
  });

  yield* Effect.forEach(uploads, upload, { discard: true });

  for (const machineId of machineIds.values()) {
    yield* machines.recordCollectionCounts({
      machineId,
      counts: HistoryTool.literals.map((tool) => {
        const collected = uploads.filter(
          (item) => item.machineId === machineId && item.tool === tool,
        ).length;

        return { tool, found: collected, collected };
      }),
    });
  }
});
