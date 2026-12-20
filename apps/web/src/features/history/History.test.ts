import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { ProjectError } from "@fleetfrog/protocol/projects";

import { History } from "./History.ts";
import { focusHeading, focusPart } from "./state.ts";

const project = "f036d74d-b741-4c46-a7ea-cf941322049a";
const draftProject = "55d465aa-9bad-4101-9980-137910dc4934";
const field = HtmlLocator.role("textbox", { name: /exact text/i });

function browseFromUsage() {
  const scene = HtmlScene.start(History, { owner: "tester" });

  return scene
    .loaded("projects", {
      projects: [
        { projectId: project, name: "Orchard", revision: 1, links: [], references: [] },
        { projectId: draftProject, name: "Lantern", revision: 1, links: [], references: [] },
      ],
      machines: [],
      repositories: [],
    })
    .loaded("deletions", 0)
    .loaded("usage", [
      {
        project,
        sessions: 1,
        unknown: 0,
        incomplete: 0,
        unresolved: 0,
        unknownCached: 0,
        unknownReasoning: 0,
        input: 12,
        output: 5,
        cached: 10,
        reasoning: 3,
      },
    ])
    .resolve(focusHeading, { found: true })
    .change(HtmlLocator.role("combobox"), draftProject)
    .type(field, "pump schedule")
    .click(HtmlLocator.role("button", { name: /Browse sessions for Orchard/ }))
    .resolve(focusHeading, { found: true });
}

test("browsing from project usage keeps an unfinished search when the list closes", () => {
  const scene = browseFromUsage()
    .loaded("results", { sessions: [], before: null })
    .click("Close list");

  assert.equal(HtmlLocator.value(scene.get(field)), "pump schedule");
  assert.equal(HtmlLocator.value(scene.get(HtmlLocator.role("combobox"))), draftProject);
});

const session = {
  project,
  session: SessionId.make("8c3ac697-0521-4fb3-bf84-b676eadb4710"),
  startedAt: "2026-03-17T01:02:03.000Z",
  folder: "/work/pond",
  events: 68,
  incomplete: false,
  source: "source",
  machine: "Workshop",
  preview: "Find the pump",
};

const row = HtmlLocator.role("button", { name: /Find the pump/ });

test("losing access while browsing removes the prompt preview and the search form", () => {
  const scene = browseFromUsage().loaded("results", { sessions: [session], before: null });
  assert(scene.query(row));
  scene.loadFailed("deletions", new ProjectError({ reason: "Denied" }));
  assert.equal(scene.query(row), undefined);
  assert.equal(scene.query(field), undefined);
  assert(scene.query(HtmlLocator.role("alert")));
});

function openLongSession() {
  const scene = browseFromUsage().loaded("results", {
    sessions: [{ ...session, events: 7, incomplete: true }],
    before: null,
  });

  const events = Array.from({ length: 20 }, (_, index) => ({
    ordinal: 48 + index,
    event: { kind: "assistant" as const, body: "Update", at: null, turn: null, model: null },
  }));

  scene
    .click(row)
    .resolve(focusHeading, { found: true })
    .loaded("timeline", {
      session,
      events,
      from: null,
      reported: true,
      usage: { input: 12, output: 5, cached: 10, reasoning: 3, unresolved: 0 },
    })
    .resolve(focusPart, { found: false });

  return scene;
}

test("opening a long session from the list starts at the latest events and offers the beginning", () => {
  const scene = openLongSession();
  assert(scene.query(HtmlLocator.role("heading", { name: /49 to 68 of 68/ })));
  assert(scene.query(HtmlLocator.role("button", { name: "Back to sessions" })));
  assert(scene.query(HtmlLocator.role("button", { name: "First events" })));
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Next events" })), undefined);
});

test("going back hides old previews until the hub confirms which sessions remain", () => {
  const scene = openLongSession().click("Back to sessions");
  assert.equal(scene.query(row), undefined);
});

test("cancelling deletion waits for the hub before showing the conversation again", () => {
  const scene = openLongSession()
    .click("Delete session")
    .resolve(focusHeading, { found: true })
    .click("Cancel");

  assert.equal(scene.query(HtmlLocator.role("heading", { name: /49 to 68 of 68/ })), undefined);
});
