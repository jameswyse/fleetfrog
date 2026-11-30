import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import { demoMachines, demoRepositories } from "./demoFleetData.ts";
import { buildWorld, renderCheckouts } from "./demoWorld.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";

const now = DateTime.makeUnsafe("2026-10-20T00:00:00Z");

function listedWorktrees(checkout: Checkout) {
  if (checkout.status._tag !== "Read") {
    throw new Error(`The demo couldn't read ${checkout.path}.`);
  }

  return checkout.status.git.worktrees.map(({ path }) => path);
}

function checkoutAt({
  checkouts,
  path,
}: {
  readonly checkouts: ReadonlyArray<Checkout>;
  readonly path: string;
}) {
  const found = checkouts.find((checkout) => checkout.path === path);

  if (found === undefined) {
    throw new Error(`The demo has no checkout at ${path}.`);
  }

  return found;
}

describe("renderCheckouts", () => {
  test("lists linked worktrees only from their main checkout, as the agents do", () => {
    const world = buildWorld({ machines: demoMachines, repositories: demoRepositories, now });

    const linked = world.machines.flatMap((machine) => {
      const checkouts = renderCheckouts(machine, now);

      return checkouts.flatMap((checkout) =>
        checkout.worktree._tag === "Linked"
          ? [{ checkout, main: checkoutAt({ checkouts, path: checkout.worktree.mainPath }) }]
          : [],
      );
    });

    assert.greaterThan(linked.length, 0);

    for (const { checkout, main } of linked) {
      assert.deepEqual(listedWorktrees(checkout), []);
      assert.contains(listedWorktrees(main), checkout.path);
    }
  });
});
