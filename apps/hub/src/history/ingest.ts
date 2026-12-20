import { createHash } from "node:crypto";

import { Array, Cause, Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import {
  HistoryBatch,
  HistoryKey,
  HistoryPosition,
  HistoryReply,
  HistorySource,
  SourceId,
} from "@fleetfrog/protocol/agent/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { Event } from "@fleetfrog/protocol/domain/history";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ActiveProjects } from "../projects/active.ts";
import { snapshot } from "../projects/snapshot.ts";
import { sourceFolders } from "./manage.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const denied = HistoryReply.cases.Denied.make({});
const held = HistoryReply.cases.Held.make({});
const unavailable = HistoryReply.cases.Unavailable.make({});
const empty = { pieces: 0, chain: "" };
const position = (value: HistoryPosition) => HistoryReply.cases.Position.make({ position: value });

const decodeSession = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...HistoryPosition.fields,
      project: Schema.NullOr(Schema.String),
      events: Count,
      pending: Count,
    }),
  ),
);

const decodeSource = Schema.decodeUnknownEffect(Schema.Array(HistorySource));

const decodeFolders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ path: Schema.String })),
);

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Event), {
  onExcessProperty: "error",
});

const maxEventBytes = 64 * 1024 * 1024;

const sourceFor = Effect.fnUntraced(function* (machine: MachineId, source: typeof SourceId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [grant] = yield* sql`select s.owner,u.email as account,s.project,s.folder,s.conflicts
 from history_sources s join users u on u.id=s.owner join machines m on m.id=s.machine
 cross join history_access a
 where s.id=${source} and s.active and s.machine=${machine} and not a.quarantined
 for share`.pipe(Effect.flatMap(decodeSource));

  return grant ?? null;
});

const receive = Effect.fnUntraced(function* (machine: MachineId, key: HistoryKey | HistoryBatch) {
  const sql = yield* SqlClient.SqlClient;
  const source = yield* sourceFor(machine, key.source);

  if (!source) {
    return denied;
  }

  const { owner, project } = source;
  const { session } = key;

  if ("pieces" in key) {
    yield* sql`insert into history_sessions(owner,session,project,source,machine,target)
     values (${owner},${session},${project},${key.source},${machine},${key.target})
     on conflict(owner,session) do update set target=excluded.target
     where history_sessions.project=excluded.project and history_sessions.target<excluded.target`;
  }

  const [row] = yield* sql`select project,pieces,chain,events,pending from history_sessions
 where owner=${owner} and session=${session} for update`.pipe(Effect.flatMap(decodeSession));

  if (!row) {
    return position(empty);
  }

  if (row.project !== project) {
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
      const store = yield* ActiveProjects;
      const feed = yield* FleetFeed;
      const sql = yield* SqlClient.SqlClient;
      const permits = yield* Semaphore.make(2);

      const handler = (schema: typeof HistoryKey | typeof HistoryBatch): Receive =>
        Effect.fn("History.receive")(
          function* (machine, payload) {
            if (store === null) {
              return denied;
            }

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
              permits.withPermits(1),
            );
          },
          Effect.catchTags({
            Denied: () => Effect.succeed(denied),
            Held: () => Effect.succeed(held),
            SqlError: () => Effect.succeed(unavailable),
            SchemaError: () => Effect.succeed(unavailable),
          }),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            () => Effect.succeed(unavailable),
          ),
          Effect.withTracerEnabled(false),
        );

      return HistoryIngest.of({
        source: Effect.fn("History.source")(
          function* (machine, payload) {
            if (store === null) {
              return null;
            }

            const { source } = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ source: SourceId }),
            )(payload);

            const approval = sourceFor(machine, source).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            );

            const grant = yield* approval;

            if (!grant) {
              return null;
            }

            const projects = yield* store.forHistory(grant.owner);

            if (!projects.some((project) => project.projectId === grant.project)) {
              return null;
            }

            const { conflicts } = sourceFolders(
              snapshot(projects, yield* feed.current),
              machine,
              grant.project,
              grant.folder,
            );

            if (conflicts.has(grant.folder)) {
              return null;
            }

            const nested = yield* sql`select path from checkouts
              where machine_id=${machine} and starts_with(path, ${grant.folder + "/"}) order by path`.pipe(
              Effect.flatMap(decodeFolders),
            );

            const current = yield* approval;

            if (!current) {
              return null;
            }

            return {
              ...current,
              conflicts: Array.dedupe([
                ...current.conflicts,
                ...nested.map(({ path }) => path),
                ...conflicts,
              ]).toSorted(),
            };
          },
          Effect.orElseSucceed(() => unavailable),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterrupts(cause),
            () => Effect.succeed(unavailable),
          ),
          Effect.withTracerEnabled(false),
        ),
        position: handler(HistoryKey),
        append: handler(HistoryBatch),
      });
    }),
  );
}
