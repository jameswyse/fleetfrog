import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { GroupList } from "./GroupList.ts";
import { snapshot, projectId, other } from "./testProjects.ts";

test("group settings count assignments that arrived before the project list caught up", () => {
  const scene = HtmlScene.start(GroupList, {
    blocked: false,

    snapshot: {
      ...snapshot,
      projects: [],
      directory: {
        revision: 2,
        groups: [{ id: other, revision: 1, name: "Garden", color: null, icon: null }],
        appearances: [{ projectId, groupId: other, revision: 1, icon: null }],
      },
    },
  });

  assert(scene.query(Locator.text("1 project")));
});
