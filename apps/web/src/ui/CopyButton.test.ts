import { Effect, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CopyButton } from "./CopyButton.ts";
import { playWithToasts } from "./testToasts.ts";

const clipboard = Effect.acquireRelease(
  Effect.sync(() => {
    const written: string[] = [];
    const access = { allowed: true };

    const writeText = (text: string) =>
      access.allowed
        ? Promise.resolve(void written.push(text))
        : Promise.reject(new Error("NotAllowedError"));

    const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText } },
      configurable: true,
    });

    return { written, access, before };
  }),
  ({ before }) =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, "navigator");

      if (before) {
        Object.defineProperty(globalThis, "navigator", before);
      }
    }),
);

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
