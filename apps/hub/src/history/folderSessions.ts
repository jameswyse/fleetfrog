import { Effect, Schema } from "effect";

import { GridSession } from "@fleetfrog/protocol/dashboard/localWork";

import { isoTime } from "./sessionHeader.ts";
import { readableBy, setHistoryOwner } from "./visibleHistory.ts";

import type { SqlClient } from "effect/sql";

import type { LocalWorkPage } from "@fleetfrog/protocol/dashboard/localWork";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decode = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...GridSession.fields,
      activeAt: Schema.DateTimeUtcFromString,
    }),
  ),
);

export const folderSessions = Effect.fn("History.folderSessions")(function* (
  sql: SqlClient.SqlClient,
  owner: UserId,
  checkouts: ReadonlyArray<{ readonly machine: MachineId; readonly path: string }>,
) {
  if (checkouts.length === 0) {
    return [];
  }

  const reader = { owner, projects: "all" } as const;

  const lookup = sql`
    select distinct on (s.machine, s.folder) s.machine, s.folder, s.session, s.title, s.tool,
      ${isoTime(sql, sql`s.active_at`)} as "activeAt"
    from retained_history_sessions s
    join unnest(${checkouts.map(({ machine }) => machine)}::text[], ${checkouts.map(({ path }) => path)}::text[])
      as checkout(machine, folder) using(machine, folder)
    where ${readableBy(sql, reader, "s")} and s.active_at is not null
    order by s.machine, s.folder, s.active_at desc, s.session
  `;

  return yield* sql
    .withTransaction(Effect.andThen(setHistoryOwner(sql, reader), lookup))
    .pipe(Effect.flatMap(decode));
});

export const withFolderSessions = Effect.fn("LocalWork.withFolderSessions")(function* (
  sql: SqlClient.SqlClient,
  owner: UserId,
  page: LocalWorkPage,
) {
  const checkouts = page.rows.filter(({ kind }) => kind === "checkout" || kind === "cleanup");

  const sessions = yield* folderSessions(sql, owner, checkouts);

  return {
    ...page,
    rows: page.rows.map((row) => {
      if (row.kind !== "checkout" && row.kind !== "cleanup") {
        return row;
      }

      const lastSession = sessions.find(
        ({ machine, folder }) => machine === row.machine && folder === row.path,
      );

      return lastSession ? { ...row, lastSession } : row;
    }),
  };
});
