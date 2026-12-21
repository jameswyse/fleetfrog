import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectLinks } from "./ProjectLinks.ts";
import { RepositoryEditor } from "./RepositoryEditor.ts";
import { snapshot, projectId, other } from "./testProjects.ts";

test("the directory uses custom titles and opens resources in a new tab", () => {
  const project = {
    projectId,
    name: "Orchard",
    revision: 4,
    links: [
      {
        key: "remote:git/garden/tools",
        title: "Tools",
        purpose: "",
        linkId: "b98dc870-0237-4782-8efb-9d73a0153cbf",
        revision: 1,
        copies: [],
      },
      {
        key: "remote:192.168.1.12/garden/site",
        title: "Site",
        purpose: "",
        linkId: "7ad10453-6d1d-43c2-9758-23fc7739d468",
        revision: 1,
        copies: [],
      },
      {
        key: "remote:ssh.dev.azure.com/v3/garden/team%20one/caf%c3%a9",
        linkId: "361516c2-7b0b-4c60-a789-1a2c0cc05287",
        revision: 1,
        purpose: "",
        copies: [],
      },
      {
        key: "remote:github.com/garden/firmware",
        linkId: other,
        revision: 2,
        purpose: "Build firmware",
        title: "Controller",
        copies: [],
      },
      {
        key: "remote:github.com@example.test/not-a-host",
        linkId: "d17cceb5-e8af-4f99-ad05-a2c49e17b6f9",
        revision: 3,
        purpose: "Offline",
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

  const data = { ...snapshot, projects: [project] };

  const scene = HtmlScene.start(ProjectLinks, {
    snapshot: data,
    projectId,
    managing: true,
    blocked: false,
  });

  const link = (name: RegExp, href: string) =>
    Locator.and(
      HtmlLocator.role("link", { name }),
      Locator.attr("href", href),
      Locator.attr("target", "_blank"),
      Locator.attr("rel", "noopener noreferrer"),
    );

  assert(scene.query(link(/Controller/, "https://github.com/garden/firmware")));
  assert(
    scene.query(
      link(
        /Planning.*garden\.atlassian\.net/u,
        "https://garden.atlassian.net/secure/RapidBoard.jspa?rapidView=42",
      ),
    ),
  );
  assert(
    scene.query(
      link(/café.*Azure DevOps/u, "https://dev.azure.com/garden/team%20one/_git/caf%C3%A9"),
    ),
  );
  assert(scene.query(link(/Tools/u, "https://git/garden/tools")));
  assert(scene.query(link(/Site/u, "https://192.168.1.12/garden/site")));
  assert.equal(
    scene.all(Locator.and(HtmlLocator.role("link"), Locator.attr("target", "_blank"))).length,
    5,
  );
  assert(scene.query(Locator.and(Locator.tag("p"), Locator.text("garden/firmware"))));
  assert.equal(scene.query(Locator.text("Build firmware")), undefined);
  assert.equal(scene.query(Locator.text("Prioritise work")), undefined);
  scene.click(
    HtmlLocator.role("button", { name: "Edit link for remote:github.com/garden/firmware" }),
  );

  const event = scene.current.emitted[0];
  assert(event?._tag === "Opened" && event.page._tag === "Repository");

  const editor = HtmlScene.start(RepositoryEditor, {
    projectId,
    page: event.page,
    snapshot: data,
    blocked: false,
  }).resolve(HtmlCommand.Focus, { found: true });

  assert.equal(
    HtmlLocator.value(editor.get(HtmlLocator.role("textbox", { name: /Title/ }))),
    "Controller",
  );
  assert.equal(
    HtmlLocator.value(editor.get(HtmlLocator.role("textbox", { name: /Purpose/ }))),
    "Build firmware",
  );
});
