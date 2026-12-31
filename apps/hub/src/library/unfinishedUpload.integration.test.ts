import { createHash, randomUUID } from "node:crypto";

import { Effect, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { resumableFileBytes } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hashGrant } from "../client/clientGrants.ts";
import { claimLibrary } from "./installedLibrary.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { receiveFile, uploadOffset } from "./libraryUploads.ts";
import { openFromLibrary } from "./openEntry.ts";
import { orchard, owner, upgradedLibrary } from "./testTree.ts";

const large = Buffer.alloc(resumableFileBytes + 10, "seed");
const half = resumableFileBytes / 2;
const sha256 = createHash("sha256").update(large).digest("hex");

const uploads = [
  { title: "New lid", expected: 0 },
  { title: "Field guide", expected: 1 },
].map((upload) => ({
  ...upload,
  item: randomUUID(),
  save: randomUUID(),
  folder: randomUUID(),
  token: randomUUID(),
}));

const beginUploads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  for (const { title, expected, item, save, folder, token } of uploads) {
    yield* sql`insert into library_items(id,owner,project_id,title,folder,last_version)
      values (${item},${owner},${orchard},${title},'Parts',${expected})`;

    if (expected > 0) {
      const first = randomUUID();
      yield* sql`insert into library_versions
          (save_id,item_id,number,expected,request,new_title,kind,lead,saved_at)
        values (${first},${item},1,0,'first',${title},'document',0,now())`;
      yield* sql`insert into library_files(save_id,position,path,size,sha256,received,body)
        values (${first},0,'a.md',3,'aa',true,'Old')`;
    }

    yield* sql`insert into library_versions
        (save_id,item_id,expected,request,new_title,token_hash,expires_at,folder)
      values (${save},${item},${expected},${save},${expected === 0 ? title : null},
        ${hashGrant(token)},now()+interval '1 hour',${folder})`;
    yield* sql`insert into library_files(save_id,position,path,size,sha256,received,body)
      values (${save},0,'a.md',3,'aa',true,'New'),(${save},1,'seeds.bin',${large.length},${sha256},false,null)`;
  }
});

test(
  "a save that was half received before the upgrade carries on from there and finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* claimLibrary;
      const storage = yield* LibraryStorage;

      for (const { title, expected, item, folder, token } of uploads) {
        const small = Buffer.from("New");
        yield* storage
          .receive({ path: "a.md", size: small.length, sha256: null }, Stream.make(small))
          .pipe(
            Effect.flatMap((received) => received.place({ item, folder })),
            Effect.scoped,
          );
        yield* storage
          .receive(
            { path: "seeds.bin", size: large.length, sha256, partial: { folder, offset: 0 } },
            Stream.make(large.subarray(0, half)),
          )
          .pipe(Effect.scoped, Effect.flip);

        assert.equal(yield* uploadOffset(token, "seeds.bin"), half);

        const saved = yield* receiveFile(
          { token, path: "seeds.bin", offset: half },
          Stream.make(large.subarray(half)),
        );

        assert.match(saved, { _tag: "Saved", version: expected + 1 });

        const { entry, shown } = yield* openFromLibrary({ id: item });
        assert.deepEqual(
          [entry.name, shown?.files.map(({ path, size, missing }) => [path, size, missing])],
          [
            title,
            [
              ["a.md", small.length, false],
              ["seeds.bin", large.length, false],
            ],
          ],
        );
      }
    }).pipe(Effect.provide(upgradedLibrary(beginUploads))),
  ),
);
