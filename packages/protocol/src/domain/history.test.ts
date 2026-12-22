import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { HistoryRead } from "./history.ts";

const session = "b0000000-0000-4000-8000-000000000001";

test("session positions fit the record ordinal", () => {
  const valid = Schema.is(HistoryRead.Session);
  assert(valid({ session, from: 0 }));
  assert(!valid({ session, from: 2147483648 }));
});

test("search cursors name a start, session and event", () => {
  const valid = Schema.is(HistoryRead.Search);
  const search = { text: "_%_" };
  const start = "2026-09-01T00:00:00.000Z";
  assert(valid({ ...search, before: `${start}/${session}/12` }));
  assert(valid({ ...search, before: `/${session}/0` }));
  assert(!valid({ ...search, before: `${start}/${session}` }));
  assert(!valid({ ...search, before: `yesterday/${session}/12` }));
  assert(!valid({ ...search, before: "12" }));
});

test("search text has at least three characters", () => {
  for (const read of [HistoryRead.Search, HistoryRead.Sessions, HistoryRead.SessionCounts]) {
    const valid = Schema.is(read);
    assert(valid({ text: "pum" }));
    assert(!valid({ text: "pu" }));
    assert(!valid({ text: "🌏a" }));
  }
});
