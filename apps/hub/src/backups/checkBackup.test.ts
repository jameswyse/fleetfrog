import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { isCheckDue } from "./checkBackup.ts";

const at = DateTime.makeUnsafe("2026-12-20T18:00:00Z");

const now = {
  at,
  endpoint: "https://s3.example.test",
  bucket: "orchard",
  prefix: "garden/fleetfrog-",
  recipient: null,
};

const last = { ...now, at: DateTime.subtract(at, { days: 5 }) };

test("a pass counts for six days, for the same bucket, installation and key", () => {
  assert.equal(isCheckDue(last, now), false);
  assert.equal(isCheckDue(null, now), true);
  assert.equal(isCheckDue({ ...last, at: DateTime.subtract(at, { days: 6 }) }, now), true);
  assert.equal(isCheckDue(last, { ...now, bucket: "meadow" }), true);
  assert.equal(isCheckDue(last, { ...now, prefix: "garden/restored-" }), true);
  assert.equal(isCheckDue(last, { ...now, recipient: "age1pq1orchard" }), true);
});
