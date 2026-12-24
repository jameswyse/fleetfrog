import { assert, describe, test } from "ubqtest";

import { shownDisk } from "./disk.ts";

import type { Disk } from "./disk.ts";

const disk = (name: string, totalBytes: number, freeBytes: number, purgeableBytes = 0): Disk => ({
  name,
  holdsHome: name === "/",
  totalBytes,
  freeBytes,
  purgeableBytes,
});

const root = disk("/", 100, 40, 10);
const crates = disk("crates", 1000, 900);
const plums = disk("plums", 50, 5);
const disks = [root, crates, plums];
const together = { name: null, totalBytes: 1150, freeBytes: 945, purgeableBytes: 10 };

describe("the disk figure shown for a machine", () => {
  test("adds every disk together, or is the fullest one or the one chosen", () => {
    assert.deepEqual(shownDisk(disks, { _tag: "AllDisks" }), together);
    assert.deepEqual(shownDisk(disks, { _tag: "FullestDisk" }), plums);
    assert.deepEqual(shownDisk(disks, { _tag: "OneDisk", name: "crates" }), crates);
  });

  test("adds every disk together while the chosen one is missing", () => {
    assert.deepEqual(shownDisk(disks, { _tag: "OneDisk", name: "unplugged" }), together);
  });

  test("names no disk on a machine with only one, whatever was chosen", () => {
    for (const figure of [{ _tag: "FullestDisk" }, { _tag: "OneDisk", name: "/" }] as const) {
      assert.deepEqual(shownDisk([root], figure), {
        name: null,
        totalBytes: 100,
        freeBytes: 40,
        purgeableBytes: 10,
      });
    }

    assert.equal(shownDisk([], { _tag: "AllDisks" }), null);
  });
});
