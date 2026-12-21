import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlPlay, HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { Dialog } from "./Dialog.ts";
import { TextField } from "./TextField.ts";

const Form = Html.component({
  name: "Form",
  model: Schema.NullOr(Schema.String),
  message: Schema.String,
}).make({
  init: () => null,
  update: (_, message) => message,
  view: (h) =>
    Dialog(h, {
      key: "edit",
      open: true,
      title: "Edit profile",
      onClose: "close",
      content: [
        TextField(h, {
          label: "Name",
          name: "name",
          value: "",
          onUpdate: (value) => value,
          hint: "Shown with your picture.",
        }),
      ],
    }),
});

const render = HtmlPlay.make(Form, {});

test(
  "pressing the backdrop leaves the dialog open",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* render;
      yield* play.click(Locator.attr("data-dialog-backdrop"));
      assert.equal(play.root.model(), null);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Escape asks to close a dismissible dialog",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* render;
      const { host } = yield* TestHost.TestHost;
      const dialog = host.mounts().find(({ mount }) => mount.name === "TrackDialog");
      assert(dialog);
      dialog.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      assert.equal(play.root.model(), "close");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a hint describes the input it accompanies",
  testEffect(() =>
    Effect.gen(function* () {
      const { root } = yield* render;
      const input = root.get(HtmlLocator.role("textbox", { name: "Name" }));
      const id = input.attrs?.["aria-describedby"];
      assert(id);
      assert.equal(Locator.textOf(root.get(Locator.attr("id", id))), "Shown with your picture.");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a modal covers the viewport with the dashboard scrim without inline styles blocked by the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { root } = yield* render;
      const backdrop = root.get(Locator.attr("data-dialog-backdrop"));
      const blocker = root.get(Locator.attr("data-dialog-blocker"));

      for (const element of [backdrop, blocker]) {
        const classes = element.attrs?.class?.split(" ");
        assert(classes?.includes("fixed"));
        assert(classes?.includes("inset-0"));
      }

      assert(backdrop.attrs?.class?.includes("bg-(--scrim)"));
      assert.equal(root.query(Locator.attr("style")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
