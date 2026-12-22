import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { sessionLibrary } from "./testSessions.ts";

const read = { _tag: "RepositoriesWithoutProject" };
const pump = "remote:example.test/pump";
const lamp = "remote:example.test/lamp";
const missing = SessionId.make(randomUUID());

test(
  "an owner sees which repositories have sessions without a project, latest first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { record, rpc, owner, signIn, reader } = yield* sessionLibrary;

      const [main] = yield* record([
        { project: null, repository: pump, at: "2026-09-01T00:00:00Z" },
        { project: null, repository: pump, at: "2026-09-02T00:00:00Z" },
        { project: null, repository: lamp, at: "2026-09-03T00:00:00Z", parent: missing },
        { project: null, repository: null, at: "2026-09-04T00:00:00Z" },
        { repository: pump, at: "2026-09-05T00:00:00Z" },
      ]);

      yield* record([
        { project: null, repository: pump, at: "2026-09-06T00:00:00Z", parent: main },
      ]);

      assert.match(yield* rpc(owner, read), {
        value: [
          { repository: lamp, sessions: 1, activeAt: "2026-09-03T00:00:00.000Z" },
          { repository: pump, sessions: 2, activeAt: "2026-09-02T00:00:00.000Z" },
        ],
      });

      assert.match(yield* rpc(yield* signIn("other"), read), { value: [] });

      assert.equal(
        (yield* Effect.flip(reader.client("RepositoriesWithoutProject", {})))._tag,
        "Denied",
      );
    }),
  ),
);
