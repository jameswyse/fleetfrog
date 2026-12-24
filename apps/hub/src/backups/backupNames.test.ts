import { randomUUID } from "node:crypto";

import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { backupNames } from "./backupNames.ts";

test("only this installation's oldest backups in this folder expire", () => {
  const installation = randomUUID();
  const names = backupNames("garden", installation);

  const [first, second, third] = [20, 21, 22].map((day) =>
    names.startedAt(DateTime.makeUnsafe(`2026-12-${day}T03:05:12.250Z`)),
  );

  assert(first && second && third);
  assert.equal(first, `garden/fleetfrog-${installation}-20261220T030512250Z.tar`);

  const others = [
    `garden/fleetfrog-${randomUUID()}-20250101T000000000Z.tar`,
    `garden/fleetfrog-${installation}-notes.tar`,
    `fleetfrog-${installation}-20250101T000000000Z.tar`,
    "garden/seeds.txt",
  ];

  const keys = [...others, second, third, first];
  assert.deepEqual(names.expired(keys, third, 2), [first]);
  assert.deepEqual(names.expired(keys, third, 1), [second, first]);
  assert.deepEqual(names.expired(keys, third, 3), []);
  assert.deepEqual(names.expired(keys, first, 1), [third, second]);
});
