import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositoryIdentity, repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { readableBy } from "../visibleHistory.ts";
import { foldersAbove, locateFile } from "./locateFile.ts";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeCheckouts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ machine: Schema.String, path: Schema.String, identity: RepositoryIdentity }),
  ),
);

const decodeStarted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ machine: Schema.String, path: Schema.String, repository: Schema.String }),
  ),
);

export const readKnownRoots = Effect.fnUntraced(function* (
  reader: HistoryReader,
  paths: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;
  const folders = [...new Set(paths.flatMap(foldersAbove))];

  const checkouts = yield* sql`select c.machine_id as machine,c.path,
      c.checkout_json::json->'identity' as identity
    from checkouts c join machines m on m.id=c.machine_id
    where m.owner=${reader.owner} and c.path=any(${folders}::text[])`.pipe(
    Effect.flatMap(decodeCheckouts),
  );

  const started = yield* sql`select distinct s.machine,s.folder as path,s.repository
    from retained_history_sessions s
    where ${readableBy(sql, reader, "s")} and s.repository is not null
      and s.folder=any(${folders}::text[])`.pipe(Effect.flatMap(decodeStarted));

  const checkoutsOn = Array.groupBy(
    checkouts.map(({ identity, ...root }) => ({ ...root, repository: repositoryKey(identity) })),
    ({ machine }) => machine,
  );

  const startedOn = Array.groupBy(started, ({ machine }) => machine);

  const locate = (machine: string, path: string) =>
    locateFile(path, {
      checkouts: checkoutsOn[machine] ?? [],
      started: startedOn[machine] ?? [],
    });

  const locateAnywhere = (path: string) =>
    [...new Set([...Object.keys(checkoutsOn), ...Object.keys(startedOn)])].flatMap(
      (machine) => locate(machine, path) ?? [],
    );

  return { locate, locateAnywhere };
});
