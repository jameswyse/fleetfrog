import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { projectAbove } from "./libraryTree.ts";

import type { LibraryTree } from "./libraryTree.ts";

const decodeReaders = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ client: Schema.String, label: Schema.NullOr(Schema.String) })),
);

const newReaders = Effect.fnUntraced(function* (tree: LibraryTree, id: string) {
  const item = tree.items.get(id);
  const original = tree.originals.get(id);
  const wasHidden = tree.shownAgain.has(id);

  if (!item || (!wasHidden && (!original || original.parent === item.parent))) {
    return [];
  }

  const from = wasHidden ? null : projectAbove(tree, original?.parent ?? null);
  const to = projectAbove(tree, item.parent);

  if (to === null || to === from) {
    return [];
  }

  const sql = yield* SqlClient.SqlClient;
  const { _tag: caller } = yield* CurrentCaller;

  return yield* sql`select id as client,${caller === "Owner" ? sql`label` : sql`null::text`} as label
    from project_grants where owner=${tree.owner} and ${to}=any(project_ids)
      and not coalesce(${from}=any(project_ids),false) order by id`.pipe(
    Effect.flatMap(decodeReaders),
  );
});

export const withNewReaders = <Item extends { readonly id: string }>(
  tree: LibraryTree,
  results: readonly Item[],
) =>
  Effect.forEach(results, (result) =>
    newReaders(tree, result.id).pipe(
      Effect.map((readers) => ({
        ...result,
        ...(Array.isReadonlyArrayNonEmpty(readers) && { newReaders: readers }),
      })),
    ),
  );
