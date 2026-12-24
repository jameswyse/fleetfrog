import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { fleet } from "../actions/testActionTargets.ts";
import { RepositoryToolbar } from "./RepositoryToolbar.ts";

const props = {
  fleet,
  layout: defaultRepositoryLayout,
  query: "shop",
  filter: "all" as const,
  live: true,
  archived: 0,
  covered: false,
  compact: false,
};

const search = Locator.attr("aria-label", "Search repositories");

test("slash focuses and selects the search outside editable fields and dialogs", () => {
  const scene = HtmlScene.start(RepositoryToolbar, props);
  scene.props({ ...props, covered: true });
  assert.throws(() => scene.fireDocument("keydown", { key: "/" }), /nothing listens/);
  scene.props(props);
  scene.fireDocument("keydown", { key: "/", editable: true }).expectIgnored();
  scene.fireDocument("keydown", { key: "/", modal: true }).expectIgnored();
  scene.fireDocument("keydown", { key: "/" }).expectDefaultPrevented();
  assert.equal(scene.pending.length, 2);
  scene.resolve(HtmlCommand.Focus, { found: true }).resolve(HtmlCommand.Select, { found: true });
});
test("typing, clearing and switching filters report the new route values and show matching counts", () => {
  const scene = HtmlScene.start(RepositoryToolbar, props);
  assert.equal(HtmlLocator.value(scene.get(search)), "shop");
  const all = HtmlLocator.role("radio", { name: /All\s*1/ });
  assert.equal(HtmlLocator.checked(scene.get(all)), true);
  scene.type(search, "missing").emitted({ _tag: "Searched", query: "missing" });
  scene.props({ ...props, query: "missing" });
  assert(scene.query(HtmlLocator.role("radio", { name: /All\s*0/ })));
  scene
    .click(HtmlLocator.role("radio", { name: /Has changes/ }))
    .emitted({ _tag: "Filtered", filter: "changes" });
  scene
    .click(HtmlLocator.role("button", { name: "Clear the search" }))
    .emitted({ _tag: "Searched", query: "" });
  assert.match(scene.pending[0]?.command.args, { ref: { key: /search/ } });
  scene.resolve(HtmlCommand.Focus, { found: true });
});
