import { Cause } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { ProjectError } from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { Projects } from "./Projects.ts";

const projectId = "f036d74d-b741-4c46-a7ea-cf941322049a";
const other = "f036d74d-9bad-4101-9980-137910dc4934";

const snapshot = {
  projects: [other, projectId].map((id) => ({
    projectId: id,
    name: "Orchard",
    revision: 1,
    links: [],
    references: [],
  })),
  machines: [],
  repositories: [],
};

test("returning from sessions restores the selected project and its unfinished reference", () => {
  const picker = HtmlLocator.role("combobox", { name: "Switch project" });
  const label = HtmlLocator.role("textbox", { name: "Label" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .change(picker, projectId)
    .click("Add reference")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(label, "Climate station")
    .click(HtmlLocator.role("button", { name: `Browse sessions for Orchard · ${projectId}` }));

  assert.equal(scene.query(label), undefined);
  scene.click("Back to project");
  assert.equal(scene.query(label), undefined);
  scene.loaded("projects", snapshot);
  assert.equal(HtmlLocator.value(scene.get(label)), "Climate station");
  assert.equal(HtmlLocator.value(scene.get(picker)), projectId);
});

test("after history fails, returning to a refused project keeps the previous draft hidden", () => {
  const name = HtmlLocator.role("textbox", { name: "Project name" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .type(name, "Greenhouse")
    .click("Browse sessions")
    .childFailure(History, Cause.die("History failed"));

  assert(scene.query(HtmlLocator.role("alert")));
  scene.click("Back to project").loadFailed("projects", new ProjectError({ reason: "Denied" }));
  assert.equal(scene.query(name), undefined);
  assert.equal(scene.query(HtmlLocator.role("combobox")), undefined);
});
