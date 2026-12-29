import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, current, mainGit, repository } from "../../actions/testActionTargets.ts";
import { fleet, live, machine, offline, testPreferences } from "../../fleet/testFleet.ts";
import { phoneWidth } from "../../overview/phoneDetails.ts";
import {
  orchard,
  pumpSession,
  snapshot,
  testSessionHub,
  valveSession,
} from "../../sessions/testSessions.ts";
import { testProblem, testRecord } from "../testProjects.ts";
import { ProjectOverview } from "./ProjectOverview.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { Project, ProjectProblem, ProjectRecord } from "@fleetfrog/protocol/projects";

import type { ProjectTab } from "../projectTabs.ts";

const empty: Project = {
  projectId: orchard,
  name: "Orchard",
  revision: 1,
  links: [],
  references: [],
};

const pumpKey = RepositoryKey.make("remote:example.test/pump");

const linkedTo = (names: ReadonlyArray<string>): Project => ({
  ...empty,
  links: names.map((name) => ({
    linkId: crypto.randomUUID(),
    key: `remote:example.test/${name}`,
    revision: 1,
    purpose: "",
    copies: [],
  })),
});

const open = Effect.fnUntraced(function* (
  options: {
    readonly project?: Project;
    readonly records?: ReadonlyArray<ProjectRecord>;
    readonly problems?: ReadonlyArray<ProjectProblem>;
    readonly fleet?: Fleet;
  } = {},
) {
  const hub = yield* testSessionHub;
  const preferences = yield* testPreferences;
  hub.records.push(...(options.records ?? []));
  hub.problems.push(...(options.problems ?? []));

  const watched = LiveFleet.toLayer(() =>
    Stream.make(live(options.fleet ?? fleet)).pipe(Stream.concat(Stream.never)),
  );

  const play = yield* HtmlPlay.make(ProjectOverview, {
    owner: "tester",
    project: options.project ?? linkedTo(["pump"]),
    machines: snapshot.machines,
    blocked: false,
  }).pipe(
    Effect.provide(yield* Layer.build(Layer.mergeAll(hub.layer, watched, preferences.layer))),
  );

  yield* TestHost.settle;

  return { hub, play, preferences };
});

const button = (name: string) => HtmlLocator.role("button", { name });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const links = HtmlLocator.role("link");
const panel = (name: string) => HtmlLocator.role("region", { name });
const within = (name: string, inner: Locator.Locator) => Locator.inside(panel(name), inner);

const tabAddress = (tab: ProjectTab, item = {}) =>
  AppRoute.Project.href({ params: { projectId: orchard }, search: { tab, ...item } });

