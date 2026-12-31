import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import {
  LibraryPreviewRefused,
  LibraryVersionMissing,
  maximumPreviewBytes,
  type LibraryPreview,
} from "@fleetfrog/protocol/library/libraryItem";

import { isSupportedImage } from "../images/isSupportedImage.ts";
import { transaction } from "../persistence/transaction.ts";
import { libraryOwner } from "./libraryAccess.ts";
import { lockLibrary } from "./libraryTree.ts";
import { openVersion } from "./versionFiles.ts";

export const savePreview = Effect.fn("Library.savePreview")(function* ({
  image,
  ...version
}: typeof LibraryPreview.Type) {
  const owner = yield* libraryOwner;
  const sql = yield* SqlClient.SqlClient;
  yield* lockLibrary(owner);
  const reader = { owner, projects: "all", trash: false } as const;
  const [found] = yield* sql`${openVersion(sql, reader, version)} select id from opened`;

  if (!found) {
    return yield* new LibraryVersionMissing();
  }

  if (image.data.byteLength > maximumPreviewBytes || !isSupportedImage(image)) {
    return yield* new LibraryPreviewRefused();
  }

  const [saved] = yield* sql`insert into library_previews(version_id,media_type,data)
    select ${found.id},${image.mediaType},${image.data} where not exists (
      select 1 from library_folder_files where version_id=${found.id} and file_version_id is null)
    on conflict do nothing returning 1`;

  return yield* saved ? Effect.void : Effect.fail(new LibraryPreviewRefused());
}, transaction);
