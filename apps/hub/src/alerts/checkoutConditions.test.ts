import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import {
  desktop,
  laptop,
  testCheckout,
  testFleet,
  testMachine,
} from "@fleetfrog/protocol/domain/testFleet";

import { checkoutAnswers } from "./checkoutConditions.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const now = DateTime.makeUnsafe("2027-01-10T00:00:00Z");

const online = {
  _tag: "Online",
  since: now,
  capabilities: { allowedTiers: [], policyReadable: true, updatesItself: true },
} as const;

const orchard = testCheckout("/work/orchard", {
  _tag: "Remote",
  host: "example.test",
  path: "team/orchard",
});

const answersFor = (machine: Partial<Machine>, ...checkouts: ReadonlyArray<Partial<Checkout>>) => {
  const fleet = buildFleet(
    testFleet(
      [
        { ...testMachine(laptop, "Atlas"), connection: online, ...machine },
        checkouts.map((changes, index) => ({
          ...orchard,
          path: `/work/orchard-${index}`,
          ...changes,
        })),
      ],
      [{ ...testMachine(desktop, "Nas"), features: { repositories: false, sessions: true } }, []],
    ),
  );

  return checkoutAnswers(fleet);
};

test("a machine's unavailable checkouts share one alert, including archived ones", () => {
  const archived = {
    unavailable: true,
    placement: { _tag: "Archive", originalPath: null, archivedAt: null },
  } as const;

  const [answer, ...others] = answersFor({}, { unavailable: true }, archived);

  assert.match(answer, {
    condition: "checkouts-unavailable",
    title: "Checkouts unavailable on Atlas",
    detail: "Can't reach 2 checkouts",
    machineId: laptop,
  });
  assert.deepEqual(
    others.map(({ condition, state }) => [condition, state]),
    [["checkout-unreadable", "unknown"]],
  );
});

test("a checkout Git can't read has its own alert, unless it's archived", () => {
  const [machine, unreadable, ...others] = answersFor(
    {},
    {},
    { placement: { _tag: "Archive", originalPath: null, archivedAt: null } },
  );

  assert.equal(machine?.state, "clear");
  assert.match(unreadable, {
    condition: "checkout-unreadable",
    state: "holds",
    title: "Can't read orchard on Atlas",
    detail: "/work/orchard-0",
  });
  assert.deepEqual(others, []);
});

test("checkouts on an offline machine leave their alerts as they were", () => {
  const states = answersFor(
    { connection: { _tag: "Offline", lastSeenAt: now } },
    { unavailable: true },
  ).map(({ state }) => state);

  assert.deepEqual(states, ["unknown", "unknown"]);
});
