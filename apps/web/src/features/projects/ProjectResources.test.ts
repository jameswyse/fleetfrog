import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectResources } from "./ProjectResources.ts";
import { projectId, snapshot } from "./testProjects.ts";

test("services open in a new tab, and linked repos are left to their own tab", () => {
  const project = {
    projectId,
    name: "Orchard",
    revision: 4,
    links: [
      {
        key: "remote:github.com/garden/firmware",
        linkId: "361516c2-7b0b-4c60-a789-1a2c0cc05287",
        revision: 2,
        purpose: "Build firmware",
        title: "Controller",
        copies: [],
      },
    ],
    references: [
      {
        label: "Planning",
        purpose: "Prioritise work",
        linkId: "11a7175d-4439-4c05-a2a6-1ab139bb0634",
        revision: 4,
        target: { _tag: "JiraBoard", site: "garden.atlassian.net", boardId: "42" },
      },
    ],
  } as const;

  const scene = HtmlScene.start(ProjectResources, {
    snapshot: { ...snapshot, projects: [project] },
    projectId,
    blocked: false,
  });

  assert(
    scene.query(
      Locator.and(
        HtmlLocator.role("link", { name: /Planning.*garden\.atlassian\.net/u }),
        Locator.attr("href", "https://garden.atlassian.net/secure/RapidBoard.jspa?rapidView=42"),
        Locator.attr("target", "_blank"),
        Locator.attr("rel", "noopener noreferrer"),
      ),
    ),
  );
  assert.equal(scene.query(Locator.text("Controller")), undefined);
});
