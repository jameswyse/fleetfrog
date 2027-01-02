import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { execute, installationWithMachine } from "../client/testInstallation.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { recordLimits } from "../limits/machineLimits.ts";

import type { Schema } from "effect";

import type {
  ActivityPosition,
  HistoryOrigin,
  HistoryPosition,
} from "@fleetfrog/protocol/agent/history";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { HomeLimits } from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { SessionActivity } from "@fleetfrog/protocol/domain/sessionActivity";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { HistoryIngest } from "./historyIngest.ts";

export const folder = "/private-path/backend";
export const orchard = "remote:example.test/orchard";

export const origin = {
  folder,
  repository: { _tag: "Remote", host: "example.test", path: "orchard" },
  parent: null,
  forkedFrom: null,
} as const;

interface RecordingKey {
  readonly version: number;
  readonly tool: HistoryTool;
  readonly session: string;
  readonly subagent: string | null;
}

interface Upload extends RecordingKey {
  readonly target: number;
  readonly pieces: readonly string[];
  readonly position: HistoryPosition;
  readonly origin?: typeof HistoryOrigin.Encoded;
}

interface Work extends RecordingKey {
  readonly transcript: HistoryPosition;
  readonly rows: readonly SessionActivity[];
  readonly from?: ActivityPosition;
  readonly chain?: string;
  readonly events?: number;
}

const unread = { reader: 1, events: 0, rows: 0, chain: "" };

function uploads(ingest: HistoryIngest["Service"]) {
  return {
    positions: ingest.positions,
    titles: ingest.saveTitles,
    closeMissing: ingest.closeMissing,
    activity: (
      machine: MachineId,
      { from = unread, chain = "a".repeat(32), events, ...work }: Work,
    ) =>
      ingest.saveActivity(machine, {
        ...work,
        from,
        to: {
          reader: from.reader,
          events: events ?? work.transcript.pieces,
          rows: from.rows + work.rows.length,
          chain,
        },
      }),
    append: (machine: MachineId, { position, origin: place = origin, ...batch }: Upload) =>
      ingest.append(
        machine,
        position.pieces === 0
          ? { _tag: "Start", ...batch, origin: place }
          : { _tag: "Continue", ...batch, position },
      ),
    position: (machine: MachineId, { session, subagent, ...key }: RecordingKey) =>
      ingest.positions(machine, { ...key, sessions: [{ session, subagent }] }).pipe(
        Effect.map((reply) => {
          if (reply._tag !== "Positions") {
            return reply;
          }

          const [position] = reply.positions;
          assert(position !== undefined);

          return position === null
            ? ({ _tag: "Held" } as const)
            : ({ _tag: "Position", position } as const);
        }),
      ),
  };
}

export const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { signIn, grant, scan, setSessionAccess } = hub;
  const owner = yield* signIn("owner");
  const editor = yield* grant(owner, "edit");
  const reader = yield* grant(owner, "read");
  const project = randomUUID();
  yield* scan("orchard");

  const create = Effect.fnUntraced(function* (
    projectId: string,
    client: typeof editor.client = editor.client,
    key: string = orchard,
  ) {
    yield* execute(client, {
      _tag: "Create",
      projectId,
      name: "Orchard",
      commandId: randomUUID(),
    });
    yield* execute(client, {
      _tag: "Link",
      projectId,
      linkId: randomUUID(),
      commandId: randomUUID(),
      key,
      purpose: "API",
    });
  });

  yield* create(project);

  const session = SessionId.make(randomUUID());
  const key = { version: 4, tool: "codex", session, subagent: null } as const;
  const position = { pieces: 0, chain: "" };
  yield* setSessionAccess(owner, reader.id, true);

  return {
    ...hub,
    history: uploads(hub.history),
    reportLimits: (homes: readonly HomeLimits[]) =>
      recordLimits({ machine: hub.machineId, homes, online: new Set([hub.machineId]) }).pipe(
        Effect.provide(hub.database),
        Effect.provideService(AuthSettingsStore, hub.auth),
        Effect.provide(ChangeNotices.layer),
      ),
    owner,
    editor,
    reader,
    project,
    create,
    key,
    claude: { ...key, tool: "claude-code" } as const,
    position,
  };
});

export const common = { at: null, turn: null, model: null };
export const line = (event: Schema.JsonObject) => JSON.stringify(event) + "\n";
export const header = line({ ...common, kind: "session", body: folder });

export const call = line({
  ...common,
  kind: "call",
  body: "test --revision=1",
  call: "one",
  name: "exec_command",
});

export const correction = line({
  ...common,
  kind: "assistant",
  body: "Corrected to revision two.",
});

export const claudeResponse = (message: string, at: string, output: number) =>
  line({
    ...common,
    at,
    kind: "usage",
    model: "heron",
    request: "request-" + message,
    claude: {
      message,
      uncached: 10,
      cached: 100,
      cacheWrite: 5,
      output,
      reasoning: null,
    },
    last: null,
    total: null,
  });

export const withEarlierClaudeUsage = Effect.fnUntraced(function* (
  hub: Effect.Success<typeof setup>,
) {
  yield* hub.history.append(hub.machineId, {
    ...hub.claude,
    position: hub.position,
    target: 2,
    pieces: [header, claudeResponse("earlier", "2026-05-28T10:07:00Z", 5)],
  });
  yield* hub.usageCounter.countStale;
  yield* SqlClient.SqlClient.use(
    (sql) => sql`update claude_collection set observed_at='2026-07-10T10:00:00Z'`,
  ).pipe(Effect.provide(hub.database));
});

export const counts = { input: 40, cached: 12, output: 20, reasoning: 4 };

export const usage = line({
  ...common,
  at: "2026-06-03T10:00:00Z",
  kind: "usage",
  model: "swift",
  last: counts,
  total: counts,
  request: null,
});

export const tokens = { input: 28, cacheRead: 12, cacheWrite: 0, output: 20, reasoning: 4 };

export const usageRead = {
  from: "2026-06-01",
  to: "2026-06-30",
  timeZone: "UTC",
  by: "project",
} as const;

export const readTokens = Effect.fnUntraced(function* (
  { usageCounter }: Pick<Effect.Success<typeof setup>, "usageCounter">,
  client: Client,
  filters: UsageFilters = {},
) {
  yield* usageCounter.countStale;

  return (yield* client("Usage", { ...usageRead, ...filters })).groups;
});
