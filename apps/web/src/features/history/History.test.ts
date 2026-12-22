import { Deferred, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { patchedRoute } from "#/app/testNavigation.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  ExecutorCallId,
  NativeSessionId,
  SessionId,
  SourceId,
} from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ClientEditor, ClientEvents } from "./ClientEditor.ts";
import { History, HistoryView } from "./History.ts";
import {
  ClientGrants,
  Deletions,
  focusHeading,
  focusPart,
  Message,
  Projects,
  refreshUsage,
  Results,
  SaveHistory,
  ReadReceipts,
  Sources,
  Timeline,
  Usage,
} from "./historyModel.ts";
import { HistoryRoute } from "./historyPlace.ts";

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

const props = { owner: "tester", route: AppRoute.History() };

const projectSessions = {
  owner: "tester",
  route: AppRoute.Project({
    params: { projectId: project },
    search: { view: "sessions", list: project },
  }),
};

function settleFocus(scene: HtmlScene.Steps<typeof History>) {
  while (scene.pending.some(({ command }) => command.name === focusHeading.name)) {
    scene.resolve(focusHeading, { found: true });
  }

  return scene;
}

function land(scene: HtmlScene.Steps<typeof History>) {
  const { route } = patchedRoute(HistoryRoute, scene.current.props.route, scene.pending);
  settleFocus(scene.resolve(Router.PatchSearch, "navigated"));

  return settleFocus(scene.props({ ...scene.current.props, route }));
}

const field = HtmlLocator.role("textbox", { name: /exact text/i });

test(
  "History opens on its own with no project selected even before the hub is reachable",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(History, props);
      const picker = play.root.get(HtmlLocator.role("combobox"));
      assert.equal(HtmlLocator.value(picker), "");
      yield* play.expect(HtmlLocator.role("button", { name: "Back to project" })).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: "Session history" })).toBeFocused();
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Router.memory({ routes: AppRoute, url: AppRoute.print(props.route) }),
        Layer.mock(OwnerClient, { request: () => Effect.never }),
      ]),
    ),
  ),
);

test("a project opens its session list and starts the next search in the same project", () => {
  const scene = HtmlScene.start(History, projectSessions)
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
  settleFocus(
    scene.type(field, "pump schedule").click(HtmlLocator.role("button", { name: "Search" })),
  ).loaded("results", { hits: [], before: null });
  assert(scene.query(Locator.and(projectInResults, Locator.text("pump schedule"))));
});

