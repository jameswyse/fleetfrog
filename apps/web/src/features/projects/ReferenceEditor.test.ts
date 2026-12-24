import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { draft } from "./referenceDraft.ts";
import { ReferenceEditor } from "./ReferenceEditor.ts";
import { snapshot, projectId } from "./testProjects.ts";

function start() {
  return HtmlScene.start(ReferenceEditor, {
    initial: { ...draft(), kind: "Jira" },
    snapshot,
    projectId,
    blocked: false,
  });
}

function pendingChange(scene: HtmlScene.Steps<typeof ReferenceEditor>) {
  const event = scene.current.emitted[0];
  assert(event?._tag === "Submitted" && event.submission._tag === "Project");

  return event.submission.command;
}

test("Jira project and board links retain their separate destinations", () => {
  const project = start()
    .type(HtmlLocator.role("textbox", { name: "Title" }), "Planning")
    .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } });

  const field = HtmlLocator.role("textbox", { name: "Jira project or board URL" });
  project
    .type(field, "https://user@garden.atlassian.net/browse/APP")
    .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } })
    .click("Save service");
  assert(project.query(Locator.and(field, Locator.attr("aria-invalid", "true"))));
  project
    .resolve(HtmlCommand.Focus, { found: true })
    .type(field, "https://garden.atlassian.net/browse/APP")
    .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } })
    .click("Save service");
  assert.match(pendingChange(project), {
    _tag: "AddReference",
    target: { _tag: "JiraProject", site: "garden.atlassian.net", key: "APP" },
  });

  const board = start()
    .type(HtmlLocator.role("textbox", { name: "Title" }), "Review")
    .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } });

  board
    .type(
      field,
      "https://garden.atlassian.net/jira/software/projects/APP/boards/42?selectedIssue=APP-7",
    )
    .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } })
    .click("Save service");
  assert.match(pendingChange(board), {
    _tag: "AddReference",
    target: { _tag: "JiraBoard", site: "garden.atlassian.net", boardId: "42" },
  });
});

for (const path of [
  "software/projects/APP/list",
  "software/c/projects/APP/issues?filter=mine",
  "core/projects/APP/summary",
]) {
  test("link a Jira project from " + path, () => {
    const scene = start()
      .type(HtmlLocator.role("textbox", { name: "Title" }), "Review")
      .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } })
      .type(
        HtmlLocator.role("textbox", { name: "Jira project or board URL" }),
        "https://garden.atlassian.net/jira/" + path,
      )
      .emitted({ _tag: "ChangedFeedback", edit: { _tag: "Idle" } })
      .click("Save service");

    assert.match(pendingChange(scene), {
      _tag: "AddReference",
      target: { _tag: "JiraProject", site: "garden.atlassian.net", key: "APP" },
    });
  });
}

test("a folder can be linked on a machine with repositories, or stay on the one it is already linked to", () => {
  const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-000000000000`;

  const paired = (machineId: string, label: string, repositories: boolean) => ({
    machineId,
    label,
    features: { repositories, sessions: true },
  });

  const reference = {
    linkId: id("a"),
    revision: 1,
    label: "Notes",
    purpose: "Reading",
    target: { _tag: "Folder", machineId: id("2"), path: "/srv/notes" },
  } as const;

  const withMachines = {
    ...snapshot,
    projects: snapshot.projects.map((project) => ({ ...project, references: [reference] })),
    machines: [
      paired(id("1"), "Studio", true),
      paired(id("2"), "Files", false),
      paired(id("3"), "Resolver", false),
    ],
  };

  const offered = (initial: ReturnType<typeof draft>) =>
    HtmlScene.start(ReferenceEditor, {
      initial,
      snapshot: withMachines,
      projectId,
      blocked: false,
    })
      .all(HtmlLocator.role("option"))
      .map(Locator.textOf)
      .filter((label) => ["Studio", "Files", "Resolver"].includes(label));

  assert.deepEqual(offered(draft()), ["Studio"]);
  assert.deepEqual(offered(draft(reference)), ["Studio", "Files"]);
});
