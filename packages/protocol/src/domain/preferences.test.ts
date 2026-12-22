import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { PreferencesPatch } from "./preferences.ts";

test("a patch carries only the preferences that changed, without filling in defaults", () => {
  const decode = Schema.decodeUnknownSync(PreferencesPatch);

  assert.deepEqual(decode({ colorScheme: "dark" }), { colorScheme: "dark" });
  assert(!Schema.is(PreferencesPatch)({}));
});
