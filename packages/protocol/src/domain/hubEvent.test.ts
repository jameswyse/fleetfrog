import { Schema } from "effect";
import { assert, test } from "ubqtest";

import stored from "./hubEvent.stored.json" with { type: "json" };
import { HubEvent, OwnerDetail } from "./hubEvent.ts";

const storedCopy = <A, I>(schema: Schema.Codec<A, I>, values: ReadonlyArray<unknown>) => {
  const codec = Schema.toCodecJson(schema);

  return values.map((value) => Schema.encodeSync(codec)(Schema.decodeUnknownSync(codec)(value)));
};

test("audit log entries stored by earlier versions still decode", () => {
  assert.deepEqual<unknown>(storedCopy(HubEvent, stored.events), stored.events);
  assert.deepEqual<unknown>(storedCopy(OwnerDetail, stored.details), stored.details);
});

test("the stored entries include every event the audit log can record", () => {
  assert.deepEqual(
    [...new Set(stored.events.map(({ _tag }) => _tag))].toSorted(),
    Object.keys(HubEvent.cases).toSorted(),
  );
});

test("the database can read every event's tag, which it takes to be letters only", () => {
  assert.deepEqual(
    Object.keys(HubEvent.cases).filter((tag) => !/^[A-Za-z]+$/u.test(tag)),
    [],
  );
});
