import { assert, describe, test } from "ubqtest";

import type { ActionKind, ActionOutcome, ActionRequest, OutcomeKind } from "./action.ts";
import type { RunCounts } from "./activity.ts";

describe("action kinds", () => {
  test("keeps each list of kinds in step with the union it names", () => {
    assert.type<(typeof OutcomeKind)["Type"], ActionOutcome["_tag"]>();
    assert.type<(typeof ActionKind)["Type"], ActionRequest["_tag"]>();
    assert.type<keyof RunCounts, "Queued" | "Running" | OutcomeKind>();
  });
});
