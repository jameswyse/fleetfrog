import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";
import {
  PageEntries,
  pageStorageLimit,
  type SavePageStorage,
} from "@fleetfrog/protocol/library/pageStorage";

import { JsonColumn } from "../persistence/database.ts";
import { transaction } from "../persistence/transaction.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { libraryEditor } from "./libraryAccess.ts";

const decode = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ entries: JsonColumn(PageEntries) })),
);

export const readPageStorage = Effect.fnUntraced(function* (owner: string, item: string) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select page_storage as entries from library_items
    where owner=${owner} and id=${item}`.pipe(Effect.flatMap(decode));

  return row?.entries ?? [];
});

export const savePageStorage = Effect.fn("Library.savePageStorage")(function* ({
  item,
  change,
}: typeof SavePageStorage.Type) {
  const caller = yield* libraryEditor;

  if (caller._tag === "Owner") {
    const preferences = yield* PreferencesStore;

    if (!(yield* preferences.get(caller.owner)).libraryScripts) {
      return yield* new Denied();
    }
  }

  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select page_storage as entries from library_items
    where owner=${caller.owner} and id=${item} and last_version>0 and trashed_at is null for update`.pipe(
    Effect.flatMap(decode),
  );

  if (!row) {
    return yield* new LibraryItemMissing();
  }

  const values = new Map(row.entries);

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

  if (Buffer.byteLength(encoded) > pageStorageLimit) {
    return false;
  }

  yield* sql`update library_items set page_storage=${encoded} where id=${item}`;

  return true;
}, transaction);
