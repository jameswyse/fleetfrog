import { Effect, Layer, Redacted, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { windowSize } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { EventText } from "./EventText.ts";
import { FoundText } from "./sessionQueries.ts";
import { longCall, longReply, pumpSession, testSessionHub, wrappedPrompt } from "./testSessions.ts";

const Reply = Html.component({
  name: "TestLongReply",
  props: Schema.Struct({ offset: Schema.Int }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    EventText(h, {
      owner: "tester",
      purges: 0,
      session: pumpSession,
      text: Redacted.make(""),
      target: { ordinal: longReply.ordinal, match: { offset: h.props.offset, length: undefined } },
      ordinal: longReply.ordinal,
      label: "Reply",
      kind: "assistant",
    }),
});

const Prompt = Html.component({
  name: "TestWrappedPrompt",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    EventText(h, {
      owner: "tester",
      purges: 0,
      session: pumpSession,
      text: Redacted.make(""),
      target: null,
      ordinal: wrappedPrompt.ordinal,
      label: "Prompt",
      kind: "user",
    }),
});

const Call = Html.component({
  name: "TestLongCall",
  props: Schema.Struct({ match: Schema.NullOr(FoundText) }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    EventText(h, {
      owner: "tester",
      purges: 0,
      session: pumpSession,
      text: Redacted.make(""),
      target: { ordinal: longCall.ordinal, match: h.props.match },
      ordinal: longCall.ordinal,
      label: "Input",
      kind: "input",
    }),
});

const listItem = HtmlLocator.role("listitem");
const heading = HtmlLocator.role("heading", { name: "Fitting the pump" });

test(
  "a long reply opened in the middle is plain until it's shown from the start",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testSessionHub;
      const context = yield* Layer.build(hub.layer);
      const play = yield* HtmlPlay.make(Reply, { offset: 9_000 }).pipe(Effect.provide(context));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("- Tighten the clamp.")).toExist();
      assert.equal(play.root.all(listItem).length, 0);

      const { release } = yield* hub.hold("Event");
      yield* play.click(HtmlLocator.role("button", { name: "Show from the start" }));
      assert.equal(play.root.all(listItem).length, 0);
      yield* release;
      yield* play.expect(heading).toExist();
      assert(play.root.all(listItem).length > 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt that opens with a long block an app added still shows what was asked",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testSessionHub;
      const context = yield* Layer.build(hub.layer);
      const play = yield* HtmlPlay.make(Prompt, {}).pipe(Effect.provide(context));
      yield* TestHost.settle;

      yield* play.expect(Locator.text("Drain the pond")).toExist();
      assert.equal(play.root.all(HtmlLocator.role("button")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt whose next part fails to load asks for it again only when told to",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testSessionHub;
      yield* hub.interruptEventFrom(windowSize);
      const context = yield* Layer.build(hub.layer);
      const play = yield* HtmlPlay.make(Prompt, {}).pipe(Effect.provide(context));
      yield* TestHost.settle;

      const retry = HtmlLocator.role("button", { name: "Couldn’t load more. Try again" });
      yield* play.expect(retry).toExist();
      assert.equal(hub.requests.filter(({ tag }) => tag === "Event").length, 2);

      yield* hub.recover;
      yield* play.click(retry);
      yield* play.expect(Locator.text("Drain the pond")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const [name, match] of [
  ["from its start", null],
  ["at a match near its end", { offset: longCall.text.length - 6, length: 4 }],
] as const) {
  test(
    `a tool call longer than one window shows its fields when opened ${name}`,
    testEffect(() =>
      Effect.gen(function* () {
        const hub = yield* testSessionHub;
        const context = yield* Layer.build(hub.layer);
        const play = yield* HtmlPlay.make(Call, { match }).pipe(Effect.provide(context));
        yield* TestHost.settle;

        yield* play.expect(Locator.text("0644")).toExist();
        assert.deepEqual(play.root.all(Locator.tag("dt")).map(Locator.textOf), ["content", "mode"]);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