test("model rows separate unattributed tokens from a named model and keep zero distinct from unknown", () => {
  const totals = {
    project,
    byModel: [],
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

  const scene = HtmlScene.start(History, props)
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
  const scene = HtmlScene.start(History, props)
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("usage", [
      {
        project,
        byModel: [],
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
    .click(HtmlLocator.role("button", { name: /Browse sessions for Orchard/ }));

  return land(scene);
}

test("browsing from project usage keeps an unfinished search when the list closes", () => {
  const scene = land(
    browseFromUsage().loaded("results", { sessions: [], before: null }).click("Close list"),
  );

  assert.equal(HtmlLocator.value(scene.get(field)), "pump schedule");
  assert.equal(HtmlLocator.value(scene.get(HtmlLocator.role("combobox"))), draftProject);
});

const session = {
  project,
  tool: "codex" as const,
  importProject: project,
  requiredProjects: [project] as const,
  nativeSession: NativeSessionId.make("8c3ac697-0521-4fb3-bf84-b676eadb4710"),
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
  scene.loadFailed("deletions", new Denied());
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

      const scene = yield* HtmlScene.make(History, projectSessions, {
        slots: (h) => ({ back: h.button("Back to project") }),
      });

      scene
        .resolve(focusHeading, { found: true })
        .loaded("projects", projects)
        .loaded("deletions", 0)
        .loaded("usage", [])
        .loaded("results", { sessions: [session], before: null });
      assert(scene.query(back));
      land(scene.type(field, "Unfinished question").click(row));
      assert.equal(scene.query(back), undefined);
      land(scene.loadFailed("timeline", new Denied()));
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

  land(scene.click(row))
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

test(
  "returning from either tool call focuses its result and keeps the selected text",
  testEffect(() =>
    Effect.gen(function* () {
      const common = { at: null, turn: null, model: null };
      const first = { ...common, call: "one" };
      const second = { ...common, call: "two" };
      const usage = { input: 12, output: 5, cached: 10, reasoning: 3, unresolved: 0 };
      const recording = { ...session, events: 5 };
      const reference = ExecutorCallId.make("call_0123456789abcd");
      const interrupted = ExecutorCallId.make("call_efghjkmnpqrstv");
      const failed = ExecutorCallId.make("call_0123456789wxyz");

      const events = (body: string) =>
        [
          { ordinal: 0, event: { ...common, kind: "session", body: "/work/pond" } },
          {
            ordinal: 1,
            event: { ...first, kind: "call", name: "read", body: "files" },
            counterpart: 3,
          },
          {
            ordinal: 2,
            event: { ...second, kind: "call", name: "find", body: "parts" },
            counterpart: 4,
          },
          {
            ordinal: 3,
            event: { ...first, kind: "result", body },
            length: 12000,
            counterpart: 1,
            executorCalls: [reference],
          },
          {
            ordinal: 4,
            event: { ...second, kind: "result", body: "Found" },
            counterpart: 2,
            executorCalls: [interrupted, failed],
          },
        ] as const;

      const firstCall = yield* Deferred.make<void>();

      const view = HistoryView.pipe(
        Component.provide([
          SaveHistory.layer,
          ReadReceipts.layer,
          Sources.toLayer(() => Effect.succeed([])),
          ClientGrants.toLayer(() => Effect.succeed([])),
          Projects.toLayer(() => Effect.succeed(projects)),
          Deletions.toLayer(() => Effect.succeed(0)),
          Usage.toLayer(() => Effect.succeed([])),
          Results.toLayer(() => Effect.succeed({ sessions: [recording], before: null })),
          Timeline.toLayer(({ request }) =>
            Effect.gen(function* () {
              const { window } = request;
              const from = "from" in request ? request.from : 0;

              if (from === 1) {
                yield* Deferred.await(firstCall);
              }

              const part =
                window !== "latest" && window.ordinal === 3 && window.offset === 8192
                  ? "Pump running"
                  : "Checking pump";

              return {
                session: recording,
                reported: true,
                usage,
                from: null,
                events: events(part).slice(from),
              };
            }),
          ),
        ]),
      );

      const Navigation = UiSchema.TaggedEnum({ ChangedRoute: { route: HistoryRoute } });

      const page = Html.component({
        name: "HistoryPage",
        props: Schema.Struct({ route: HistoryRoute }),
        model: HistoryRoute,
        message: Navigation,
      }).make({
        init: ($) => $.set($.props.route),
        update: { ChangedRoute: ($, { route }) => $.set(route) },
        subscriptions: ({ model }) => [
          Router.subscription(HistoryRoute, model, (route) => Navigation.ChangedRoute({ route })),
        ],
        view: (h, route) => view(h, { props: { owner: "tester", route } }),
      });

      const play = yield* HtmlPlay.make(page, { route: props.route });
      yield* play.click(HtmlLocator.role("button", { name: "Browse sessions" }));
      yield* play.click(row);
      yield* play.click("Next part");
      const previous = HtmlLocator.role("button", { name: "Previous part" });
      assert(play.root.query(previous));
      yield* play.click(HtmlLocator.role("button", { name: /View tool call.*2/ }));
      yield* play.expect(previous).toBeAbsent();
      yield* Deferred.succeed(firstCall, undefined);
      yield* play.expect(HtmlLocator.role("heading", { name: /^2 .*Tool call/ })).toBeFocused();
      yield* play.click(HtmlLocator.role("button", { name: /View tool result.*4/ }));
      yield* play.expect(HtmlLocator.role("heading", { name: /^4 .*Tool result/ })).toBeFocused();
      assert(play.root.query(previous));

      yield* play.click(HtmlLocator.role("button", { name: /View tool call.*3/ }));
      yield* play.expect(HtmlLocator.role("heading", { name: /^3 .*Tool call/ })).toBeFocused();
      yield* play.click(HtmlLocator.role("button", { name: /View tool result.*5/ }));
      yield* play.expect(HtmlLocator.role("heading", { name: /^5 .*Tool result/ })).toBeFocused();
      assert(play.root.query(previous));
      assert(play.root.query(Locator.text("Pump running")));
      const single = HtmlLocator.role("textbox", { name: /Executor call reference.*event 4/ });
      yield* play.focus(single);
      assert.equal(HtmlLocator.value(play.root.get(single)), reference);
      const disclosure = Locator.text("Executor call references · 2 for event 5");
      yield* play.focus(disclosure);
      yield* play.expect(disclosure).toBeFocused();
      assert.equal(
        HtmlLocator.value(
          play.root.get(HtmlLocator.label("Executor call reference 1 for event 5")),
        ),
        interrupted,
      );
      assert.equal(
        HtmlLocator.value(
          play.root.get(HtmlLocator.label("Executor call reference 2 for event 5")),
        ),
        failed,
      );
      assert(play.root.query(HtmlLocator.role("heading", { name: "Events 1 to 5 of 5" })));
      yield* play.expect(HtmlLocator.role("button", { name: "Next part" })).toBeAbsent();
      assert(play.root.query(HtmlLocator.role("button", { name: "Back to sessions" })));
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Router.memory({ routes: AppRoute, url: AppRoute.print(props.route) }),
        Layer.mock(OwnerClient, { request: () => Effect.never }),
      ]),
    ),
  ),
);

test("a recording without a unique tool match leaves the text readable and offers no jump", () => {
  const result = { kind: "result" as const, at: null, turn: null, model: null };

  const scene = openLongSession().loaded("timeline", {
    session,
    from: null,
    reported: false,
    usage: { input: 0, output: 0, cached: 0, reasoning: 0, unresolved: 0 },
    events: [
      { ordinal: 65, event: { ...result, call: "unknown", body: "Older recording" } },
      {
        ordinal: 66,
        event: { ...result, call: "two", body: "Part one" },
        counterpart: "ambiguous",
      },
      {
        ordinal: 67,
        event: { ...result, call: "other", body: "Orphaned result" },
        counterpart: "missing",
      },
    ],
  });

  assert.equal(scene.query(HtmlLocator.role("button", { name: /View tool/ })), undefined);
  assert(scene.query(Locator.text("Older recording")));
  assert(scene.query(Locator.text("Part one")));
  assert(scene.query(Locator.text("Orphaned result")));
});

const moveTarget = HtmlLocator.role("button", { name: /Move to Lantern/, hidden: true });
const commitMove = HtmlLocator.role("button", { name: "Move session" });
const originalTitle = HtmlLocator.role("heading", { name: /Orchard/ });

const movable = {
  session: { ...session, importProject: project, events: 0, incomplete: true },
  events: [],
  from: null,
  reported: false,
  usage: { input: 0, output: 0, cached: 0, reasoning: 0, unresolved: 0 },
};

function chooseDestination() {
  const scene = openLongSession().loaded("timeline", movable);
  scene.click(moveTarget).resolve(focusHeading, { found: true });

  return scene;
}

test("moving a session requires a different project", () => {
  const scene = openLongSession();
  scene
    .loaded("projects", { ...projects, projects: projects.projects.slice(0, 1) })
    .loaded("timeline", movable);
  assert.equal(scene.query(Locator.text("Move session")), undefined);
  scene.loadFailed("projects", new ProjectsUnavailable());
  assert.equal(scene.query(moveTarget), undefined);
  assert(scene.query(HtmlLocator.role("button", { name: "Back to sessions" })));
});

test("a move names both projects and waits for the recording before showing the new assignment", () => {
  const scene = chooseDestination();
  assert(scene.query(Locator.text("From Orchard")));
  assert(scene.query(Locator.text("To Lantern")));
  assert(scene.query(Locator.text(session.session)));

  const change = Redacted.make({
    _tag: "Move",
    session: session.session,
    from: project,
    project: draftProject,
  } as const);

  scene
    .click(commitMove)
    .resolve(SaveHistory.make({ owner: "tester", change }), Message.Saved())
    .resolve(focusHeading, { found: true });
  assert.equal(scene.query(originalTitle), undefined);
  scene
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("timeline", { ...movable, session: { ...movable.session, project: draftProject } });
  assert(scene.query(HtmlLocator.role("heading", { name: /Lantern/ })));
  assert(scene.query(Locator.text("Originally imported into Orchard")));
  assert(scene.query(HtmlLocator.role("button", { name: /Move to Orchard/, hidden: true })));
  land(scene.click("Back to sessions"));
  assert.equal(HtmlLocator.value(scene.get(field)), "pump schedule");
  assert.equal(HtmlLocator.value(scene.get(HtmlLocator.role("combobox"))), project);
  assert.equal(scene.query(row), undefined);
});

test("a second move identifies the original project for new sessions", () => {
  const original = {
    projectId: "36e1b9b3-0b69-40bb-8496-a66051429b41",
    name: "Glasshouse",
    revision: 1,
    links: [],
    references: [],
  };

  const scene = openLongSession()
    .loaded("projects", { ...projects, projects: [...projects.projects, original] })
    .loaded("timeline", {
      ...movable,
      session: { ...movable.session, importProject: original.projectId },
    })
    .click(moveTarget)
    .resolve(focusHeading, { found: true });

  assert(scene.query(commitMove));
  assert(scene.query(Locator.text("Orchard")));
  assert(scene.query(Locator.text("Lantern")));
  assert(scene.query(Locator.text("Glasshouse")));
});

for (const reason of ["Conflict", "Unavailable"] as const) {
  test(`a move with a ${reason} reply reloads the session before another move`, () => {
    const scene = chooseDestination();
    scene
      .click(commitMove)
      .resolve(SaveHistory, Message.Failed({ reason }))
      .resolve(focusHeading, { found: true });
    assert.equal(scene.query(commitMove), undefined);
    assert.equal(scene.query(originalTitle), undefined);
    scene.loaded("projects", projects).loaded("deletions", 0).loaded("timeline", movable);
    assert(scene.query(originalTitle));
    assert(scene.query(moveTarget));
    const outcome = reason === "Conflict" ? "changed elsewhere" : "didn't confirm";
    assert(scene.query(Locator.and(HtmlLocator.role("status"), Locator.text(outcome))));
    scene
      .click(moveTarget)
      .resolve(focusHeading, { found: true })
      .click(commitMove)
      .resolve(SaveHistory, Message.Saved())
      .resolve(focusHeading, { found: true });
    assert.equal(scene.query(commitMove), undefined);
  });
}

test("a Claude search match opens the FleetFrog recording and identifies the original session separately", () => {
  const nativeSession = NativeSessionId.make(draftProject);

  const hit = {
    id: "17",
    project,
    tool: "claude-code",
    session: session.session,
    ordinal: 1,
    kind: "assistant",
    offset: 0,
    snippet: "pump schedule",
    incomplete: false,
  } as const;

  const scene = HtmlScene.start(History, props)
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("usage", [])
    .resolve(focusHeading, { found: true })
    .type(field, "pump schedule")
    .click(HtmlLocator.role("button", { name: "Search" }))
    .resolve(refreshUsage, Component.noop);

  land(scene)
    .loaded("results", { hits: [hit], before: null })
    .click(HtmlLocator.role("button", { name: /Claude Code.*Event 2.*Open session/ }));

  land(scene).loaded("timeline", {
    session: { ...session, tool: "claude-code", nativeSession, events: 4 },
    events: [
      {
        ordinal: 1,
        event: { kind: "assistant", at: null, turn: null, model: "swift", body: hit.snippet },
      },
      {
        ordinal: 2,
        event: {
          kind: "usage",
          at: null,
          turn: null,
          model: "swift",
          request: "req",
          last: null,
          total: null,
          claude: {
            message: "msg",
            uncached: 2,
            cached: 1,
            cacheWrite: 2,
            output: 2,
            reasoning: null,
          },
        },
      },
      {
        ordinal: 3,
        event: {
          kind: "usage",
          at: null,
          turn: null,
          model: "heron",
          request: "req",
          last: null,
          total: null,
          claude: {
            message: "msg",
            uncached: 6,
            cached: 1,
            cacheWrite: null,
            output: 3,
            reasoning: null,
            advisor: 0,
          },
        },
      },
    ],
    from: null,
    reported: true,
    usage: { input: 12, output: 5, cached: 2, reasoning: null, unresolved: 0 },
  });

  assert(scene.query(Locator.text(`FleetFrog session ID ${session.session}`)));
  assert(scene.query(Locator.text(`Claude Code session ID ${nativeSession}`)));
  assert(scene.query(Locator.text("Response usage")));
  assert.equal(scene.all(Locator.text("Uncached input")).length, 2);
  assert(scene.query(Locator.text("Cache writes: 2")));
  assert(scene.query(Locator.text("Advisor usage")));
  assert(scene.query(Locator.text("Cache writes: Unknown")));
});

test("a Codex approval leaves the same checkout available for Claude Code", () => {
  const machine = MachineId.make("1a504c8e-8b1c-4707-8718-e77b250f5f12");
  const folder = "/work/fruit";

  const link = {
    linkId: "383eb554-3eb4-4c5b-bbdd-bf7341ef004e",
    key: "remote:example.test/fruit",
    purpose: "Harvest",
    revision: 1,
    copies: [
      {
        machineId: machine,
        machine: "Workshop",
        path: folder,
        worktree: null,
        branch: "main",
        archived: false,
        online: true,
        observedAt: "2026-12-20T00:00:00Z",
      },
    ],
  };

  const snapshot = {
    ...projects,
    projects: [{ projectId: project, name: "Orchard", revision: 1, links: [link], references: [] }],
  };

  const codex = {
    id: SourceId.make(draftProject),
    machine,
    project,
    folder,
    repository: link.key,
    tool: "codex",
    active: true,
  } as const;

  const scene = browseFromUsage()
    .loaded("results", { sessions: [], before: null })
    .click(HtmlLocator.role("button", { name: "Sources and access" }));

  land(scene)
    .loaded("projects", snapshot)
    .loaded("deletions", 0)
    .loaded("sources", [{ ...codex, repository: "remote:example.test/veg" }])
    .loaded("grants", []);

  const preview = Locator.text(`fleetfrog history preview ${codex.id}`);
  const upload = Locator.text(`fleetfrog history import ${codex.id}`);
  assert.equal(scene.query(preview), undefined);
  assert.equal(scene.query(upload), undefined);
  assert(scene.query(Locator.text("remote:example.test/veg")));
  assert(scene.query(HtmlLocator.role("button", { name: /Stop Codex imports/ })));

  scene
    .click(HtmlLocator.role("button", { name: "Refresh" }))
    .resolve(focusHeading, { found: true })
    .loaded("projects", snapshot)
    .loaded("deletions", 0)
    .loaded("sources", [codex])
    .loaded("grants", []);
  assert(scene.query(preview));
  assert(scene.query(upload));

  const approve = HtmlLocator.role("button", { name: /Approve Claude Code/ });
  assert.equal(scene.query(HtmlLocator.role("button", { name: /Approve Codex/ })), undefined);
  scene.click(approve).resolve(focusHeading, { found: true });
  assert(scene.query(Locator.text("Clients with history access")));
  assert(scene.query(Locator.text("Sessions with subagents stay local")));
  assert(scene.query(Locator.text(link.key)));

  const change = Redacted.make({
    _tag: "Approve",
    repository: link.key,
    tool: "claude-code",
    machine,
    project,
    folder,
  } as const);

  scene
    .click(approve)
    .resolve(SaveHistory.make({ owner: "tester", change }), Message.Saved())
    .resolve(focusHeading, { found: true })
    .loaded("projects", snapshot)
    .loaded("grants", [])
    .loaded("deletions", 0)
    .loaded("sources", [codex, { ...codex, id: SourceId.make(project), tool: "claude-code" }]);
  assert.equal(scene.query(approve), undefined);
  assert(scene.query(Locator.text(`fleetfrog history preview ${project}`)));
  assert(scene.query(HtmlLocator.role("button", { name: /Stop Codex imports/ })));
  const stop = HtmlLocator.role("button", { name: /Stop Claude Code imports/ });
  scene
    .click(stop)
    .resolve(focusHeading, { found: true })
    .click(stop)
    .resolve(
      SaveHistory.make({
        owner: "tester",
        change: Redacted.make({ _tag: "Stop", source: SourceId.make(project) } as const),
      }),
      Message.Saved(),
    )
    .resolve(focusHeading, { found: true })
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("sources", [codex])
    .loaded("grants", []);
  assert(scene.query(HtmlLocator.role("button", { name: /Stop Codex imports/ })));
  assert.equal(scene.query(preview), undefined);
  assert.equal(scene.query(upload), undefined);
});

test("the first reader's recovery notice survives a failed client list and retry", () => {
  const scene = browseFromUsage()
    .loaded("results", { sessions: [], before: null })
    .click(HtmlLocator.role("button", { name: "Sources and access" }));

  land(scene)
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("sources", [])
    .loaded("grants", []);

  scene.click(HtmlLocator.role("button", { name: "Connect reader" }));
  assert(scene.query(HtmlLocator.role("heading", { name: "Client access", level: 1 })));
  const notice = `Check client ID ${draftProject}.`;
  scene
    .childEmit(ClientEditor, ClientEvents.Closed({ notice }))
    .resolve(focusHeading, { found: true })
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("sources", [])
    .loadFailed("grants", new ProjectsUnavailable())
    .click("Retry")
    .resolve(focusHeading, { found: true })
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("sources", [])
    .loaded("grants", []);
  assert(scene.query(Locator.text(notice)));
});

test("an unconfirmed permission change reloads the client list without offering a blind retry", () => {
  const permission = HtmlLocator.role("button", { name: /Edit access for Unnamed client/ });

  const grant = {
    id: draftProject,
    access: "edit",
    historyRead: false,
    label: null,
    projects: "all",
    revision: 1,
  } as const;

  const scene = browseFromUsage()
    .loaded("results", { sessions: [], before: null })
    .click(HtmlLocator.role("button", { name: "Sources and access" }));

  land(scene)
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("sources", [])
    .loaded("grants", [grant])
    .click(permission)
    .childEmit(ClientEditor, ClientEvents.Closed({ notice: "Check the current client access." }))
    .resolve(focusHeading, { found: true });

  assert.equal(scene.query(permission), undefined);
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Retry" })), undefined);
  scene.loaded("grants", [{ ...grant, historyRead: true, revision: 2 }]);
  assert(scene.query(Locator.text("Can edit projects · History on")));
  assert(scene.query(permission));
});

test("going back hides old previews until the hub confirms which sessions remain", () => {
  const scene = land(openLongSession().click("Back to sessions"));
  assert.equal(scene.query(row), undefined);
});

test("cancelling deletion waits for the hub before showing the conversation again", () => {
  const scene = openLongSession()
    .click("Delete session")
    .resolve(focusHeading, { found: true })
    .click("Cancel");

  assert.equal(scene.query(HtmlLocator.role("heading", { name: /49 to 68 of 68/ })), undefined);
});

test("a link to a part of a session reads that part", () => {
  const url = `/history?session=${session.session}&from=48&event=50&offset=8192`;
  const link = Option.getOrThrow(AppRoute.parse(url));
  assert(link._tag === "History");
  const scene = HtmlScene.start(History, { owner: "tester", route: link });
  const timeline = scene.queryInfo.find(({ name }) => name === "timeline");

  assert.match(timeline?.args, {
    request: { session: session.session, from: 48, window: { ordinal: 50, offset: 8192 } },
  });
  assert.equal(AppRoute.print(link), url);
});

test("leaving a session closes its unconfirmed deletion", () => {
  const scene = openLongSession();
  const opened = scene.current.props;
  const confirm = HtmlLocator.role("button", { name: "Delete session" });
  settleFocus(scene.click("Delete session"));
  assert.equal(scene.query(HtmlLocator.role("heading", { name: /49 to 68 of 68/ })), undefined);
  assert(scene.query(confirm));

  settleFocus(scene.props(props));
  assert.equal(scene.query(confirm), undefined);

  scene.loaded("usage", []);
  settleFocus(scene.props(opened)).loaded("timeline", movable);
  assert(scene.query(originalTitle));
});

test("deleting a session replaces its URL with the sources", () => {
  const scene = openLongSession();
  settleFocus(scene.click("Delete session"));
  scene.click(HtmlLocator.role("button", { name: "Delete session" }));
  scene.resolve(SaveHistory, Message.Saved());
  const { history, route } = patchedRoute(HistoryRoute, scene.current.props.route, scene.pending);
  assert.equal(history, "replace");
  assert.equal(AppRoute.print(route), "/history?view=sources");
  land(scene.keepPending("deletions").keepPending("projects"))
    .loaded("projects", projects)
    .loaded("deletions", 1)
    .loaded("sources", [])
    .loaded("grants", []);
  assert(scene.query(Locator.and(HtmlLocator.role("status"), Locator.text("Session deleted"))));
});

const picker = HtmlLocator.role("combobox");

const goTo = (scene: HtmlScene.Steps<typeof History>, route: HistoryRoute) =>
  settleFocus(scene.props({ owner: "tester", route }));

test("Back shows the listed project in the picker, and Forward doesn't repeat a search phrase", () => {
  const orchard = AppRoute.History({ search: { list: project } });
  const lantern = AppRoute.History({ search: { list: draftProject } });
  const empty = { sessions: [], before: null };

  const scene = settleFocus(
    HtmlScene.start(History, { owner: "tester", route: orchard })
      .loaded("projects", projects)
      .loaded("deletions", 0)
      .loaded("usage", [])
      .loaded("results", empty),
  );

  land(
    scene
      .change(picker, draftProject)
      .type(field, "pump schedule")
      .click(HtmlLocator.role("button", { name: "Search" }))
      .resolve(refreshUsage, Component.noop)
      .keepPending("results"),
  ).loaded("results", { hits: [], before: null });

  goTo(scene, orchard).loaded("results", empty);
  assert.equal(HtmlLocator.value(scene.get(picker)), project);

  goTo(scene, lantern);
  const results = scene.queryInfo.find(({ name }) => name === "results");
  assert.match(results?.args, {
    search: { project: draftProject, text: Redacted.make("") },
  });
});

const status = (text: string) => Locator.and(HtmlLocator.role("status"), Locator.text(text));
const listRoute = AppRoute.History({ search: { list: project } });

test("the notice about a moved session doesn't follow the reader to another session", () => {
  const scene = chooseDestination();
  settleFocus(scene.click(commitMove).resolve(SaveHistory, Message.Saved()))
    .loaded("projects", projects)
    .loaded("deletions", 0)
    .loaded("timeline", movable);
  assert(scene.query(status("Session moved")));

  goTo(scene, listRoute).loaded("usage", []).loaded("results", { sessions: [], before: null });
  assert.equal(scene.query(status("Session moved")), undefined);
});

test("a project picked but not submitted stays with the list it was picked on", () => {
  const scene = browseFromUsage().loaded("results", { sessions: [], before: null });
  assert.equal(HtmlLocator.value(scene.get(picker)), project);

  scene.change(picker, "");
  goTo(scene, AppRoute.History({ search: { list: draftProject } }));
  assert.equal(HtmlLocator.value(scene.get(picker)), draftProject);
});

for (const saved of [true, false]) {
  test(
    saved
      ? "a deletion that saves after Back keeps the list the reader returned to"
      : "a deletion that fails after Back explains itself and keeps the reader's list",
    () => {
      const scene = openLongSession();
      settleFocus(scene.click("Delete session"));
      scene
        .click(HtmlLocator.role("button", { name: "Delete session" }))
        .keepPending(SaveHistory)
        .props({ owner: "tester", route: listRoute });
      settleFocus(scene);
      settleFocus(
        scene.resolve(
          SaveHistory,
          saved ? Message.Saved() : Message.Failed({ reason: "Unavailable" }),
        ),
      );

      assert.deepEqual(scene.current.props.route, listRoute);
      assert.equal(scene.pending.length, 0);
      scene
        .loaded("deletions", 1)
        .loaded("deletions", 1)
        .loaded("projects", projects)
        .loaded("usage", [])
        .loaded("results", { sessions: [], before: null });
      assert(scene.query(status(saved ? "Session deleted" : "didn't confirm")));
      assert.equal(scene.query(HtmlLocator.role("button", { name: "Delete session" })), undefined);
    },
  );
}
