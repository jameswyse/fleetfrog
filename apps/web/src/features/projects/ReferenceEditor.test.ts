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
