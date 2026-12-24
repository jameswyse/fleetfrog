import { Effect, Logger } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import recorded from "@fleetfrog/protocol/domain/history.recorded.json" with { type: "json" };
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import {
  setup,
  common,
  line,
  header,
  call,
  correction,
  usage,
  readTokens,
  tokens,
} from "./testHistory.ts";

test(
  "a request with an older version cannot resume or append",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position } = yield* setup;

      const older = { ...key, version: 3 };
      assert.equal((yield* history.position(machineId, older))._tag, "Denied");
      assert.equal(
        (yield* history.append(machineId, {
          ...older,
          position,
          target: 2,
          pieces: [header, call],
        }))._tag,
        "Held",
      );
    }),
  ),
);

test(
  "an invalid batch rolls back so the corrected batch can be retried",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position } = yield* setup;

      const start = { ...key, position, target: 2, pieces: [header, call] };
      assert.equal(
        (yield* history.append(machineId, { ...start, pieces: [header, "invalid\n"] }))._tag,
        "Held",
      );
      assert.deepEqual(yield* history.position(machineId, key), { _tag: "Position", position });
      assert.equal((yield* history.append(machineId, start))._tag, "Position");
    }),
  ),
);

for (const tool of HistoryTool.literals) {
  test(
    `every event the agent reads from a ${tool} session is collected`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { database, history, machineId, key, position } = yield* setup;
        const pieces = recorded[tool].map(line);
        const batch = { ...key, tool, position, target: pieces.length, pieces };
        assert.equal((yield* history.append(machineId, batch))._tag, "Position");

        assert.deepEqual(
          yield* SqlClient.SqlClient.use(
            (sql) => sql`select kind from history_events order by ordinal`,
          ).pipe(Effect.provide(database)),
          recorded[tool].map(({ kind }) => ({ kind })),
        );
      }),
    ),
  );
}

test(
  "an event the hub doesn't recognise is logged without its text",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);

    return Effect.gen(function* () {
      const { history, machineId, key, position } = yield* setup;
      const strange = line({ ...common, kind: "private-kind", body: "private-body" });
      const batch = { ...key, position, target: 2, pieces: [header, strange] };
      assert.equal((yield* history.append(machineId, batch))._tag, "Held");

      const warnings = logs.filter((entry) => entry.includes('"level":"WARN"'));
      assert.equal(warnings.length, 1);
      assert.match(JSON.parse(warnings[0] ?? ""), {
        annotations: { machine: machineId, tool: "codex", event: 1 },
      });
      assert(!logs.join("").includes("private-"));
    }).pipe(Effect.provide(logger));
  }),
);

test(
  "revoking a grant while a search waits denies the search",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, database } = yield* setup;

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const search = { text: "revision" };

        const [, error] = yield* overlapWrites(
          sql`delete from project_grants where id=${reader.id}`,
          Effect.flip(reader.client("Search", search)),
        );

        assert.equal(error._tag, "Denied");
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a shorter archive cannot hide an interrupted import's missing records",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { history, machineId, reader, key, position } = hub;
      const start = { ...key, position, target: 4, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      const resumed = yield* history.append(machineId, {
        ...start,
        position: first.position,
        pieces: [correction],
        target: 3,
      });

      assert(resumed._tag === "Position");
      const read = { session: key.session };
      assert.deepEqual(yield* readTokens(hub, reader.client), []);
      assert.equal((yield* reader.client("Session", read)).session.incomplete, true);
      assert.match((yield* reader.client("Search", { text: "revision two" })).hits, [
        { incomplete: true },
      ]);
      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: resumed.position,
          pieces: [usage],
        }))._tag,
        "Position",
      );
      assert.equal((yield* reader.client("Session", read)).session.incomplete, false);
      assert.match(yield* readTokens(hub, reader.client), [tokens]);
    }),
  ),
);

test(
  "an escaped NUL or broken surrogate in metadata leaves the session readable at the previous position",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position, reader } = yield* setup;
      const start = { ...key, position, target: 3, pieces: [header, call] };
      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");

      for (const invalid of [{ model: "bad\0model" }, { at: "\ud800" }]) {
        const piece = line({ ...common, ...invalid, kind: "assistant", body: "unreadable" });
        assert.equal(
          (yield* history.append(machineId, {
            ...start,
            position: first.position,
            pieces: [piece],
          }))._tag,
          "Held",
        );
      }

      assert.deepEqual(yield* history.position(machineId, key), first);
      assert.equal((yield* reader.client("Session", { session: key.session })).events.length, 2);
    }),
  ),
);

test(
  "a longer copy with an identical first batch takes over once it is complete",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, reader, position } = yield* setup;

      const start = {
        ...key,
        position,
        target: 64,
        pieces: [header, ...Array.from({ length: 63 }, () => call)],
      };

      const first = yield* history.append(machineId, start);
      assert(first._tag === "Position");
      assert.deepEqual(yield* history.append(machineId, { ...start, target: 65 }), first);
      const read = { session: key.session, from: 45, window: { ordinal: 45, offset: 0 } };
      const current = yield* reader.client("Session", read);
      assert.equal(current.session.incomplete, false);
      assert.equal(current.events.at(-1)?.ordinal, 63);
      assert.equal(current.from, null);

      assert.equal(
        (yield* history.append(machineId, {
          ...start,
          position: first.position,
          target: 65,
          pieces: [correction],
        }))._tag,
        "Position",
      );

      const page = yield* reader.client("Session", read);
      assert.equal(page.session.incomplete, false);
      assert.equal(page.events[0]?.ordinal, 45);
      assert.match(page.events.at(-1), {
        ordinal: 64,
        length: 26,
        event: { kind: "assistant", body: "Corrected to revision two." },
      });
      assert.equal(page.from, null);
    }),
  ),
);

test(
  "stores the largest batch an agent sends, and refuses a larger one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, reader, position } = yield* setup;
      const small = Array.from({ length: 2047 }, () => call);
      const most = { ...key, position, target: 2048, pieces: [header, ...small] };
      const stored = yield* history.append(machineId, most);
      assert(stored._tag === "Position");
      assert.equal(stored.position.pieces, 2048);

      const text = "words ".repeat(600);
      const long = `{"at":null,"body":"${text}","kind":"assistant","model":null,"turn":null}\n`;
      const continued = { ...key, position: stored.position };
      const full = Array.from({ length: 255 }, () => long);
      const tooMany = { ...continued, target: 4097, pieces: [...small, call, call] };
      const tooLarge = { ...continued, target: 2400, pieces: [...full, ...full] };
      assert.equal((yield* history.append(machineId, tooMany))._tag, "Held");
      assert.equal((yield* history.append(machineId, tooLarge))._tag, "Held");
      assert.equal(
        (yield* history.append(machineId, { ...continued, target: 2303, pieces: full }))._tag,
        "Position",
      );

      const page = yield* reader.client("Session", {
        session: key.session,
        from: 2302,
        window: { ordinal: 2302, offset: 0 },
      });

      assert.match(page.events.at(-1), { ordinal: 2302, event: { body: text } });
    }),
  ),
);
