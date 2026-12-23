import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import { LibraryStorage } from "./libraryStorage.ts";

const decodeInstalled = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      installation: Schema.String,
      claimed: Schema.Boolean,
    }),
  ]),
);

export const readInstalled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [installed] = yield* sql`select installation,claimed from library_storage where id=1`.pipe(
    Effect.flatMap(decodeInstalled),
  );

  return installed;
});

const checkOwnership = Effect.gen(function* () {
  const storage = yield* LibraryStorage;
  const { installation, claimed } = yield* readInstalled;
  const holds = yield* storage.installation;

  if (holds === null && claimed) {
    return yield* new LibraryUnavailable({ reason: "NotFound" });
  }

  if (holds !== null && holds !== installation) {
    return yield* new LibraryUnavailable({ reason: "AnotherLibrary" });
  }

  return { installation, claimed: claimed && holds !== null };
});

export const requireLibrary = checkOwnership.pipe(
  Effect.filterOrFail(
    ({ claimed }) => claimed,
    () => new LibraryUnavailable({ reason: "NotFound" }),
  ),
  Effect.asVoid,
);

export const whyUnavailable = checkOwnership.pipe(
  Effect.as(null),
  Effect.catchTag("LibraryUnavailable", ({ reason }) => Effect.succeed(reason)),
);

export const claimLibrary = Effect.gen(function* () {
  const { installation, claimed } = yield* checkOwnership;

  if (claimed) {
    return;
  }

  const storage = yield* LibraryStorage;
  const sql = yield* SqlClient.SqlClient;
  yield* storage.claim(installation);
  yield* sql`update library_storage set claimed=true where id=1`;
});
