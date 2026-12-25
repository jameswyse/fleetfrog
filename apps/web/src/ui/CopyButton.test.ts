import { Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CopyButton } from "./CopyButton.ts";
import { clipboard } from "./testClipboard.ts";
import { playWithToasts } from "./testToasts.ts";

test(
  "says when the text was copied, and what to do when the browser refuses",
  testEffect(() =>
    Effect.gen(function* () {
      const { written, access } = yield* clipboard;

      const play = yield* playWithToasts((h) =>
        CopyButton(h, {
          props: {
            text: Redacted.make("https://hub.example.test/mcp"),
            label: "Copy address",
            tone: "secondary",
            whenCopied: "Copied the address",
            whenRefused: "Couldn’t copy. Select the address and copy it yourself.",
          },
        }),
      );

      const refused = Locator.text("Couldn’t copy. Select the address and copy it yourself.");
      const copy = HtmlLocator.role("button", { name: "Copy address" });

      yield* play.click(copy);
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Copied the address")));
      assert.deepEqual(written, ["https://hub.example.test/mcp"]);

      access.allowed = false;
      yield* play.click(copy);
      yield* TestHost.settle;
      yield* TestClock.adjust("1 hour");
      assert(play.root.query(refused));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
