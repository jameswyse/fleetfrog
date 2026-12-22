import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import { LibraryStorage } from "./libraryStorage.ts";

const decodeInstalled = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      installation: Schema.String,
      claimed: Schema.Boolean,
      sweep: Schema.NullOr(Schema.String),
    }),
  ]),
);

export const readInstalled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [installed] =
    yield* sql`select installation,claimed,sweep from library_storage where id=1`.pipe(
      Effect.flatMap(decodeInstalled),
    );

  return installed;
});

const checkOwnership = Effect.gen(function* () {
  const storage = yield* LibraryStorage;
  const { installation, claimed } = yield* readInstalled;
  const note = yield* storage.readNote("library");

  if (note === null && claimed) {
    return yield* new LibraryUnavailable({ reason: "NotFound" });
  }

  if (note !== null && note !== installation) {
    return yield* new LibraryUnavailable({ reason: "AnotherLibrary" });
  }

  return { installation, claimed: claimed && note !== null };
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
  yield* storage.prepare;
  yield* storage.writeNote("library", installation);
  yield* sql`update library_storage set claimed=true where id=1`;
});
