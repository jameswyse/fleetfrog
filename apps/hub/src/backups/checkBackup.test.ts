import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { isCheckDue } from "./checkBackup.ts";

const now = DateTime.makeUnsafe("2026-12-20T18:00:00Z");
const checked = { at: DateTime.subtract(now, { days: 5 }), encrypted: false, keyLost: false };

test("a backup is checked when the last check is old, or says nothing about this one", () => {
  assert.equal(isCheckDue(checked, { encrypted: false, at: now }), false);
  assert.equal(isCheckDue(null, { encrypted: false, at: now }), true);
  assert.equal(
    isCheckDue(
      { ...checked, at: DateTime.subtract(now, { days: 6 }) },
      { encrypted: false, at: now },
    ),
    true,
  );
  assert.equal(isCheckDue(checked, { encrypted: true, at: now }), true);
  assert.equal(isCheckDue({ ...checked, keyLost: true }, { encrypted: false, at: now }), true);
});
