import { Effect, Layer, Queue, Stream } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LiveFleet, LiveRuns, Hub } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, fleet, machine, mainGit } from "../../actions/testActionTargets.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "../../repositories/RepositoryLayoutService.ts";
import { orchard } from "../../sessions/testSessions.ts";
import { openProjectTab } from "../testProjectTab.ts";
import { ProjectRepositories } from "./ProjectRepositories.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { Project } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "../projectSelection.ts";

const garage: Machine = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "garage",
};

function repositoryWith(name: string, git: GitStatus, machines: ReadonlyArray<Machine>) {
  const identity = { _tag: "Remote" as const, host: "github.com", path: `acme/${name}` };

  return {
    key: RepositoryKey.make(`remote:github.com/acme/${name}`),
    identity,
    name,
    label: name,
    checkouts: machines.map(({ id }) => ({
      machineId: id,
      checkout: {
        ...checkoutWith(git, `/work/${name}`),
        identity,
        directoryName: name,
        originUrl: `https://github.com/acme/${name}.git`,
      },
    })),
  } satisfies Repository;
}

const clean = repositoryWith("clean", mainGit, [machine, garage]);

const edited = repositoryWith(
  "edited",
  { ...mainGit, untracked: { items: ["notes.txt"], total: 1 } },
  [garage],
);

const repositories = [clean, edited];

const project: Project = {
  projectId: orchard,
  name: "Orchard",
  revision: 1,
  references: [],
  links: repositories.map(({ key }) => ({
    linkId: key,
    key,
    purpose: "",
    revision: 1,
    copies: [],
  })),
};

const openRepositories = Effect.fnUntraced(function* (
  search: ProjectRoute["search"] = {},
  shown: Project = project,
) {
  const dashboard = yield* testDashboard;

  const { play, history } = yield* openProjectTab(
    Layer.mergeAll(
      Layer.mock(Hub, dashboard.hub),
      LiveFleet.toLayer(() =>
        Stream.make({
          status: "Live" as const,
          snapshot: {
            fleet: { ...fleet, machines: [machine, garage], repositories },
            receivedAt: machine.pairedAt,
          },
        }),
      ),
      LiveRuns.toLayer(() => Stream.make({ active: [], activeBatches: [], latest: [] })),
      CurrentSession.toLayer(() => Stream.never),
      CurrentLayout.toLayer(() => Stream.make(unsavedRepositoryLayout.layout)),
      Layer.mock(RepositoryLayoutService, {}),
    ),
    { tab: "repositories", ...search },
    (h, route) => ProjectRepositories(h, { props: { project: shown, route } }),
  );

  return { play, history, requests: dashboard.requests };
});

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string) => HtmlLocator.role("button", { name });

test(
  "a filter is in the address, and Fetch acts on the repositories it shows",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history, requests } = yield* openRepositories();

      assert(play.root.query(link("clean")));
      assert(play.root.query(button("Fetch all")));

      yield* play.click(HtmlLocator.role("radio", { name: /Has changes/ }));
      yield* TestHost.settle;

      assert.match(history.entries()[0], /filter=changes/);
      assert.equal(play.root.query(link("clean")), undefined);
      assert(play.root.query(link("edited")));

      yield* play.click(button("Fetch this one"));
      const { payload } = yield* Queue.take(requests);

      assert.match(payload, {
        request: {
          _tag: "Fetch",
          scope: { _tag: "Repositories", groupName: "Orchard", repositoryKeys: [edited.key] },
        },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const copyOn = (name: RegExp) =>
  Locator.inside(HtmlLocator.role("navigation", { name: "Copies" }), link(name));

const copy = (name: string) => HtmlLocator.role("region", { name });

test(
  "a repository opens on a machine that has it, and links to its others with the same filter",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRepositories({ repo: edited.key, filter: "changes" });

      assert(play.root.query(copy("edited on garage")));
      assert.equal(play.root.get(copyOn(/garage/)).attrs?.["aria-current"], "page");

      const { href } = play.root.get(copyOn(/studio/)).attrs ?? {};
      const { searchParams } = new URL(String(href), "https://hub.example.test");

      assert.deepEqual(Object.fromEntries(searchParams), {
        tab: "repositories",
        filter: "changes",
        repo: "remote:github.com/acme/edited",
        machine: machine.id,
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine without the repository offers to clone it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRepositories({ repo: edited.key, machine: machine.id });
      const clone = Locator.inside(copy("edited on studio"), button("Clone to studio"));

      assert(play.root.query(clone));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository without copies says when they're in the archive",
  testEffect(() =>
    Effect.gen(function* () {
      const archivedCopy = {
        machineId: machine.id,
        machine: "studio",
        path: "/archive/retired",
        worktree: null,
        branch: "main",
        archived: true,
        online: true,
        observedAt: "2026-07-01T00:00:00.000Z",
      };

      const linkTo = (name: string, copies: Project["links"][number]["copies"]) => ({
        linkId: name,
        key: `remote:github.com/acme/${name}`,
        purpose: "",
        revision: 1,
        copies,
      });

      const { play } = yield* openRepositories(
        {},
        { ...project, links: [linkTo("retired", [archivedCopy]), linkTo("lost", [])] },
      );

      const rows = play.root.all(HtmlLocator.role("rowheader")).map(Locator.textOf);

      assert.deepEqual(rows, ["retiredOnly in the archive", "lostNo copies found"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
