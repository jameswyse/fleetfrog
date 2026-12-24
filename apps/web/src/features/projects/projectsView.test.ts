import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { defaultProjectsView } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { checkoutWith, fleet, machine, mainGit, repository } from "../actions/testActionTargets.ts";
import { countPassing, describeProjects, projectSections } from "./projectsView.ts";

import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { OpenProblems, Project } from "@fleetfrog/protocol/projects";

import type { Snapshot } from "./directoryModel.ts";
import type { ProjectFilter } from "./projectsView.ts";

const clean: GitStatus = {
  ...mainGit,
  branches: { items: [], total: 0 },
  worktrees: [],
};

const uncommitted: GitStatus = { ...clean, untracked: { items: ["notes.md"], total: 1 } };
const conflicted: GitStatus = { ...clean, operation: "merge" };

function committed(iso: string): GitStatus {
  return {
    ...clean,
    lastCommit: { sha: "abc", subject: "Work", committedAt: DateTime.makeUnsafe(iso) },
  };
}

function fleetWith(repositories: Readonly<Record<string, GitStatus>>): Fleet {
  return {
    ...fleet,
    repositories: Object.entries(repositories).map(([name, git]) => ({
      ...repository,
      key: RepositoryKey.make(`remote:github.com/acme/${name}`),
      name,
      label: name,
      checkouts: [{ machineId: machine.id, checkout: checkoutWith(git) }],
    })),
  };
}

function linked(name: string, repositories: ReadonlyArray<string>, rest: Partial<Project> = {}) {
  return {
    projectId: crypto.randomUUID(),
    name,
    revision: 1,
    references: [],
    links: repositories.map((repo) => ({
      key: `remote:github.com/acme/${repo}`,
      linkId: crypto.randomUUID(),
      revision: 1,
      purpose: "",
      copies: [],
    })),
    ...rest,
  } satisfies Project;
}

const empty: Snapshot = {
  projects: [],
  machines: [],
  repositories: [],
  directory: { revision: 0, groups: [], appearances: [] },
};

function names(
  projects: ReadonlyArray<Project>,
  value: Fleet | null,
  options: Partial<Parameters<typeof projectSections>[2]>,
  problems: OpenProblems = [],
) {
  const snapshot = { ...empty, projects };

  return projectSections(snapshot, describeProjects(snapshot, value, problems), {
    selection: null,
    search: "",
    filters: [],
    view: defaultProjectsView,
    costs: null,
    ...options,
  }).flatMap(({ items }) => items.map(({ name }) => name));
}

test("a filter keeps the projects with any linked repository that matches, and filters add up", () => {
  const value = fleetWith({ api: clean, web: uncommitted, tools: conflicted });

  const projects = [
    linked("Shop", ["api", "web"]),
    linked("Utilities", ["tools"]),
    linked("Docs", ["api"]),
    linked("Empty", []),
  ];

  assert.deepEqual(names(projects, value, { filters: ["uncommitted"] }), ["Shop"]);
  assert.deepEqual(names(projects, value, { filters: ["uncommitted", "problems"] }), [
    "Shop",
    "Utilities",
  ]);
});

test("a filter counts only the projects that match the search", () => {
  const value = fleetWith({ api: uncommitted, web: uncommitted });
  const snapshot = { ...empty, projects: [linked("Shop", ["web"]), linked("Docs", ["api"])] };

  const count = (search: string) =>
    countPassing(snapshot, describeProjects(snapshot, value, null), { selection: null, search })(
      "uncommitted",
    );

  assert.equal(count(""), 2);
  assert.equal(count("shop"), 1);
});

test("projects with open problems are found by that filter, not by the one for repositories", () => {
  const shop = linked("Shop", []);
  const projects = [shop, linked("Tools", ["tools"]), linked("Docs", [])];
  const value = fleetWith({ tools: conflicted });

  const found = (filter: ProjectFilter) =>
    names(projects, value, { filters: [filter] }, [{ projectId: shop.projectId, problems: 2 }]);

  assert.deepEqual(found("openProblems"), ["Shop"]);
  assert.deepEqual(found("problems"), ["Tools"]);
});

test("the last commit is the newest across a project's repositories, and none sorts last", () => {
  const value = fleetWith({
    api: committed("2026-01-01T00:00:00Z"),
    web: committed("2026-09-01T00:00:00Z"),
    tools: committed("2026-05-01T00:00:00Z"),
  });

  const projects = [
    linked("Empty", []),
    linked("Shop", ["api", "web"]),
    linked("Utils", ["tools"]),
  ];

  const order = (descending: boolean) =>
    names(projects, value, {
      view: { ...defaultProjectsView, sort: { by: "activity", descending } },
    });

  assert.deepEqual(order(true), ["Shop", "Utils", "Empty"]);
  assert.deepEqual(order(false), ["Utils", "Shop", "Empty"]);
});

test("a search finds a project by its repositories, services and machines", () => {
  const base = { purpose: "", revision: 1 };

  const shop = linked("Shop", ["storefront-api"], {
    references: [
      {
        ...base,
        linkId: crypto.randomUUID(),
        label: "Errors",
        target: { _tag: "SentryProject", organization: "acme", projectId: "1" },
      },
      {
        ...base,
        linkId: crypto.randomUUID(),
        label: "Designs",
        target: { _tag: "Folder", machineId: machine.id, path: "/work/designs" },
      },
    ],
  });

  const snapshot = {
    ...empty,
    projects: [shop, linked("Docs", [])],
    machines: [
      { machineId: machine.id, label: "Studio", features: { repositories: true, sessions: true } },
    ],
  };

  for (const search of ["storefront", "sentry", "designs", "STUDIO"]) {
    const found = projectSections(snapshot, describeProjects(snapshot, null, null), {
      selection: null,
      search,
      filters: [],
      view: defaultProjectsView,
      costs: null,
    });

    assert.deepEqual(
      found.map(({ items }) => items.map(({ name }) => name)),
      [["Shop"]],
      search,
    );
  }
});
