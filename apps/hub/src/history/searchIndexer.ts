import { Context, Effect, Layer, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { diagnostic } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const backlogBytes = 3 * 1024 * 1024;
const unnoticedBytes = 200 * 1024;

export class SearchIndexer extends Context.Service<
  SearchIndexer,
  {
    readonly textAdded: (bytes: number) => Effect.Effect<void>;
    readonly indexAfterPause: Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/SearchIndexer") {
  static readonly layer = Layer.effect(
    SearchIndexer,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const oneAtATime = yield* Semaphore.make(1);
      let waiting = backlogBytes;
      let lastSeen = waiting;

      const indexOver = (least: number) =>
        Effect.suspend(() => {
          if (waiting < least) {
            return Effect.void;
          }

          const taken = waiting;
          waiting = 0;

          return sql`select gin_clean_pending_list('history_search')`.pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                waiting += taken;
              }),
            ),
            Effect.withTracerEnabled(false),
            Effect.withSpan("SearchIndexer.index", diagnostic("history")),
            Effect.asVoid,
          );
        }).pipe(oneAtATime.withPermits(1));

      const indexAfterPause = Effect.suspend(() => {
        const paused = waiting === lastSeen;
        lastSeen = waiting;

        return paused ? indexOver(unnoticedBytes) : Effect.void;
      });

      yield* repeatInBackground(indexAfterPause, "Adding sessions to the search index");

      return SearchIndexer.of({
        textAdded: Effect.fnUntraced(function* (bytes) {
          waiting += bytes;

          if (waiting >= backlogBytes) {
            yield* indexOver(backlogBytes);
          }
        }, Effect.catch(logStorageFailure)),
        indexAfterPause,
      });
    }),
  );
}
