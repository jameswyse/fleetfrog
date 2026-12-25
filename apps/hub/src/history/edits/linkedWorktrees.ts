import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositoryIdentity, repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { readableRepositories } from "./knownRoots.ts";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeWorktrees = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ machine: Schema.String, path: Schema.String, identity: RepositoryIdentity }),
  ),
);

export const endedBySlash = (folder: string) => folder.replace(/\/*$/u, "/");

export const readLinkedWorktrees = Effect.fnUntraced(function* (
  reader: HistoryReader,
  folder: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const worktrees = yield* sql`select c.machine_id as machine,c.path,
      c.checkout_json::json->'identity' as identity
    from checkouts c join machines m on m.id=c.machine_id
    where m.owner=${reader.owner} and starts_with(c.path,${endedBySlash(folder)})
      and c.checkout_json::json->'worktree'->>'_tag'='Linked'`.pipe(
    Effect.flatMap(decodeWorktrees),
    Effect.map((rows) =>
      rows.map(({ identity, ...place }) => ({ ...place, repository: repositoryKey(identity) })),
    ),
  );

  const readable = yield* readableRepositories(
    reader,
    worktrees.map(({ repository }) => repository),
  );

  return worktrees.filter(({ repository }) => readable.has(repository));
});

export type LinkedWorktrees = Effect.Success<ReturnType<typeof readLinkedWorktrees>>;
