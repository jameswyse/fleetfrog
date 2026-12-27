import { Schema, Struct } from "effect";
import { assert, test } from "ubqtest";

import { PreferencesPatch, defaultPreferences, Preferences } from "./preferences.ts";

test("a patch carries only the preferences that changed, without filling in defaults", () => {
  const decode = Schema.decodeUnknownSync(PreferencesPatch);

  assert.deepEqual(decode({ colorScheme: "dark" }), { colorScheme: "dark" });
  assert(!Schema.is(PreferencesPatch)({}));
});

test("older preferences keep Celsius, regular Library tiles and every machine in fleet order", () => {
  const previous = {
    ...Struct.omit(defaultPreferences, ["gridColumns", "fahrenheit"]),
    library: Struct.omit(defaultPreferences.library, ["smallTiles"]),
  };

  assert.deepEqual(Schema.decodeSync(Preferences)(previous), defaultPreferences);
});
