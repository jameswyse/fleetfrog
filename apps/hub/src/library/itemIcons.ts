import { hash } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { pictureIcon } from "@fleetfrog/protocol/library/libraryIcon";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { LibraryTree } from "./libraryTree.ts";

const pictureData = "data:image/png;base64,";

const decodePictures = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ data: Schema.Uint8Array })),
);

export function storedIcon({ pictures }: LibraryTree, icon: string | null) {
  if (!icon?.startsWith(pictureData)) {
    return icon;
  }

  const data = Buffer.from(icon.slice(pictureData.length), "base64");
  const sha256 = hash("sha256", data);
  pictures.set(sha256, data);

  return pictureIcon(sha256);
}

export const keepPictures = Effect.fnUntraced(function* ({ owner, pictures }: LibraryTree) {
  const sql = yield* SqlClient.SqlClient;

  for (const [sha256, data] of pictures) {
    yield* sql`insert into library_icons(owner,sha256,data) values (${owner},${sha256},${data})
      on conflict do nothing`;
  }
});

export const findPicture = Effect.fnUntraced(function* (owner: UserId, sha256: string) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select data from library_icons
    where owner=${owner} and sha256=${sha256}`.pipe(Effect.flatMap(decodePictures));

  return Option.fromUndefinedOr(found?.data);
});

export const dropUnusedPictures = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with used as materialized (
      select icon from library_items where owner=${owner} and icon is not null
      union
      select step.icon from library_change_steps s join library_changes c on c.id=s.change_id
        cross join lateral (values (s.before->>'icon'),(s.after->>'icon')) step(icon)
        where c.owner=${owner} and step.icon is not null
          and (s.item_id is not null or s.before->>'removed' is not null)
    )
    delete from library_icons p where p.owner=${owner}
      and not exists (select 1 from used where used.icon=${pictureIcon("")}||p.sha256)`;
});
