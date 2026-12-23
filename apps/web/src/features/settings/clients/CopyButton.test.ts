import { Effect, Redacted } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CopyButton } from "./CopyButton.ts";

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
    Object.assign(globalThis, { isSecureContext: true });

    return { written, access, before };
  }),
  ({ before }) =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, "isSecureContext");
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

      const play = yield* HtmlPlay.make(CopyButton, {
        text: Redacted.make("https://hub.example.test/mcp"),
        label: "Copy address",
        tone: "secondary",
        align: "end",
        whenRefused: "Couldn’t copy. Select the address and copy it yourself.",
      });

      const status = () => Locator.textOf(play.root.get(HtmlLocator.role("status")));
      const copy = HtmlLocator.role("button", { name: "Copy address" });
      assert.equal(status(), "");

      yield* play.click(copy);
      yield* TestHost.settle;
      assert.equal(status(), "Copied");
      assert.deepEqual(written, ["https://hub.example.test/mcp"]);

      access.allowed = false;
      yield* play.click(copy);
      yield* TestHost.settle;
      assert.equal(status(), "Couldn’t copy. Select the address and copy it yourself.");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
