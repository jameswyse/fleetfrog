import { assert, describe, test } from "ubqtest";

import { archiveDestination, checkArchiveFolder, unarchiveDestination } from "./archiveFolder.ts";

const home = "/Users/james";

describe("checkArchiveFolder", () => {
  test("allows a visible folder inside or outside the project folders", () => {
    assert.deepEqual(
      checkArchiveFolder({ folder: "~/Projects/Archive", home, roots: ["~/Projects"] }),
      { _tag: "Valid", path: "/Users/james/Projects/Archive" },
    );
    assert.equal(
      checkArchiveFolder({ folder: "~/Archive", home, roots: ["~/Projects"] })._tag,
      "Valid",
    );
  });

  test("refuses hidden folders and folders holding a project folder", () => {
    assert.equal(checkArchiveFolder({ folder: "~/.archive", home, roots: [] })._tag, "Hidden");
    assert.deepEqual(checkArchiveFolder({ folder: "~/Projects", home, roots: ["~/Projects"] }), {
      _tag: "ContainsProjectFolder",
      root: "~/Projects",
    });
    assert.equal(
      checkArchiveFolder({ folder: "~", home, roots: ["~/Projects"] })._tag,
      "ContainsProjectFolder",
    );
  });
});

describe("archive destinations", () => {
  const roots = ["~/Projects", "~/Code"];
  const archive = "/Users/james/Archive";

  test("keeps a checkout's path below its project folder", () => {
    assert.equal(
      archiveDestination({ path: "/Users/james/Code/acme/shop", archive, home, roots }),
      "/Users/james/Archive/acme/shop",
    );
    assert.equal(
      archiveDestination({ path: "/srv/shop", archive, home, roots }),
      "/Users/james/Archive/shop",
    );
  });

  test("returns a checkout to where it came from while that's still a project folder", () => {
    const path = "/Users/james/Archive/acme/shop";

    assert.equal(
      unarchiveDestination({
        path,
        originalPath: "/Users/james/Code/acme/shop",
        archive,
        home,
        roots,
      }),
      "/Users/james/Code/acme/shop",
    );
    assert.equal(
      unarchiveDestination({ path, originalPath: "/Volumes/Old/shop", archive, home, roots }),
      "/Users/james/Projects/acme/shop",
    );
    assert.equal(
      unarchiveDestination({ path, originalPath: null, archive, home, roots: [] }),
      null,
    );
  });
});
