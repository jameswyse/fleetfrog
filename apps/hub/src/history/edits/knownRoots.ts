import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositoryIdentity, repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { readableBy } from "../visibleHistory.ts";
import { foldersAbove, locateFile } from "./locateFile.ts";

import type { HistoryReader } from "../visibleHistory.ts";
import type { KnownRoots } from "./locateFile.ts";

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

  const started = yield* sql`select distinct on (s.machine,s.folder)
      s.machine,s.folder as path,s.repository
    from retained_history_sessions s
    where ${readableBy(sql, reader, "s")} and s.repository is not null
      and s.folder=any(${folders}::text[])
    order by s.machine,s.folder,s.started_at desc nulls last`.pipe(Effect.flatMap(decodeStarted));

  const known = new Map<string, Record<keyof KnownRoots, Map<string, string>>>();

  const on = (machine: string) => {
    const roots = known.get(machine) ?? { checkouts: new Map(), started: new Map() };
    known.set(machine, roots);

    return roots;
  };

  for (const { machine, path, identity } of checkouts) {
    on(machine).checkouts.set(path, repositoryKey(identity));
  }

  for (const { machine, path, repository } of started) {
    on(machine).started.set(path, repository);
  }

  const locate = (machine: string, path: string) => {
    const roots = known.get(machine);

    return roots === undefined ? null : locateFile(path, roots);
  };

  const locateAnywhere = (path: string) =>
    [...known.values()].flatMap((roots) => locateFile(path, roots) ?? []);

  return { locate, locateAnywhere };
});
