import { Schema } from "effect";
import { assert, test } from "ubqtest";

import stored from "./Project.aggregate.stored.json" with { type: "json" };
import { Project, evolveProject } from "./Project.aggregate.ts";

const { events, state } = Project.definition;
const eventCodec = Schema.toCodecJson(Schema.Union(events));
const stateCodec = Schema.toCodecJson(state);
const decodeEvent = Schema.decodeUnknownSync(eventCodec);
const decodeState = Schema.decodeUnknownSync(stateCodec);
const encodeEvent = Schema.encodeSync(eventCodec);
const encodeState = Schema.encodeSync(stateCodec);

test("projects stored by earlier versions replay to the same state", () => {
  for (const project of stored) {
    const replayed = project.events.reduce<typeof state.Type>(
      (current, event, index) => evolveProject(current, decodeEvent(event), { seq: index + 1 }),
      null,
    );

    assert.deepEqual(
      project.events.map((event) => encodeEvent(decodeEvent(event))),
      project.events,
    );
    assert.deepEqual(encodeState(replayed), project.state);
    assert.deepEqual(encodeState(decodeState(project.state)), project.state);
  }
});

test("the stored projects include every event a project can record", () => {
  const recorded = new Set(stored.flatMap((project) => project.events.map(({ _tag }) => _tag)));

  assert.deepEqual([...recorded].toSorted(), events.map(({ tag }) => tag).toSorted());
});