test(
  "the overview shows what's in force, the open problems and the latest sessions, and reads nothing else",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = testRecord("Print it in PETG");
      const replaced = testRecord("Print it in PLA", { replacedBy: kept.recordId });
      const broken = testProblem("The seed script fails");
      const fixed = testProblem("The guide is out of date", { status: "fixed" });

      const { hub, play } = yield* open({ records: [kept, replaced], problems: [broken, fixed] });

      const addresses = (name: string) =>
        play.root.all(within(name, links)).map(({ attrs }) => attrs?.href);

      assert.deepEqual(addresses("Records"), [
        tabAddress("records"),
        tabAddress("records", { record: kept.recordId }),
      ]);
      assert.deepEqual(addresses("Problems"), [
        tabAddress("problems"),
        tabAddress("problems", { problem: broken.problemId }),
      ]);
      assert.deepEqual(addresses("Recent sessions"), [
        tabAddress("sessions"),
        AppRoute.Session.href({
          params: { session: pumpSession },
          search: { project: ProjectId.make(orchard) },
        }),
        AppRoute.Session.href({
          params: { session: valveSession },
          search: { project: ProjectId.make(orchard) },
        }),
      ]);
      assert.deepEqual(hub.requests.map(({ tag }) => tag).toSorted(), [
        "ListGrants",
        "RecentSessions",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a phone keeps Sessions and both Add actions available before a project has any links",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      const { hub, play } = yield* open({ project: empty });

      assert.equal(play.root.get(link("Sessions")).attrs?.href, tabAddress("sessions"));
      yield* play.expect(button("Add record")).toExist();
      yield* play.expect(button("Add problem")).toExist();
      assert.deepEqual(hub.requests, []);
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "a phone links to repos and sessions without loading the extra lists until the screen widens",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);

      const { hub, play } = yield* open({
        records: [testRecord("Print it in PETG")],
        problems: [testProblem("The seed script fails")],
      });

      yield* play.expect(link("Print it in PETG")).toExist();
      yield* play.expect(link("The seed script fails")).toExist();
      assert.equal(play.root.get(link(/^Repos\s*1$/)).attrs?.href, tabAddress("repositories"));
      assert.equal(play.root.get(link("Sessions")).attrs?.href, tabAddress("sessions"));
      assert.deepEqual(hub.requests, []);

      yield* TestMediaQueries.set(phoneWidth, false);
      yield* TestHost.settle;
      yield* play.expect(panel("Recent sessions")).toExist();
      assert.deepEqual(hub.requests.map(({ tag }) => tag).toSorted(), [
        "ListGrants",
        "RecentSessions",
      ]);
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "confirming a claimed result asks the hub once and returns focus to it, whether or not it worked",
  testEffect(() =>
    Effect.gen(function* () {
      const lid = testRecord("The lid fits", { kind: "result" });

      const sealed = testRecord("The seal holds", {
        kind: "result",
        confirmedAt: "2026-09-01T00:00:00Z",
      });

      const { hub, play } = yield* open({ records: [lid, sealed, testRecord("Print it in PETG")] });

      assert.equal(play.root.all(HtmlLocator.role("button", { name: /^Confirm/u })).length, 1);
      yield* hub.interruptOnly("ConfirmRecord");
      yield* play.click(button("Confirm The lid fits"));
      yield* TestHost.settle;
      yield* play.expect(link(/The lid fits/u)).toBeFocused();
      assert(
        play.root.query(
          Locator.text("Could not save the change. Check your connection and try again."),
        ),
      );
      yield* hub.recover;
      yield* play.click(button("Confirm The lid fits"));
      yield* TestHost.settle;
      yield* play.expect(link(/The lid fits/u)).toBeFocused();
      assert.deepEqual(
        hub.requests.filter(({ tag }) => tag === "ConfirmRecord").map(({ payload }) => payload),
        Array.from({ length: 2 }, () => ({ projectId: orchard, recordId: lid.recordId })),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a problem added from the overview appears there and returns focus to Add",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open();
      yield* play.click(button("Add problem"));
      yield* play.type(HtmlLocator.role("textbox", { name: "Title" }), "The seed fails");
      yield* play.type(
        HtmlLocator.role("textbox", { name: "Workaround (optional)" }),
        "Run it twice",
      );
      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), button("Add problem")));
      yield* TestHost.settle;
      assert(play.root.query(within("Problems", link(/The seed fails/u))));
      yield* play.expect(button("Add problem")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "five services all show, and with more the overview shows the first four and links to the rest",
  testEffect(() =>
    Effect.gen(function* () {
      const services = ["web", "api", "worker", "mobile", "admin", "docs"];

      for (const [count, shown] of [
        [5, services.slice(0, 5)],
        [6, services.slice(0, 4)],
      ] as const) {
        const { play } = yield* open({
          project: {
            ...linkedTo(["pump"]),
            references: [
              {
                linkId: crypto.randomUUID(),
                revision: 1,
                label: "Working folder",
                purpose: "",
                target: { _tag: "Folder", machineId: machine.id, path: "/srv/orchard" },
              },
              ...services.slice(0, count).map((label) => ({
                linkId: crypto.randomUUID(),
                revision: 1,
                label,
                purpose: "",
                target: {
                  _tag: "SentryProject" as const,
                  organization: "garden",
                  projectId: label,
                },
              })),
            ],
          },
        });

        const tiles = play.root.all(
          Locator.inside(HtmlLocator.role("list", { name: "Services" }), links),
        );

        assert.deepEqual(
          tiles.flatMap((tile) =>
            tile.attrs?.target === "_blank"
              ? services.filter((label) => Locator.textOf(tile).includes(label))
              : [],
          ),
          shown,
        );
        assert.equal(
          play.root.query(link("All 6 services"))?.attrs?.href,
          count === 6 ? tabAddress("resources") : undefined,
        );
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the overview repo grid follows machine columns changed elsewhere",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* open({
        project: linkedTo(["pump", "valve"]),
        fleet: {
          ...fleet,
          machines: [
            { ...machine, customName: "studio" },
            { ...offline, customName: "garage" },
          ],
          repositories: [
            {
              ...repository,
              key: pumpKey,
              checkouts: [machine, offline].map(({ id }) => ({
                machineId: id,
                checkout: checkoutWith(mainGit),
              })),
            },
          ],
        },
      });

      const headings = () =>
        play.root.all(within("Repos", HtmlLocator.role("columnheader"))).map(Locator.textOf);

      assert.deepEqual(headings(), ["Repo", "studio", "garage"]);
      yield* SubscriptionRef.update(preferences.state, (state) => ({
        ...state,
        gridColumns: { columnOrder: [offline.id, machine.id], hiddenColumns: [machine.id] },
      }));
      yield* TestHost.settle;
      assert.deepEqual(headings(), ["Repo", "garage"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the overview lists repositories that need attention first, stops at four and opens each copy on its page",
  testEffect(() =>
    Effect.gen(function* () {
      const clean = { ...mainGit, branches: { items: [current], total: 1 }, worktrees: [] };

      const edited = { path: "pump.ts", originalPath: null, staged: ".", unstaged: "M" } as const;
      const changed: GitStatus = { ...clean, changed: { items: [edited], total: 1 } };

      const copyOf = (name: string, git: GitStatus) => ({
        ...repository,
        key: RepositoryKey.make(`remote:example.test/${name}`),
        name,
        checkouts: [{ machineId: machine.id, checkout: checkoutWith(git) }],
      });

      const { play } = yield* open({
        project: linkedTo(["bed", "frame", "gate", "hose", "pump"]),
        fleet: {
          ...fleet,
          machines: [machine, offline],
          repositories: [copyOf("bed", clean), copyOf("frame", clean), copyOf("pump", changed)],
        },
      });

      const names = play.root
        .all(within("Repos", HtmlLocator.role("rowheader")))
        .map(Locator.textOf);

      assert.deepEqual(names, ["pump", "bed", "frame", "gate"]);
      assert.deepEqual(
        play.root.all(within("Repos", links)).map(({ attrs }) => attrs?.href),
        [
          tabAddress("repositories"),
          ...["pump", "bed", "frame"].map((name) =>
            AppRoute.Project.href({
              params: { projectId: orchard },
              search: {
                tab: "repositories",
                repo: RepositoryKey.make(`remote:example.test/${name}`),
                machine: machine.id,
              },
            }),
          ),
          tabAddress("repositories"),
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project with one repo lists the machines that have it, stops at four and links to the rest",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = ["ash", "beech", "cedar", "elm", "fir"].map((name) => ({
        ...machine,
        id: MachineId.make(crypto.randomUUID()),
        name,
      }));

      const { play } = yield* open({
        fleet: {
          ...fleet,
          machines,
          repositories: [
            {
              ...repository,
              key: pumpKey,
              name: "pump",
              checkouts: machines.map(({ id }) => ({
                machineId: id,
                checkout: checkoutWith(mainGit),
              })),
            },
          ],
        },
      });

      assert.deepEqual(
        play.root.all(within("Repos", links)).map(({ attrs }) => attrs?.href),
        [
          tabAddress("repositories"),
          tabAddress("repositories", { repo: pumpKey }),
          ...machines
            .slice(0, 4)
            .map(({ id }) => tabAddress("repositories", { repo: pumpKey, machine: id })),
          tabAddress("repositories", { repo: pumpKey }),
        ],
      );
      assert(play.root.query(link("All 5 machines")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new project offers its first links, and shows the panels as soon as it has a record",
  testEffect(() =>
    Effect.gen(function* () {
      for (const records of [[], [testRecord("Print it in PETG")]]) {
        const { hub, play } = yield* open({ project: { ...empty, projectId: orchard }, records });
        yield* hub.purge(pumpSession);
        yield* hub.purge(valveSession);
        yield* TestClock.adjust("5 minutes");
        yield* TestHost.settle;
        assert(play.root.query(button("Link repos")));
        assert.equal(play.root.query(panel("Problems")) === undefined, records.length === 0);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { reason, change, message, kept } of [
  {
    reason: "a refresh that fails keeps the sessions and says they may be out of date",
    change: "interrupt",
    message: "Couldn’t refresh this project. It may be out of date.",
    kept: 2,
  },
  {
    reason: "a refresh the hub refuses removes the sessions and says so",
    change: "refuse",
    message: "Access denied.",
    kept: 0,
  },
] as const) {
  test(
    reason,
    testEffect(() =>
      Effect.gen(function* () {
        const { hub, play } = yield* open();
        const rows = within("Recent sessions", HtmlLocator.role("listitem"));
        assert.equal(play.root.all(rows).length, 2);
        yield* hub[change];
        yield* TestClock.adjust("5 minutes");
        yield* TestHost.settle;
        assert(play.root.query(Locator.text(message)));
        assert.equal(play.root.all(rows).length, kept);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
