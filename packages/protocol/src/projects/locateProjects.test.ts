import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { locateProjects } from "./locateProjects.ts";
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

const snapshot: ProjectSnapshot = {
  machines: [machineId, otherMachine].map((id) => ({ machineId: id, label: "Desktop" })),
  repositories: [],
  projects: [
    { projectId: orchard, name: "Sensors", revision: 4, references: [folder], links: [link] },
    { projectId: greenhouse, name: "Sensors", revision: 2, references: [], links: [link] },
  ],
};

test("a shared checkout keeps both projects and only the matching folder and worktree", () => {
  const result = locateProjects(snapshot, { machineId, path: "/work/backend/CAD/parts" });
  assert.equal(result.machine, "Desktop");
  assert.equal(result.matches.length, 2);
  const first = result.matches.find((match) => match.projectId === orchard);
  const second = result.matches.find((match) => match.projectId === greenhouse);
  assert.match(first, {
    name: "Sensors",
    links: [{ key: link.key, purpose: "Membership API", copies: [copy] }],
    folders: [
      {
        label: "Drawings",
        purpose: "Edit the enclosure",
        resource: "Controller",
        path: "/work/backend/CAD",
      },
    ],
  });
  assert.match(second, { name: "Sensors", links: [{ copies: [copy] }], folders: [] });
});

test("matching is exact about machine, case, spaces and path segments", () => {
  const at = (path: string) => locateProjects(snapshot, { machineId, path }).matches;
  assert.equal(at("/work/backend").length, 2);
  const drawings = (path: string) => at(path).find((match) => match.projectId === orchard)?.folders;
  assert.equal(drawings("/work/backend/CAD")?.length, 1);
  assert.deepEqual(drawings("/work/backend/CAD "), []);
  assert.deepEqual(at("/work"), []);
  assert.deepEqual(at("/work/Backend"), []);
  assert.deepEqual(at("/work/backend-old"), []);
  const other = locateProjects(snapshot, { machineId: otherMachine, path: "/work/backend/CAD" });
  assert.equal(other.matches.length, 2);
  assert.equal(other.matches.find((match) => match.projectId === orchard)?.folders.length, 0);
});

test("a saved folder survives a removed machine and an empty inventory path matches nothing", () => {
  const saved: ProjectSnapshot = {
    machines: [{ machineId: otherMachine, label: "Laptop" }],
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

  assert.match(locateProjects(saved, { machineId, path: "/work/backend/CAD" }), {
    machineId,
    machine: null,
    matches: [{ projectId: orchard, folders: [{ path: "/work/backend/CAD" }], links: [] }],
  });
  assert.deepEqual(
    locateProjects(saved, { machineId: otherMachine, path: "/elsewhere" }).matches,
    [],
  );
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
