import { Effect } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { ProjectError } from "@fleetfrog/protocol/projects";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { History } from "./History.ts";
import { focusHeading, focusPart } from "./state.ts";

const project = "f036d74d-b741-4c46-a7ea-cf941322049a";
const draftProject = "55d465aa-9bad-4101-9980-137910dc4934";

const projects = {
  projects: [
    { projectId: project, name: "Orchard", revision: 1, links: [], references: [] },
    { projectId: draftProject, name: "Lantern", revision: 1, links: [], references: [] },
  ],
  machines: [],
  repositories: [],
};

const field = HtmlLocator.role("textbox", { name: /exact text/i });

test(
  "History opens on its own with no project selected even before the hub is reachable",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(History, { owner: "tester" });
      const picker = play.root.get(HtmlLocator.role("combobox"));
      assert.equal(HtmlLocator.value(picker), "");
      yield* play.expect(HtmlLocator.role("button", { name: "Back to project" })).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: "Codex history" })).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a project opens its session list and starts the next search in the same project", () => {
  const scene = HtmlScene.start(History, { owner: "tester", fromProject: project })
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("usage", [])
    .loaded("results", { sessions: [], before: null })
    .resolve(focusHeading, { found: true });

  const picker = HtmlLocator.role("combobox");

  const projectInResults = Locator.and(
    Locator.text("Orchard"),
    Locator.not(HtmlLocator.role("option")),
  );

  assert(scene.query(HtmlLocator.role("heading", { name: /Sessions/ })));
  assert(scene.query(projectInResults));
  assert.equal(HtmlLocator.value(scene.get(picker)), project);
  scene
    .type(field, "pump schedule")
    .click(HtmlLocator.role("button", { name: "Search" }))
    .loaded("results", { hits: [], before: null });
  assert(scene.query(Locator.and(projectInResults, Locator.text("pump schedule"))));
});

test("model rows separate unattributed tokens from a named model and keep zero distinct from unknown", () => {
  const totals = {
    project,
    sessions: 2,
    unknown: 0,
    incomplete: 0,
    unresolved: 0,
    unknownCached: 0,
    unknownReasoning: 0,
    input: null,
    output: 3,
    cached: 0,
    reasoning: 0,
  };

  const scene = HtmlScene.start(History, { owner: "tester" })
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("usage", [totals])
    .resolve(focusHeading, { found: true });

  const table = HtmlLocator.role("table", { name: /Tokens by model.*Orchard/, hidden: true });
  assert.equal(scene.query(table), undefined);
  scene.loaded("usage", [
    {
      ...totals,
      byModel: [
        { model: "unknown", input: null, output: 0 },
        { model: null, input: 40, output: 3 },
      ],
    },
  ]);

  assert(scene.query(table));

  const row = (name: RegExp) =>
    Locator.inside(table, HtmlLocator.role("row", { name, hidden: true }));

  assert(scene.query(row(/^unknown\s*Unknown\s*0$/)));
  assert(scene.query(row(/^Model unknown\s*40\s*3$/)));

  scene.loaded("usage", [{ ...totals, byModel: [{ model: "swift", input: null, output: 3 }] }]);
  assert(scene.query(row(/^swift\s*Unknown\s*3$/)));
  assert.equal(scene.query(Locator.text("Model unknown")), undefined);

  scene.loaded("usage", [{ ...totals, input: 0, output: 0, byModel: [] }]);
  assert.equal(scene.query(table), undefined);
  assert.equal(scene.query(Locator.text("Model unknown")), undefined);
});

function browseFromUsage() {
  const scene = HtmlScene.start(History, { owner: "tester" });

  return scene
    .loaded("projects", projects)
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

test(
  "retrying a refused session returns to the original project list and clears private input",
  testEffect(() =>
    Effect.gen(function* () {
      const back = HtmlLocator.role("button", { name: "Back to project" });
      const picker = HtmlLocator.role("combobox");

      const scene = yield* HtmlScene.make(
        History,
        { owner: "tester", fromProject: project },
        {
          slots: (h) => ({ back: h.button("Back to project") }),
        },
      );

      scene
        .resolve(focusHeading, { found: true })
        .loaded("projects", projects)
        .loaded("deletions", 0)
        .loaded("usage", [])
        .loaded("results", { sessions: [session], before: null });
      assert(scene.query(back));
      scene.type(field, "Unfinished question").click(row).resolve(focusHeading, { found: true });
      assert.equal(scene.query(back), undefined);
      scene
        .loadFailed("timeline", new ProjectError({ reason: "Denied" }))
        .resolve(focusHeading, { found: true });
      assert.equal(scene.query(field), undefined);
      assert(scene.query(back));
      scene
        .click("Retry")
        .resolve(focusHeading, { found: true })
        .loaded("projects", projects)
        .loaded("deletions", 1)
        .loaded("usage", []);
      assert.equal(HtmlLocator.value(scene.get(picker)), project);
      assert.equal(HtmlLocator.value(scene.get(field)), "");
      assert.equal(scene.query(row), undefined);
      scene.loaded("results", { sessions: [], before: null });
      assert(scene.query(HtmlLocator.role("heading", { name: /Sessions/ })));
      assert(scene.query(back));
    }),
  ),
);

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
