import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { HistoryRead } from "./history.ts";

test("search cursors fit the event ID and session positions fit the record ordinal", () => {
  const valid = Schema.is(HistoryRead);
  const search = { _tag: "Search", text: "_%" };
  const read = { _tag: "Session", session: "b0000000-0000-4000-8000-000000000001" };
  assert(valid({ ...search, before: "9223372036854775807" }));
  assert(!valid({ ...search, before: "9223372036854775808" }));
  assert(!valid({ ...search, before: "0" }));
  assert(!valid({ ...search, before: " 1" }));
  assert(valid({ ...read, from: 0 }));
  assert(!valid({ ...read, from: 2147483648 }));
});
