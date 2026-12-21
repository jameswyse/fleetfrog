import { createHash } from "node:crypto";

import { Array, Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import {
  HistoryBatch,
  HistoryKey,
  HistoryPosition,
  HistoryReply,
  HistorySource,
  HistorySourceRequest,
} from "@fleetfrog/protocol/agent/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { Event, NativeSessionId, SessionId } from "@fleetfrog/protocol/domain/history";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { diagnostic } from "../hubTracing.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { historyProjects } from "../projects/projectAccess.ts";
import { projectSnapshot } from "../projects/projectSnapshot.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { sourceExclusions } from "./manageHistory.ts";

import type { SourceId } from "@fleetfrog/protocol/agent/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const denied = HistoryReply.cases.Denied.make({});
const held = HistoryReply.cases.Held.make({});

const decodeSourceRequest = Schema.decodeUnknownOption(HistorySourceRequest);

class InvalidSource extends Schema.TaggedError<InvalidSource, { readonly brand: unique symbol }>()(
  "InvalidSource",
  {},
) {}
const unavailable = HistoryReply.cases.Unavailable.make({});
const empty = { pieces: 0, chain: "" };
const position = (value: HistoryPosition) => HistoryReply.cases.Position.make({ position: value });

const decodeSession = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...HistoryPosition.fields,
      project: Schema.NullOr(Schema.String),
      claudeSession: Schema.NullOr(NativeSessionId),
      events: Count,
      pending: Count,
    }),
  ),
);

const decodeSource = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...HistorySource.fields, repository: Schema.NonEmptyString })),
);

const decodeFolders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ path: Schema.String })),
);

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Event), {
  onExcessProperty: "error",
});

const maxEventBytes = 64 * 1024 * 1024;

function claudeSessionId(native: typeof NativeSessionId.Type) {
  const bytes = createHash("sha256")
    .update("fleetfrog:claude-code:" + native)
    .digest();

  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x80;
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80;

  const hex = bytes.toString("hex", 0, 16);

  return SessionId.make(
    [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
      "-",
    ),
  );
}

const sourceFor = Effect.fnUntraced(function* (machine: MachineId, source: typeof SourceId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [grant] =
    yield* sql`select s.owner,u.email as account,s.tool,s.project,s.folder,s.conflicts,s.repository
 from history_sources s join users u on u.id=s.owner join machines m on m.id=s.machine
 cross join history_access a
 where s.id=${source} and s.active and s.machine=${machine} and not a.quarantined
 for share`.pipe(Effect.flatMap(decodeSource));

  return grant ?? null;
});

const receive = Effect.fnUntraced(function* (machine: MachineId, key: HistoryKey | HistoryBatch) {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* sourceFor(machine, key.source);

  if (!source || source.tool !== (key.version === 2 ? "codex" : key.tool)) {
    return denied;
  }

  const { owner, project } = source;
  const claudeSession = source.tool === "claude-code" ? key.session : null;

  const session =
    claudeSession === null ? SessionId.make(key.session) : claudeSessionId(claudeSession);

  if ("pieces" in key) {
    yield* sql`insert into history_sessions(owner,session,project,source,machine,target,claude_session)
     values (${owner},${session},${project},${key.source},${machine},${key.target},${claudeSession})
     on conflict(owner,session) do update set target=excluded.target
     where history_sessions.project=excluded.project and history_sessions.target<excluded.target
       and history_sessions.claude_session is not distinct from excluded.claude_session`;
  }

  const [row] =
    yield* sql`select project,claude_session as "claudeSession",pieces,chain,events,pending from history_sessions
 where owner=${owner} and session=${session} for update`.pipe(Effect.flatMap(decodeSession));

  if (!row) {
    return position(empty);
  }

  if (row.project !== project || row.claudeSession !== claudeSession) {
    return held;
  }

  const current = { pieces: row.pieces, chain: row.chain };

  if (!("pieces" in key)) {
    return position(current);
  }

  const start = key.position;

  const end = {
    pieces: start.pieces + key.pieces.length,
    chain: key.pieces.reduce(
      (hash, piece) => createHash("sha256").update(hash).update(piece).digest("hex"),
      start.chain,
    ),
  };

  if (current.pieces === end.pieces && current.chain === end.chain) {
    return position(current);
  }

  if (current.pieces !== start.pieces || current.chain !== start.chain) {
    return yield* Effect.fail(held);
  }

  let pending = row.pending;
  let ordinal = row.events;
  let index = row.pieces;
  const rows = [];

  for (const piece of key.pieces) {
    index++;
    const length = Buffer.byteLength(piece);

    if (pending + length > maxEventBytes) {
      return yield* Effect.fail(held);
    }

    if (!piece.endsWith("\n")) {
      yield* sql`insert into history_parts(owner,session,piece,data) values(${owner},${session},${index},${piece})`;
      pending += length;
      continue;
    }

    let line = piece;

    if (pending > 0) {
      const [part] = yield* sql`select string_agg(data,'' order by piece) as prefix
       from history_parts where owner=${owner} and session=${session}`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ prefix: Schema.String }))),
        ),
      );

      if (!part || Buffer.byteLength(part.prefix) !== pending) {
        return yield* Effect.fail(held);
      }

      line = part.prefix + piece;
      yield* sql`delete from history_parts where owner=${owner} and session=${session}`;
      pending = 0;
    }

    const event = yield* decodeEvent(line).pipe(Effect.mapError(() => held));

    if (
      event.kind === "usage" &&
      ((event.claude !== undefined) !== (source.tool === "claude-code") ||
        (event.claude && (event.total !== null || event.last !== null)))
    ) {
      return yield* Effect.fail(held);
    }

    if ((ordinal === 0) !== (event.kind === "session")) {
      return yield* Effect.fail(held);
    }

    const { body, ...details } = "body" in event ? event : { ...event, body: null };
    rows.push({
      owner,
      session,
      ordinal: ordinal++,
      kind: event.kind,
      body,
      details: JSON.stringify(details),
    });
  }

  if (ordinal > key.target || (ordinal === key.target && pending > 0)) {
    return yield* Effect.fail(held);
  }

  if (Array.isArrayNonEmpty(rows)) {
    yield* sql`insert into history_events ${sql.insert(rows)}`;
  }

  yield* sql`update history_sessions set pieces=${end.pieces},chain=${end.chain},events=${ordinal},
 pending=${pending} where owner=${owner} and session=${session}`;

  return position(end);
});

