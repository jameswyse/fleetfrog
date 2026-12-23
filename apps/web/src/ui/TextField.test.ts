import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { TextField } from "./TextField.ts";

const Editor = Html.component({
  name: "Editor",
  props: Schema.Struct({ saving: Schema.Boolean }),
  model: Schema.String,
  message: Schema.String,
}).make({
  init: () => "Work",
  update: (_, value) => value,
  view: (h, value) =>
    TextField(h, {
      name: "name",
      label: "Name",
      value,
      disabled: h.props.saving,
      onUpdate: (next) => next,
    }),
});

test("a disabled text field keeps its value until editing resumes", () => {
  const scene = HtmlScene.start(Editor, { saving: true });
  const input = HtmlLocator.role("textbox", { name: "Name" });
  scene.expect(input).toBeDisabled();
  assert.throws(() => scene.type(input, "Other"), Error);
  assert.equal(HtmlLocator.value(scene.get(input)), "Work");
  scene.props({ saving: false });
  scene.type(input, "Tools");
  assert.equal(HtmlLocator.value(scene.get(input)), "Tools");
});
