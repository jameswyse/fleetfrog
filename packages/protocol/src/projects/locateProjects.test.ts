import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { locateProjects, ProjectClue } from "./locateProjects.ts";
import { ProjectLocation } from "./projectReference.ts";

import type { ProjectCopy, ProjectSnapshot } from "./projectSnapshot.ts";

const machineId = "ce86d15a-610c-4b4a-a31e-8aa36d8fb8a1";
const otherMachine = "c4a5d101-1ae2-4863-811c-1fcf12f93be7";
const orchard = "843a7484-df1d-4df4-b4ec-88d839648399";
const greenhouse = "16c3579f-bf2e-4309-8908-9024b8243137";

const copy: ProjectCopy = {
  machineId,
  machine: "Desktop",
  path: "/work/backend",
  branch: "release",
  worktree: "/main/backend",
  online: false,
  archived: true,
  observedAt: "2026-12-14T09:17:00Z",
  state: null,
};

const link = {
  linkId: "9c1f17ae-99df-42b6-a86b-98c5ffe0281c",
  key: "remote:example.test/backend",
  revision: 2,
  purpose: "Membership API",
  copies: [copy, { ...copy, machineId: otherMachine }, { ...copy, path: "/main/backend" }],
};

const folder = {
  linkId: "6b591027-c166-4426-93cf-f0426d0224c3",
  label: "Drawings",
  revision: 1,
  purpose: "Edit the enclosure",
  resource: "Controller",
  target: { _tag: "Folder", machineId, path: "/work/backend/CAD" },
} as const;

const jiraProject = {
  linkId: "0b7e6a2c-6b1c-4a51-9b1f-52c1b1ad6a0e",
  label: "Shop board",
  revision: 1,
  purpose: "Customer issues",
  target: { _tag: "JiraProject", site: "example.atlassian.net", key: "SHOP" },
} as const;

const snapshot: ProjectSnapshot = {
  machines: [machineId, otherMachine].map((id) => ({
    machineId: id,
    label: "Desktop",
    features: { repositories: true, sessions: true },
  })),
  repositories: [],
  projects: [
    { projectId: orchard, name: "Sensors", revision: 4, references: [folder], links: [link] },
    {
      projectId: greenhouse,
      name: "Sensors",
      revision: 2,
      references: [jiraProject],
      links: [link],
    },
  ],
};

const locate = (clue: typeof ProjectClue.Encoded, projects = snapshot) =>
  locateProjects(projects, Schema.decodeSync(ProjectClue)(clue)).matches;

test("a shared checkout keeps both projects and only the matching folder and worktree", () => {
  const matches = locate({ machine: machineId, path: "/work/backend/CAD/parts" });
  const links = [{ ...link, copies: [copy] }];
  assert.deepEqual(matches, [
    { projectId: orchard, name: "Sensors", links, references: [folder] },
    { projectId: greenhouse, name: "Sensors", links, references: [] },
  ]);
});

test("a path without a machine matches every machine that has it", () => {
  const [match] = locate({ path: "/work/backend/CAD" });
  assert.match(match, {
    links: [{ copies: [{ machineId }, { machineId: otherMachine }] }],
    references: [folder],
  });
});

test("matching a path is exact about machine, case, spaces and path segments", () => {
  const at = (path: string) => locate({ machine: machineId, path });
  assert.equal(at("/work/backend").length, 2);
  assert.deepEqual(at("/work/backend/CAD")[0]?.references, [folder]);
  assert.deepEqual(at("/work/backend/CAD ")[0]?.references, []);
  assert.deepEqual(at("/work"), []);
  assert.deepEqual(at("/work/Backend"), []);
  assert.deepEqual(at("/work/backend-old"), []);
  const other = locate({ machine: otherMachine, path: "/work/backend/CAD" });
  assert.equal(other.length, 2);
  assert.deepEqual(other[0]?.references, []);
});

test("a saved folder survives a removed machine and an empty inventory path matches nothing", () => {
  const saved: ProjectSnapshot = {
    machines: [
      {
        machineId: otherMachine,
        label: "Laptop",
        features: { repositories: true, sessions: true },
      },
    ],
    repositories: [],
    projects: [
      {
        projectId: orchard,
        name: "Sensors",
        revision: 4,
        references: [folder],
        links: [{ ...link, copies: [{ ...copy, machineId: otherMachine, path: "" }] }],
      },
    ],
  };

  assert.deepEqual(locate({ machine: machineId, path: "/work/backend/CAD" }, saved), [
    { projectId: orchard, name: "Sensors", links: [], references: [folder] },
  ]);
  assert.deepEqual(locate({ machine: otherMachine, path: "/elsewhere" }, saved), []);
});

test("a remote finds every project that links its repository, with all copies", () => {
  const matches = locate({ remote: "git@Example.test:Backend.git" });
  assert.deepEqual(
    matches.map(({ projectId }) => projectId),
    [orchard, greenhouse],
  );
  assert.deepEqual(matches[0]?.links, [link]);
  assert.deepEqual(matches[0]?.references, []);
  assert.deepEqual(locate({ remote: "https://example.test/frontend" }), []);

  for (const remote of ["example.test/backend", "Example.test/Backend.git/", link.key]) {
    assert.equal(locate({ remote }).length, 2);
  }
});

test("a repository key from list finds its project, whatever its host and path look like", () => {
  const [project] = snapshot.projects;
  assert(project);

  for (const key of [
    "remote:nas/garden/tools",
    "remote:example.test/a#b",
    "remote:example.test/shop ",
    "root:4b825dc6",
  ]) {
    const linked = { ...project, links: [{ ...link, key }] };
    assert.match(locate({ remote: key }, { ...snapshot, projects: [linked] }), [
      { projectId: orchard, links: [{ key }] },
    ]);
  }
});

test("a Jira issue finds the projects that reference its Jira project", () => {
  for (const jira of ["SHOP-123", "shop-7", "SHOP"]) {
    assert.deepEqual(locate({ jira }), [
      { projectId: greenhouse, name: "Sensors", links: [], references: [jiraProject] },
    ]);
  }

  assert.deepEqual(locate({ jira: "SHOPS-1" }), []);
});

test("a search takes exactly one clue", () => {
  const accepts = (clue: typeof ProjectClue.Encoded) =>
    Schema.decodeOption(ProjectClue)(clue)._tag === "Some";

  assert(accepts({ path: "/work" }));
  assert(!accepts({}));
  assert(!accepts({ machine: machineId }));
  assert(!accepts({ path: "/work", jira: "SHOP-1" }));
  assert(!accepts({ machine: machineId, remote: "https://example.test/backend" }));
  assert(!accepts({ remote: "/srv/git/backend.git" }));
  assert(!accepts({ remote: "../example.test/backend" }));
  assert(!accepts({ remote: "acme/backend" }));
  assert(!accepts({ jira: "123" }));
});

test("location input rejects ambiguous spellings before comparing paths", () => {
  const valid = Schema.is(ProjectLocation);
  assert(valid({ machineId, path: "/work/.fixtures/机 身 " }));

  for (const path of [
    "work/backend",
    "/",
    "/work/",
    "/work//backend",
    "/work/.",
    "/work/../CAD",
    "/work/\nCAD",
  ]) {
    assert(!valid({ machineId, path }));
  }

  assert(!valid({ machineId: "Desktop", path: "/work" }));
});
