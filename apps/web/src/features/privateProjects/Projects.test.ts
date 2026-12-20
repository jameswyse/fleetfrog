import { Cause } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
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

const matchStatus = (message: string) =>
  Locator.and(HtmlLocator.role("status", { hidden: true }), Locator.text(message));

test("folder matches stay separate from the chosen project until the owner opens one", () => {
  const machineId = "83db8c34-7c57-41df-bb17-6c367019f8cd";
  const picker = HtmlLocator.role("combobox", { name: "Switch project" });
  const search = HtmlLocator.role("searchbox", { name: "Folder path", hidden: true });
  const open = HtmlLocator.role("button", { name: `Show Orchard · ${projectId}`, hidden: true });

  const reference = {
    linkId: "f6bcdcea-51f8-42c0-ae09-a6d1d152bc59",
    purpose: "Read the design notes",
    label: "Drawings",
    revision: 1,
    target: { _tag: "Folder", machineId, path: "/work/cad" },
  } as const;

  const projects = snapshot.projects.map((project) =>
    project.projectId === projectId ? { ...project, references: [reference] } : project,
  );

  const unavailable = HtmlLocator.role("option", {
    name: `Unavailable · ${machineId}`,
    hidden: true,
  });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, machines: [{ machineId, label: "Workshop" }], projects })
    .resolve(HtmlCommand.Focus, { found: true })
    .type(search, "/work/cad");

  assert(scene.query(matchStatus("Choose a machine")));
  scene.change(
    HtmlLocator.role("combobox", { name: "Machine to search", hidden: true }),
    machineId,
  );
  assert(scene.query(open));

  const invalid = Locator.and(search, Locator.attr("aria-invalid", "true"));

  const prefixOfLength = (length: number) => "/" + "x".repeat(length - 2) + "/";

  for (const prefix of ["/", "/work/", "/work/cad/", prefixOfLength(4095)]) {
    scene.type(search, prefix);
    assert.equal(scene.query(invalid), undefined);
    assert.equal(scene.query(open), undefined);
  }

  for (const path of [
    "/work//",
    "/work/cad/../other",
    prefixOfLength(4096),
    prefixOfLength(4097),
  ]) {
    scene.type(search, path);
    assert(scene.query(invalid));
    assert(scene.query(matchStatus("Check the folder path")));
  }

  assert.equal(scene.query(open), undefined);
  scene.type(search, "/work/cad/lid");
  assert.equal(scene.query(invalid), undefined);
  assert(scene.query(Locator.text(`Workshop · ${machineId} · /work/cad/lid`)));
  assert.equal(scene.query(unavailable), undefined);
  assert(scene.query(matchStatus("One matching project")));
  assert(scene.query(Locator.text("No environment specified")));
  scene.loaded("projects", {
    ...snapshot,
    projects: projects.map((item) => ({
      ...item,
      references: item.references.map((ref) => ({
        ...ref,
        revision: 2,
        resource: "Cover",
        environment: "staging",
      })),
    })),
  });
  assert(scene.query(Locator.text("Cover · Environment: staging")));
  assert(scene.query(unavailable));

  assert.equal(HtmlLocator.value(scene.get(picker)), other);
  assert(scene.query(open));
  scene.click("Add reference").resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(Locator.text("Save or cancel your edit")));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  scene.click(open).resolve(HtmlCommand.Focus, { found: true });
  assert.equal(HtmlLocator.value(scene.get(picker)), projectId);
  scene.loaded("projects", snapshot);
  assert(scene.query(matchStatus("No matching projects")));
  assert(scene.query(unavailable));
  assert.equal(HtmlLocator.value(scene.get(picker)), projectId);
});

test("shared worktree matches show the observed branch and cannot discard a link draft", () => {
  const machineId = "1a504c8e-8b1c-4707-8718-e77b250f5f12";
  const key = "remote:example.test/backend";

  const link = {
    linkId: "383eb554-3eb4-4c5b-bbdd-bf7341ef004e",
    key,
    purpose: "Shared backend",
    revision: 1,
    copies: [
      {
        machineId,
        machine: "Workshop",
        path: "/backend",
        worktree: "/main",
        branch: "release",
        archived: false,
        online: true,
        observedAt: "2026-12-20T00:00:00Z",
      },
    ],
  };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", {
      projects: snapshot.projects.map((project) => ({ ...project, links: [link] })),
      machines: [{ machineId, label: "Workshop" }],
      repositories: [{ key: "remote:example.test/docs", label: "Notes" }],
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .change(HtmlLocator.role("combobox", { name: "Machine to search", hidden: true }), machineId)
    .type(HtmlLocator.role("searchbox", { name: "Folder path", hidden: true }), "/backend/app");

  const open = HtmlLocator.role("button", { name: `Show Orchard · ${projectId}`, hidden: true });
  const disabled = Locator.and(open, Locator.attr("disabled"));
  assert(scene.query(matchStatus("Several projects")));
  assert.equal(
    scene.all(Locator.inside(HtmlLocator.role("group"), Locator.text("Shared backend"))).length,
    2,
  );
  assert.equal(
    scene.all(Locator.inside(HtmlLocator.role("group"), Locator.text("Branch release"))).length,
    2,
  );
  assert(scene.query(open));
  assert.equal(scene.query(disabled), undefined);
  scene.change(HtmlLocator.role("combobox", { name: "Repository" }), "remote:example.test/docs");
  assert(scene.query(disabled));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  scene.type(HtmlLocator.role("textbox", { name: /Purpose/ }), "Design notes");
  assert(scene.query(disabled));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.query(disabled), undefined);
  scene.click("Add reference").resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(disabled));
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
