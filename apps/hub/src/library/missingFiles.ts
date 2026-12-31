import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MissingLibraryFiles } from "@fleetfrog/protocol/library/libraryItem";

import { transaction } from "../persistence/transaction.ts";
import { openLibrary } from "./openLibrary.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeMissing = Schema.decodeUnknownEffect(MissingLibraryFiles);

export const readMissingFiles = Effect.fn("Library.readMissingFiles")(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${openLibrary(sql, { owner, projects: "all" })}, lost as (
      select i.id,i.title,v.number,v.path,0 as position
      from library_versions v join items i on i.id=v.item_id
      where v.missing and v.trashed_at is null and not i.in_trash and not i.in_kept
      union all
      select * from (
        select distinct on (i.id,f.file_version_id) i.id,i.title,s.number,f.path,f.position
        from library_versions v join library_folder_files f on f.file_version_id=v.id
          join library_versions s on s.id=f.version_id join items i on i.id=s.item_id
        where v.missing and s.trashed_at is null and not i.in_trash and i.keep_together
        order by i.id,f.file_version_id,s.number desc
      ) listed
    )
    select id as item,title,number as version,json_agg(path order by position) as paths
    from lost group by id,title,number order by title,id,number desc`.pipe(
    Effect.flatMap(decodeMissing),
  );
}, transaction);