function recordOutcome(reply: HistoryReply | HistorySource | null) {
  if (reply === null) {
    return Effect.annotateCurrentSpan("fleetfrog.outcome", "Denied");
  }

  return "_tag" in reply && reply._tag !== "Position"
    ? Effect.annotateCurrentSpan("fleetfrog.outcome", reply._tag)
    : Effect.void;
}

function unavailableSource(reason: "Invalid" | "Unavailable") {
  return Effect.annotateCurrentSpan("fleetfrog.outcome", reason).pipe(Effect.as(unavailable));
}

type Receive = (machine: MachineId, payload: unknown) => Effect.Effect<HistoryReply>;

export class HistoryIngest extends Context.Service<
  HistoryIngest,
  {
    readonly source: (
      machine: MachineId,
      payload: unknown,
    ) => Effect.Effect<HistorySource | null | typeof unavailable>;
    readonly position: Receive;
    readonly append: Receive;
  }
>()("fleetfrog/HistoryIngest") {
  static readonly layer = Layer.effect(
    HistoryIngest,
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      const feed = yield* FleetFeed;
      const sql = yield* SqlClient.SqlClient;
      const permits = yield* Semaphore.make(2);

      const handler = (schema: typeof HistoryKey | typeof HistoryBatch): Receive =>
        Effect.fn(
          schema === HistoryKey ? "History.position" : "History.append",
          diagnostic("history"),
        )(
          function* (machine, payload) {
            const key = yield* Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
              payload,
            ).pipe(Effect.mapError(() => denied));

            if (
              "pieces" in key &&
              (Buffer.byteLength(JSON.stringify(key)) > 16 * 1024 ||
                key.pieces.some(
                  (piece) =>
                    !piece.isWellFormed() ||
                    piece.includes("\0") ||
                    Buffer.byteLength(piece) > 4096 ||
                    piece.slice(0, -1).includes("\n"),
                ))
            ) {
              return denied;
            }

            return yield* receive(machine, key).pipe(
              sql.withTransaction,
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.withTracerEnabled(false),
              Effect.withSpan("History.transaction", diagnostic("history")),
              permits.withPermits(1),
            );
          },
          Effect.catchTags({
            Denied: () => Effect.succeed(denied),
            Held: () => Effect.succeed(held),
          }),
          Effect.catchTag(["SqlError", "SchemaError"], (error) =>
            logStorageFailure(error).pipe(Effect.as(unavailable)),
          ),
          Effect.tap(recordOutcome),
        );

      return HistoryIngest.of({
        source: Effect.fn("History.source", diagnostic("history"))(
          function* (machine, payload) {
            const input = decodeSourceRequest(payload);

            if (Option.isNone(input)) {
              return yield* new InvalidSource();
            }

            const { source } = input.value;

            const approval = sourceFor(machine, source).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            );

            const grant = yield* approval;

            if (!grant) {
              return null;
            }

            yield* store.available;
            const fleet = yield* feed.fresh;

            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const current = yield* approval;

                if (!current || current.owner !== grant.owner) {
                  return null;
                }

                const projects = yield* historyProjects(current.owner).pipe(
                  Effect.provideService(SqlClient.SqlClient, sql),
                );

                const conflicts = sourceExclusions(
                  projectSnapshot(projects, fleet, "all"),
                  machine,
                  current,
                );

                if (!conflicts) {
                  return null;
                }

                const nested = yield* sql`select path from checkouts
              where machine_id=${machine} and starts_with(path, ${current.folder + "/"}) order by path`.pipe(
                  Effect.flatMap(decodeFolders),
                );

                return {
                  owner: current.owner,
                  account: current.account,
                  project: current.project,
                  folder: current.folder,
                  tool: current.tool,
                  conflicts: Array.dedupe([
                    ...current.conflicts,
                    ...nested.map(({ path }) => path),
                    ...conflicts,
                  ]).toSorted(),
                };
              }),
            );
          },
          Effect.withTracerEnabled(false),
          Effect.tap(recordOutcome),
          Effect.catchTag("InvalidSource", () => unavailableSource("Invalid")),
          Effect.catchTag(["SqlError", "SchemaError"], (error) =>
            logStorageFailure(error).pipe(Effect.andThen(unavailableSource("Unavailable"))),
          ),
          Effect.catchTag("ProjectsUnavailable", (error) =>
            Effect.logError("History source lookup failed", error._tag).pipe(
              Effect.andThen(unavailableSource("Unavailable")),
            ),
          ),
        ),
        position: handler(HistoryKey),
        append: handler(HistoryBatch),
      });
    }),
  );
}
