import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";

import { fromEarlierDashboard, knownIcon, pictureIcon } from "./iconPictures.ts";

test("unknown artwork can be read, falls back on older clients and cannot be newly saved", () => {
  for (const kind of ["logo", "device"]) {
    const key = kind + ":from-a-newer-version";
    assert.equal(Schema.decodeSync(SavedIcon)(key), key);
    assert.equal(pictureIcon(key), null);
    assert(!knownIcon(key));
    assert(!Schema.is(SavedIcon)(kind + ":../path"));
    assert(!Schema.is(SavedIcon)(kind + ":"));
    assert(!Schema.is(SavedIcon)(kind + ":" + "x".repeat(65)));
  }
});

test("existing choices round trip through a dashboard that only knows pictures", () => {
  for (const key of [
    "logo:apple",
    "logo:docker",
    "device:mac-mini",
    "device:apple-tv",
    "device:nas-8",
    "logo:ubuntu-linux",
    "logo:postgresql",
    "logo:ubiquiti-unifi",
  ]) {
    assert(knownIcon(key));
    const icon = pictureIcon(key);
    assert(icon?.startsWith("data:image/png;base64,"));
    assert.equal(fromEarlierDashboard({ icon }).icon, key);
  }

  assert.equal(pictureIcon("tree-pine"), "tree-pine");
});
