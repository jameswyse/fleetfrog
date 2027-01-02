import { Schema, Struct } from "effect";
import { assert, test } from "ubqtest";

import { PreferencesPatch, defaultPreferences, Preferences } from "./preferences.ts";

test("a patch carries only the preferences that changed, without filling in defaults", () => {
  const decode = Schema.decodeUnknownSync(PreferencesPatch);

  assert.deepEqual(decode({ colorScheme: "dark" }), { colorScheme: "dark" });
  assert(!Schema.is(PreferencesPatch)({}));
});

test("view patches leave missing fields alone, including fields with defaults on older dashboards", () => {
  const edits = {
    sessions: { compact: false },
    fleet: { sort: null },
    projects: { grouped: false },
    library: { sidebar: true },
    gridColumns: { hiddenColumns: [] },
    pullRequests: { groupByRepo: true, hiddenColumns: ["updated"] as const },
    localWork: { columnOrder: ["session"] as const },
  };

  assert.deepEqual(Schema.decodeSync(PreferencesPatch)(edits), edits);
});

test("older preferences keep Celsius, regular Library tiles and every machine in fleet order", () => {
  const previous = {
    ...Struct.omit(defaultPreferences, ["gridColumns", "fahrenheit", "pullRequests"]),
    library: Struct.omit(defaultPreferences.library, ["smallTiles"]),
  };

  assert.deepEqual(Schema.decodeSync(Preferences)(previous), defaultPreferences);
});

test("preferences saved before the Skills page open it with regular rows", () => {
  const previous = { ...Struct.omit(defaultPreferences, ["skills"]), colorScheme: "dark" as const };

  assert.deepEqual(Schema.decodeSync(Preferences)(previous), {
    ...previous,
    skills: { compact: false },
  });
});
