import { assert, describe, test } from "ubqtest";

import { progressFraction } from "./runProgress.ts";

describe("progressFraction", () => {
  test("places each phase in its share of the bar", () => {
    assert.close(
      progressFraction("Receiving objects:  87% (11694/13441), 44.39 MiB | 21.74 MiB/s"),
      0.696,
    );
    assert.close(progressFraction("Resolving deltas:  40% (400/1000)"), 0.86);
    assert.close(progressFraction("Updating files: 100% (2210/2210), done."), 1);
  });

  test("only moves forward from one phase to the next", () => {
    const received = progressFraction("Receiving objects: 100% (13441/13441), done.");
    const resolving = progressFraction("Resolving deltas:   0% (0/9000)");

    assert.greaterThanOrEqual(resolving, received ?? 1);
  });

  test("has no fraction before Git reports a phase it can measure", () => {
    assert.equal(progressFraction(null), null);
    assert.equal(progressFraction("remote: Counting objects:  45% (500/1100)"), null);
    assert.equal(progressFraction("Cloning into 'fleetfrog'..."), null);
  });
});
