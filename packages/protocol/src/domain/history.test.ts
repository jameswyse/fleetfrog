import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { HistoryRead } from "./history.ts";

const session = "b0000000-0000-4000-8000-000000000001";
const valid = Schema.is(HistoryRead);

test("session positions fit the record ordinal", () => {
  const read = { _tag: "Session", session };
  assert(valid({ ...read, from: 0 }));
  assert(!valid({ ...read, from: 2147483648 }));
});

test("search cursors name a start, session and event", () => {
  const search = { _tag: "Search", text: "_%_" };
  const start = "2026-09-01T00:00:00.000Z";
  assert(valid({ ...search, before: `${start}/${session}/12` }));
  assert(valid({ ...search, before: `/${session}/0` }));
  assert(!valid({ ...search, before: `${start}/${session}` }));
  assert(!valid({ ...search, before: `yesterday/${session}/12` }));
  assert(!valid({ ...search, before: "12" }));
});

test("search text has at least three characters", () => {
  for (const _tag of ["Search", "Sessions", "SessionCounts"]) {
    assert(valid({ _tag, text: "pum" }));
    assert(!valid({ _tag, text: "pu" }));
    assert(!valid({ _tag, text: "🌏a" }));
  }
});
