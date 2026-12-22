import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { buildFleet } from "./buildFleet.ts";
import { desktop, laptop, testCheckout, testFleet, testMachine } from "./testFleet.ts";

import type { RepositoryIdentity } from "./repositoryIdentity.ts";

describe("buildFleet", () => {
  test("groups checkouts of the same remote across machines and paths into one repository", () => {
    const shop: RepositoryIdentity = { _tag: "Remote", host: "github.com", path: "acme/shop" };

    const fleet = buildFleet(
      testFleet(
        [testMachine(laptop), [testCheckout("/home/dev/Projects/shop", shop)]],
        [testMachine(desktop), [testCheckout("/home/dev/code/shop-api", shop)]],
      ),
    );

    assert.equal(fleet.repositories.length, 1);
    assert.equal(fleet.repositories[0]?.name, "shop");
    assert.deepEqual(
      fleet.repositories[0]?.checkouts.map(({ machineId }) => machineId),
      [laptop, desktop],
    );
  });

  test("names local-only repositories after their most common directory and sorts by name", () => {
    const notes: RepositoryIdentity = { _tag: "RootCommit", sha: "abc123" };
    const api: RepositoryIdentity = { _tag: "Remote", host: "gitlab.com", path: "group/sub/API" };

    const fleet = buildFleet(
      testFleet(
        [
          testMachine(laptop),
          [
            testCheckout("/home/dev/notes-old", notes),
            testCheckout("/home/dev/src/notes", notes),
            testCheckout("/home/dev/api", api),
          ],
        ],
        [testMachine(desktop), [testCheckout("/home/dev/notes", notes)]],
      ),
    );

    assert.deepEqual(
      fleet.repositories.map(({ name }) => name),
      ["API", "notes"],
    );
  });

  test("names a repository the same way whatever order its machines and copies arrived in", () => {
    const notes: RepositoryIdentity = { _tag: "RootCommit", sha: "abc123" };
    const older = testCheckout("/home/dev/a/notes-old", notes);
    const newer = testCheckout("/home/dev/b/notes-new", notes);
    const copy = testCheckout("/home/dev/notes", notes);

    const inOrder = buildFleet(
      testFleet([testMachine(laptop), [older, newer]], [testMachine(desktop), [copy]]),
    );

    const reversed = buildFleet(
      testFleet([testMachine(desktop), [copy]], [testMachine(laptop), [newer, older]]),
    );

    assert.equal(inOrder.repositories[0]?.name, "notes-old");
    assert.deepEqual(reversed, inOrder);
  });

  test("lists machines in the order they were paired", () => {
    const later = { ...testMachine(laptop), pairedAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z") };
    const fleet = buildFleet(testFleet([later, []], [testMachine(desktop), []]));

    assert.deepEqual(
      fleet.machines.map(({ id }) => id),
      [desktop, laptop],
    );
  });

  test("adds the owner and then the host only when repository labels would collide", () => {
    const remote = (host: string, path: string) =>
      ({
        _tag: "Remote",
        host,
        path,
      }) satisfies RepositoryIdentity;

    const fleet = buildFleet(
      testFleet([
        testMachine(laptop),
        [
          testCheckout("/home/dev/a", remote("github.com", "jameswyse/dhf")),
          testCheckout("/home/dev/b", remote("github.com", "airteamaus/DHF")),
          testCheckout("/home/dev/c", remote("dev.azure.com", "acme/web/_git/dhf")),
          testCheckout("/home/dev/dhf", { _tag: "RootCommit", sha: "abc1234ff" }),
          testCheckout("/home/dev/shop", remote("github.com", "acme/shop")),
          testCheckout("/home/dev/mirror", remote("github.acme.test", "acme/shop")),
          testCheckout("/home/dev/site", remote("github.com", "acme/site")),
        ],
      ]),
    );

    assert.deepEqual(
      fleet.repositories.map(({ name, label }) => [name, label]),
      [
        ["dhf", "acme/web/dhf"],
        ["DHF", "airteamaus/DHF"],
        ["dhf", "dhf (abc1234)"],
        ["dhf", "jameswyse/dhf"],
        ["shop", "github.acme.test/acme/shop"],
        ["shop", "github.com/acme/shop"],
        ["site", "site"],
      ],
    );
  });
});
