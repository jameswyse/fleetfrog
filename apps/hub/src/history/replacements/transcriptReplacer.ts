import { Context, Effect, Fiber, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { diagnostic } from "../../hubTracing.ts";
import { repeatInBackground } from "../../persistence/repeatInBackground.ts";
import { SearchIndexer } from "../searchIndexer.ts";
import { finishReplacement } from "./finishReplacement.ts";

import type { Statement } from "effect/sql";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { StorageError } from "../../persistence/storageFailure.ts";

const longestPause = "1 day";
const longestWait = "15 seconds";

const decodeComplete = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, session: SessionId })),
);

export class TranscriptReplacer extends Context.Service<
  TranscriptReplacer,
  {
    readonly finish: (
      machine: MachineId,
      session: typeof SessionId.Type,
    ) => Effect.Effect<void, StorageError>;
    readonly finishAndTidy: Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/TranscriptReplacer") {
  static readonly layer = Layer.effect(
    TranscriptReplacer,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const indexer = yield* SearchIndexer;
      const scope = yield* Effect.scope;
      const oneAtATime = yield* Semaphore.make(1);

      const finishWhere = Effect.fnUntraced(
        function* (chosen: Statement.Fragment) {
          const complete = yield* sql`select owner,session
          from history_replacements r join history_sessions h using(owner,session)
          where r.events=r.target and r.pending=0 and ${chosen}`.pipe(
            Effect.flatMap(decodeComplete),
          );

          for (const { owner, session } of complete) {
            yield* indexer.textAdded(yield* sql.withTransaction(finishReplacement(owner, session)));
          }
        },
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("TranscriptReplacer.finish", diagnostic("history")),
      );

      const discardAbandoned = sql`delete from history_replacements
        where updated_at<now()-${longestPause}::interval`;

      const finishAndTidy = finishWhere(sql`true`).pipe(
        Effect.andThen(discardAbandoned),
        Effect.asVoid,
      );

      yield* repeatInBackground(finishAndTidy, "Replacing the transcripts of sessions read again");

      return TranscriptReplacer.of({
        finish: Effect.fnUntraced(function* (machine, session) {
          const finishing = yield* finishWhere(
            sql`h.machine=${machine} and session=${session}`,
          ).pipe(Effect.forkIn(scope));

          yield* Fiber.join(finishing).pipe(Effect.timeoutOption(longestWait));
        }),
        finishAndTidy,
      });
    }),
  ).pipe(Layer.provide(SearchIndexer.layer));
}
