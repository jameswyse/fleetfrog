import { Schema } from "effect";
import { assert, describe, test } from "ubqtest";

import { AdvertisedCapabilities } from "./action.ts";

import type { ActionKind, ActionOutcome, ActionRequest, OutcomeKind } from "./action.ts";
import type { RunCounts } from "./activity.ts";

describe("action kinds", () => {
  test("keeps each list of kinds in step with the union it names", () => {
    assert.type<(typeof OutcomeKind)["Type"], ActionOutcome["_tag"]>();
    assert.type<(typeof ActionKind)["Type"], ActionRequest["_tag"]>();
    assert.type<keyof RunCounts, "Queued" | "Running" | OutcomeKind>();
  });
});

describe("agent capabilities", () => {
  test("accepts a newer agent, ignoring the actions and tiers it adds", () => {
    const decode = Schema.decodeUnknownSync(AdvertisedCapabilities);

    assert.deepEqual(
      decode({
        actions: ["Fetch", "Teleport"],
        allowedTiers: ["git", "machine"],
        policyReadable: true,
        createsFolders: true,
      }),
      {
        actions: ["Fetch"],
        allowedTiers: ["git"],
        policyReadable: true,
        createsFolders: true,
        updatesItself: false,
        updatesT3Code: false,
        updatesT3CodeApp: false,
      },
    );
  });
});
