import { readFile } from "node:fs/promises";

import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { artNames, SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";

import { fingerprint, lookup, pictureSource } from "./iconPictures.ts";

test("the committed phone and T3 pictures match the icon catalogue and artwork", async () => {
  const pictures = Schema.decodeSync(
    Schema.fromJsonString(
      Schema.Record(
        Schema.String,
        Schema.Struct({ png: Schema.String, fingerprint: Schema.String }),
      ),
    ),
  )(await readFile(lookup, "utf8"));

  assert.deepEqual(Object.keys(pictures).toSorted(), artNames.toSorted());

  for (const name of artNames) {
    const picture = pictures[name];
    assert(picture);
    assert(Schema.is(SavedIcon)("data:image/png;base64," + picture.png));
    const { svg } = await pictureSource(name);
    assert.equal(
      fingerprint(svg, picture.png),
      picture.fingerprint,
      "Run pnpm --dir apps/web exec node iconPictures.ts to refresh " + name,
    );
  }
});
