import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";
import {
  PageEntries,
  pageStorageLimit,
  type PageChange,
  type SavePageStorage,
} from "@fleetfrog/protocol/library/pageStorage";

import { JsonColumn } from "../persistence/database.ts";
import { transaction } from "../persistence/transaction.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { libraryEditor } from "./libraryAccess.ts";
import { hasVersions, openLibrary } from "./openLibrary.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ entries: JsonColumn(PageEntries), revision: Schema.Int })),
);

export function changeValues(entries: PageEntries, change: PageChange) {
  const values = new Map(entries);

  switch (change._tag) {
    case "Set":
      values.set(change.key, change.value);
      break;
    case "Remove":
      values.delete(change.key);
      break;
    case "Clear":
      values.clear();
      break;
  }

  const encoded = JSON.stringify([...values]);

  return Buffer.byteLength(encoded) > pageStorageLimit ? null : encoded;
}

export const readPageStorage = Effect.fnUntraced(function* (owner: string, item: string) {
  const sql = yield* SqlClient.SqlClient;

  const [row] =
    yield* sql`select page_storage as entries, page_storage_revision::float8 as revision from library_items
    where owner=${owner} and id=${item}`.pipe(Effect.flatMap(decode));

  return row ?? { entries: [], revision: 0 };
});

export const savePageStorage = Effect.fn("Library.savePageStorage")(function* ({
  item,
  change,
  expectedRevision,
}: typeof SavePageStorage.Type) {
  const caller = yield* libraryEditor;

  if (caller._tag === "Owner") {
    const preferences = yield* PreferencesStore;

    if (expectedRevision === undefined || !(yield* preferences.get(caller.owner)).libraryScripts) {
      return yield* new Denied();
    }
  }

  const sql = yield* SqlClient.SqlClient;

  const [row] =
    yield* sql`select page_storage as entries, page_storage_revision::float8 as revision from library_items t
    where id=${item} and exists (
      with ${openLibrary(sql, { owner: caller.owner, projects: "all" })}
      select 1 from items i where i.id=t.id and not i.in_trash and ${hasVersions(sql)})
    for update of t`.pipe(Effect.flatMap(decode));

  if (!row) {
    return yield* new LibraryItemMissing();
  }

  if (expectedRevision !== undefined && expectedRevision !== row.revision) {
    return yield* new Conflict();
  }

  const encoded = changeValues(row.entries, change);

  if (encoded === JSON.stringify(row.entries)) {
    return row.revision;
  }

  if (encoded === null) {
    return null;
  }

  const revision = row.revision + 1;
  yield* sql`update library_items set page_storage=${encoded}, page_storage_revision=${revision} where id=${item}`;

  return revision;
}, transaction);
