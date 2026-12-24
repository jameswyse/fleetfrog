import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import {
  isDatabaseUnavailable,
  logStorageFailure,
  type StorageError,
} from "../persistence/storageFailure.ts";

import type { Statement } from "effect/sql";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";

const decodeStale = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, session: SessionId })),
);

export type StaleSession = Effect.Success<ReturnType<typeof decodeStale>>[number];

const sessionsPerRead = 100;

export function catchUpSessions({
  isStale,
  catchUp,
  changes,
}: {
  readonly isStale: (sql: SqlClient.SqlClient) => Statement.Fragment;
  readonly catchUp: (
    session: StaleSession,
  ) => Effect.Effect<StorageError | null, StorageError, SqlClient.SqlClient>;
  readonly changes: ChangeTopic;
}) {
  let previousFailures = new Map<string, StaleSession>();

  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const notices = yield* ChangeNotices;
    const failed = new Map<string, StaleSession>();
    let sqlFailure: StorageError | undefined;

    for (;;) {
      const stale = yield* sql`select owner,session from history_sessions
        where ${isStale(sql)}
          and (owner,session) not in (
            select owner,session from jsonb_to_recordset(${JSON.stringify([...failed.values()])}::jsonb)
              as skipped(owner text,session uuid)
          )
        order by active_at desc nulls last limit ${sessionsPerRead}`.pipe(
        Effect.flatMap(decodeStale),
      );

      if (stale.length === 0) {
        previousFailures = failed;

        return yield* sqlFailure ?? Effect.void;
      }

      for (const item of stale) {
        const error = yield* catchUp(item).pipe(Effect.catch(Effect.succeed));

        if (!error) {
          yield* notices.publish(item.owner, [changes]);
          continue;
        }

        if (error._tag === "SqlError") {
          if (isDatabaseUnavailable(error)) {
            return yield* error;
          }

          sqlFailure = error;
        }

        const key = `${error._tag}/${item.session}/${item.owner}`;
        failed.set(key, item);

        if (!previousFailures.has(key)) {
          yield* logStorageFailure(error).pipe(Effect.annotateLogs({ session: item.session }));
        }
      }
    }
  });
}
