import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectList, ListMessage } from "./ProjectList.ts";
import { snapshot, projectId, other } from "./testProjects.ts";

const props = {
  snapshot,
  projectId,

  panel: "Browse" as const,
  blocked: false,
  reveal: null,
};

test("search reveals a collapsed group without changing its collapsed state", () => {
  const scene = HtmlScene.start(ProjectList, {
    ...props,
    snapshot: {
      ...snapshot,
      directory: {
        revision: 2,
        groups: [{ id: other, revision: 1, name: "Work", color: "green", icon: null }],
        appearances: [{ projectId, groupId: other, icon: null, revision: 1 }],
      },
    },
  });

  const item = HtmlLocator.role("button", { name: `Orchard · ${projectId}` });
  const search = HtmlLocator.role("searchbox", { name: "Search projects" });
  assert(scene.query(item));
  scene.click(HtmlLocator.role("button", { name: "Work" }));
  assert.equal(scene.query(item), undefined);
  scene.type(search, "orchard");
  assert(scene.query(item));
  scene.type(search, "");
  assert.equal(scene.query(item), undefined);
});

test("empty groups stay out of the sidebar", () => {
  const scene = HtmlScene.start(ProjectList, {
    ...props,
    snapshot: {
      ...snapshot,
      directory: {
        revision: 1,
        groups: [{ id: other, revision: 1, name: "Garden", color: "green", icon: null }],
        appearances: [],
      },
    },
  });

  assert.equal(scene.query(HtmlLocator.role("button", { name: "Garden" })), undefined);
});

test("dropping a project into a group preserves its icon and checks the current revision", () => {
  const scene = Story.start(ProjectList, {
    ...props,
    snapshot: {
      ...snapshot,
      directory: {
        revision: 3,
        groups: [{ id: other, name: "Garden", icon: null, color: null, revision: 1 }],
        appearances: [{ projectId, revision: 2, icon: "leaf", groupId: null }],
      },
    },
  });

  scene.send(ListMessage.StartedDrag({ id: projectId })).send(ListMessage.Dropped({ id: other }));
  assert.deepEqual(scene.current.emitted, [
    {
      _tag: "Submitted",
      submission: {
        _tag: "Directory",
        change: { _tag: "SetAppearance", projectId, icon: "leaf", revision: 2, groupId: other },
      },
    },
  ]);
});
