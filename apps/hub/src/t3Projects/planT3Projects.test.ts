import { hash } from "node:crypto";

import { assert, test } from "ubqtest";

import { PlannedT3Change } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

import { planT3Projects } from "./planT3Projects.ts";
import {
  birch,
  cedar,
  maple,
  testClone,
  testMachine,
  testMachines,
  testProject,
  testProjects,
  testT3Project,
} from "./testProjects.ts";

import type { MachineWithT3, ProjectForT3 } from "./matchT3Projects.ts";

const folderName = (path: string) => path.split("/").slice(-2).join("/");

const describe = (change: PlannedT3Change) => {
  const folders =
    change._tag === "Add" || change._tag === "Update"
      ? change.folders.map(({ path }) => folderName(path))
      : [];

  const added = folders.length > 0 ? ` with ${folders.join(", ")}` : "";

  const text = PlannedT3Change.match(change, {
    Add: ({ beside }) => `add${beside === null ? "" : ` beside ${beside}`}${added}`,
    Update: ({ renamedFrom, icon, restores, holdsOtherRepositories }) =>
      [
        restores ? "restore" : "update",
        ...(renamedFrom === null ? [] : [`from ${renamedFrom}`]),
        ...(icon ? ["icon"] : []),
        ...(holdsOtherRepositories ? ["holds others"] : []),
      ].join(" ") + added,
    Archive: ({ title, unfinished }) => `archive ${title}${unfinished ? " unfinished" : ""}`,
    FolderTaken: ({ by }) => `taken by ${by}`,
  });

  return "chosen" in change && !change.chosen ? `(${text})` : text;
};

function summary(projects: readonly ProjectForT3[], machines: readonly MachineWithT3[]) {
  const { page } = planT3Projects(projects, machines);
  const labels = new Map(page.machines.map(({ machineId, label }) => [machineId, label]));

  return Object.fromEntries(
    page.projects.map((project) => [
      project.name,
      Object.fromEntries(
        project.machines.map(({ machineId, changes }) => [
          labels.get(machineId),
          changes.map(describe),
        ]),
      ),
    ]),
  );
}

test("combines single-repo projects across machines that hold different repos in different folders", () => {
  assert.deepEqual(summary(testProjects, testMachines), {
    Orchard: {
      Birch: [
        "update from orchard-web icon with Projects/orchard-api, Projects/orchard-jobs, Projects/orchard-docs, Projects/orchard-mail, Projects/orchard-design, Projects/orchard-infra",
        "archive orchard-api",
        "archive orchard-jobs",
        "archive orchard-docs",
        "archive orchard-mail",
        "archive orchard-design",
        "archive orchard-infra",
      ],
      Maple: ["update from orchard icon with orchard/worker", "archive worker unfinished"],
      Cedar: ["add with Work/orchard-api, Work/orchard-jobs"],
    },
    Harbour: {
      Birch: [
        "update from harbour-app icon with Projects/harbour-server, Projects/harbour-maps, Projects/harbour-tides, Projects/harbour-alerts, Projects/harbour-charts, Projects/harbour-tools",
        "archive harbour-server",
        "archive harbour-maps",
        "archive harbour-tides",
        "archive harbour-alerts",
        "archive harbour-charts",
        "archive harbour-tools",
      ],
      Maple: ["update icon with Code/harbour-server", "archive harbour-server"],
      Cedar: ["update from harbour-server icon"],
    },
    Lantern: {
      Birch: [
        "update from lantern icon with Projects/lantern-firmware",
        "archive lantern-firmware",
      ],
    },
    Tidepool: { Maple: ["add with Code/tidepool"] },
    Quilt: { Birch: ["update from quilt icon"], Cedar: ["add with Play/quilt"] },
    Kettle: { Birch: ["update from kettle icon"] },
    Marble: {
      Birch: [
        "update from marble with Projects/marble-assets, Projects/shared-ui",
        "archive marble-assets",
      ],
    },
    Compass: {
      Birch: ["update from compass icon with Projects/shared-ui", "archive shared-ui"],
      Cedar: ["add with Work/compass, Work/shared-ui"],
    },
    Dotfiles: {
      Birch: ["update from dotfiles"],
      Maple: ["update from dotfiles"],
      Cedar: ["add with Play/dotfiles"],
    },
    Notes: { Birch: ["update from notes"] },
    Garden: { Maple: ["(restore icon with Code/sensors)"] },
    Woodwork: { Cedar: ["add with Documents/Woodwork"] },
  });
});

const orchard = testProject("Orchard", ["web", "api", "docs"]);
const orchardClones = ["web", "api", "docs"].map((name) => testClone(`/code/${name}`));

const plan = (
  machine: Omit<MachineWithT3, "machineId" | "label" | "problem">,
  ...projects: readonly ProjectForT3[]
) => summary(projects, [testMachine(birch, "Birch", machine.clones, machine.projects)]);

test("matches nothing to do once every change is made", () => {
  const icon = { icon: "apple", color: "green" } as const;

  assert.deepEqual(
    plan(
      {
        clones: orchardClones,
        projects: [
          testT3Project("/code/web", {
            title: "Orchard",
            addedFolders: ["/code/api", "/code/docs"],
            icon: { _tag: "Lucide", name: "apple", color: "green" },
          }),
          testT3Project("/code/api", { archived: true }),
        ],
      },
      { ...orchard, ...icon },
    ),
    {},
  );
});

test("keeps an existing combined project where it is, even when another repo leads elsewhere", () => {
  assert.deepEqual(
    plan(
      {
        clones: orchardClones,
        projects: [
          testT3Project("/code/web"),
          testT3Project("/code/docs", { title: "Orchard", addedFolders: ["/code/api"] }),
        ],
      },
      { ...orchard, mainRepository: orchard.repositories[0] ?? null },
    ),
    { Orchard: { Birch: ["update with code/web", "archive web"] } },
  );
});

test("leaves a project holding another project's repos alone and says what sits beside it", () => {
  const clones = [...orchardClones, testClone("/code/other")];

  const everything = testT3Project("/code/api", {
    title: "Everything",
    addedFolders: ["/code/docs", "/code/other"],
  });

  assert.deepEqual(plan({ clones, projects: [everything] }, orchard), {
    Orchard: { Birch: ["(add beside Everything with code/web, code/api, code/docs)"] },
  });
  assert.deepEqual(
    plan(
      { clones, projects: [everything] },
      { ...orchard, repositories: orchard.repositories.slice(1) },
    ),
    { Orchard: { Birch: ["(update from Everything holds others)"] } },
  );
});

test("a parent folder counts as the project only while it holds nothing else", () => {
  const parent = testT3Project("/code", { title: "code" });

  assert.deepEqual(plan({ clones: orchardClones, projects: [parent] }, orchard), {
    Orchard: { Birch: ["update from code with code/web, code/api, code/docs"] },
  });

  const others = ["one", "two", "three", "four"].map((name) => testClone(`/code/${name}`));

  assert.deepEqual(plan({ clones: [...orchardClones, ...others], projects: [parent] }, orchard), {
    Orchard: { Birch: ["add with code/web, code/api, code/docs"] },
  });
});

test("selects archives and shows any custom settings, even when the settings are unknown", () => {
  const none = { scripts: [], defaultModel: false, newThreads: false, others: 0 };

  const settings = [
    none,
    { ...none, scripts: ["Start"] },
    { ...none, defaultModel: true },
    { ...none, newThreads: true },
    { ...none, others: 1 },
    null,
  ];

  for (const ownSettings of settings) {
    const { page } = planT3Projects(
      [orchard],
      [
        testMachine(birch, "Birch", orchardClones, [
          testT3Project("/code/web"),
          testT3Project("/code/api", { ownSettings }),
        ]),
      ],
    );

    const archive = page.projects[0]?.machines[0]?.changes[1];

    assert(archive?._tag === "Archive");
    assert.equal(archive.chosen, true);
    assert.deepEqual(archive.ownSettings, ownSettings);
  }
});

test("never archives a second clone, a worktree or a project with a folder the combined one lacks", () => {
  assert.deepEqual(
    plan(
      {
        clones: [...orchardClones, testClone("/code/web-copy", "web")],
        projects: [
          testT3Project("/code/web", {
            title: "Orchard",
            addedFolders: ["/code/api", "/code/docs"],
          }),
          testT3Project("/code/web-copy"),
          testT3Project("/code/worktrees/web"),
          testT3Project("/code/docs", { addedFolders: ["/elsewhere"] }),
        ],
      },
      orchard,
    ),
    {},
  );
});

test("prefers the clone T3 Code uses, then one outside a folder named Archive", () => {
  const clones = [testClone("/a/Archive/web"), testClone("/b/web"), testClone("/c/web")];
  const web = testProject("Web", ["web"]);

  assert.deepEqual(plan({ clones, projects: [] }, web), { Web: { Birch: ["add with b/web"] } });
  assert.deepEqual(plan({ clones, projects: [testT3Project("/c/web")] }, web), {
    Web: { Birch: ["update from web"] },
  });
});

test("uses the same main repo on every machine, and the remembered one first", () => {
  const machines = [
    testMachine(birch, "Birch", orchardClones, []),
    testMachine(maple, "Maple", orchardClones.slice(1), []),
    testMachine(cedar, "Cedar", orchardClones.slice(1, 2), [], "Offline"),
  ];

  const mains = (project: ProjectForT3) =>
    planT3Projects([project], machines).updates.map(({ command }) =>
      command.project._tag === "New" ? command.project.folder.path : null,
    );

  assert.deepEqual(mains(orchard), ["/code/api", "/code/api"]);
  assert.deepEqual(mains({ ...orchard, mainRepository: orchard.repositories[2] ?? null }), [
    "/code/docs",
    "/code/docs",
  ]);
  assert.deepEqual(mains({ ...orchard, mainRepository: "remote:git.example/unlinked" }), [
    "/code/api",
    "/code/api",
  ]);
});

test("two projects with the same single repo can't both have it as their main folder", () => {
  assert.deepEqual(
    plan(
      { clones: orchardClones, projects: [] },
      testProject("First", ["web"]),
      testProject("Second", ["web"]),
    ),
    { First: { Birch: ["add with code/web"] }, Second: { Birch: ["taken by First"] } },
  );
});

test("compares folders by the path the hub asked about when T3 Code saved a link to it", () => {
  const saved = testT3Project("/code/web", { title: "Web" });

  assert.deepEqual(
    plan(
      {
        clones: orchardClones,
        projects: [{ ...saved, folder: { path: "/linked/web", requestedPath: "/code/web" } }],
      },
      testProject("Web", ["web"]),
    ),
    {},
  );
});

test("marks added folders that aren't repos and asks the agent to check the ones that are", () => {
  const project = testProject("Orchard", ["web"], {
    folders: [
      { machineId: birch, path: "/notes" },
      { machineId: maple, path: "/elsewhere" },
    ],
  });

  const { page, updates } = planT3Projects(
    [project],
    [testMachine(birch, "Birch", orchardClones, [])],
  );

  const [change] = page.projects[0]?.machines[0]?.changes ?? [];

  assert(change?._tag === "Add");
  assert.deepEqual(change.folders, [
    { path: "/code/web", repository: "web" },
    { path: "/notes", repository: null },
  ]);
  assert.deepEqual(updates[0]?.command.folders, [{ path: "/notes", repository: false }]);
});

test("compares an uploaded picture by its contents and leaves T3's icon when FleetFrog has none", () => {
  const png = Buffer.from("a picture").toString("base64");
  const picture = `data:image/png;base64,${png}`;

  const saved = (icon: ReturnType<typeof testT3Project>["icon"]) =>
    testT3Project("/code/web", { title: "Web", icon });

  const changes = (icon: string | null, current: ReturnType<typeof testT3Project>["icon"]) =>
    planT3Projects(
      [testProject("Web", ["web"], { icon, color: "green" })],
      [testMachine(birch, "Birch", orchardClones, [saved(current)])],
    ).updates.map(({ command }) => command.icon);

  for (const name of ["logo:docker", "device:mac-mini"]) {
    const [sent] = changes(name, null);
    assert(sent?._tag === "Picture");
    const bytes = Buffer.from(sent.png, "base64");
    assert.equal(bytes.readUInt32BE(16), 64);
    assert.equal(bytes.readUInt32BE(20), 64);
    assert.deepEqual(changes(name, { _tag: "Picture", hash: hash("sha256", bytes) }), []);
  }

  assert.deepEqual(changes(picture, null), [{ _tag: "Picture", png }]);
  assert.deepEqual(
    changes(picture, { _tag: "Picture", hash: hash("sha256", Buffer.from("a picture")) }),
    [],
  );
  assert.deepEqual(changes(null, { _tag: "Other", description: "🐸" }), []);
  assert.deepEqual(changes("apple", { _tag: "Lucide", name: "apple", color: "gray" }), [
    { _tag: "Lucide", name: "apple", color: "green" },
  ]);
});

test("a change keeps its key until something about it differs", () => {
  const keys = (project: ProjectForT3, projects: MachineWithT3["projects"]) =>
    planT3Projects(
      [project],
      [testMachine(birch, "Birch", orchardClones, projects)],
    ).page.projects.flatMap(({ machines }) =>
      machines.flatMap(({ changes }) =>
        changes.flatMap((change) => ("key" in change ? change.key : [])),
      ),
    );

  const before = [testT3Project("/code/web"), testT3Project("/code/api")];
  const first = keys(orchard, before);
  const [update, archive] = first;

  assert.deepEqual(keys(orchard, before), first);

  const renamed = keys({ ...orchard, name: "Grove" }, before);

  assert.notEqual(renamed[0], update);
  assert.equal(renamed[1], archive);

  const started = keys(orchard, [
    testT3Project("/code/web"),
    testT3Project("/code/api", { unfinished: true }),
  ]);

  assert.equal(started[0], update);
  assert.equal(started[1], archive);
});

test("shows every folder of an old project, and keeps one that gained a repo from elsewhere", () => {
  const clones = [...orchardClones, testClone("/code/other")];

  const archivedFolders = (combinedFolders: readonly string[], addedFolders: readonly string[]) =>
    planT3Projects(
      [orchard],
      [
        testMachine(birch, "Birch", clones, [
          testT3Project("/code/web", { title: "Orchard", addedFolders: combinedFolders }),
          testT3Project("/code/api", { addedFolders }),
        ]),
      ],
    ).page.projects.flatMap(({ machines }) =>
      machines.flatMap(({ changes }) =>
        changes.flatMap((change) => (change._tag === "Archive" ? change.folders : [])),
      ),
    );

  assert.deepEqual(archivedFolders(["/code/api", "/code/docs"], ["/code/docs"]), [
    "/code/api",
    "/code/docs",
  ]);
  assert.deepEqual(
    archivedFolders(["/code/api", "/code/docs", "/code/other"], ["/code/other"]),
    [],
  );
});

test("leaves a T3 Code project alone when its main folder isn't FleetFrog's", () => {
  const writing = testT3Project("/documents", { title: "Writing", addedFolders: ["/code/web"] });
  const machine = { clones: orchardClones, projects: [writing] };

  assert.deepEqual(plan(machine, testProject("Web", ["web"])), {
    Web: { Birch: ["add with code/web"] },
  });
  assert.deepEqual(
    plan(
      machine,
      testProject("Web", ["web"], { folders: [{ machineId: birch, path: "/documents" }] }),
    ),
    { Web: { Birch: ["update from Writing"] } },
  );
});

test("adds a project whose repos are all in a larger one", () => {
  const web = testProject("Web", ["web"]);
  const notes = testProject("Notes", [], { folders: [{ machineId: birch, path: "/notes" }] });

  const everything = {
    ...orchard,
    folders: [{ machineId: birch, path: "/notes" }],
  };

  assert.deepEqual(plan({ clones: orchardClones, projects: [] }, web, notes, everything), {
    Web: { Birch: ["add with code/web"] },
    Notes: { Birch: ["add with /notes"] },
    Orchard: { Birch: ["add with code/api, code/docs, code/web, /notes"] },
  });
});

test("doesn't take over another project's T3 Code project to keep a remembered main repo", () => {
  const web = testProject("Web", ["web"]);
  const remembering = { ...orchard, mainRepository: orchard.repositories[0] ?? null };

  const projects = [
    testT3Project("/code/web", { title: "Web" }),
    testT3Project("/code/api", { title: "api" }),
  ];

  assert.deepEqual(plan({ clones: orchardClones, projects }, remembering, web), {
    Orchard: { Birch: ["update from api with code/docs, code/web"] },
  });
});

test("keeps a combined T3 Code project with the project it's named after, whatever another remembers", () => {
  const web = testProject("Web", ["web", "api"]);
  const remembering = { ...orchard, mainRepository: web.repositories[0] ?? null };
  const saved = testT3Project("/code/web", { title: "Web", addedFolders: ["/code/api"] });

  assert.deepEqual(plan({ clones: orchardClones, projects: [saved] }, remembering, web), {
    Orchard: { Birch: ["add with code/docs, code/web, code/api"] },
  });
});

test("doesn't tick a second project of the same name", () => {
  const saved = testT3Project("/code/web", { title: "Orchard", addedFolders: ["/code/api"] });
  const unlinked = testProject("Orchard", ["api"]);

  assert.deepEqual(plan({ clones: orchardClones, projects: [saved] }, unlinked), {
    Orchard: { Birch: ["(add beside Orchard with code/api)"] },
  });

  const elsewhere = testT3Project("/documents", { title: "Web", addedFolders: ["/code/web"] });

  assert.deepEqual(
    plan({ clones: orchardClones, projects: [elsewhere] }, testProject("Web", ["web"])),
    { Web: { Birch: ["(add beside Web with code/web)"] } },
  );

  const withNotes = testT3Project("/code/api", { title: "Orchard", addedFolders: ["/notes"] });

  assert.deepEqual(
    plan({ clones: orchardClones, projects: [withNotes] }, testProject("Orchard", ["web", "api"])),
    { Orchard: { Birch: ["(add beside Orchard with code/web, code/api)"] } },
  );

  const inUse = testT3Project("/code/api", { title: "Orchard", unfinished: true });

  assert.deepEqual(
    plan({ clones: orchardClones, projects: [inUse] }, testProject("Orchard", ["web", "api"])),
    {
      Orchard: {
        Birch: ["add with code/web, code/api", "archive Orchard unfinished"],
      },
    },
  );

  const withScripts = testT3Project("/code/api", {
    title: "Orchard",
    ownSettings: { scripts: ["Start"], defaultModel: false, newThreads: false, others: 0 },
  });

  assert.deepEqual(
    plan(
      { clones: orchardClones, projects: [withScripts] },
      testProject("Orchard", ["web", "api"]),
    ),
    {
      Orchard: { Birch: ["add with code/web, code/api", "archive Orchard"] },
    },
  );
});

test("a change needs a new check when T3 Code's icon or main folder is different", () => {
  const named = testProject("Web", ["web"], { icon: "apple", color: "green" });
  const clones = [testClone("/code/web"), testClone("/copy/web")];

  const updateKey = (saved: ReturnType<typeof testT3Project>) => {
    const [change] =
      planT3Projects([named], [testMachine(birch, "Birch", clones, [saved])]).page.projects[0]
        ?.machines[0]?.changes ?? [];

    assert(change?._tag === "Update");

    return change.key;
  };

  const before = testT3Project("/code/web", { title: "Web" });
  const moved = { ...before, folder: { path: "/copy/web", requestedPath: "/copy/web" } };

  const keys = [
    before,
    { ...before, icon: { _tag: "Lucide", name: "leaf", color: "gray" } as const },
    moved,
  ].map(updateKey);

  assert.equal(new Set(keys).size, 3);
});

test("keeps a change's key when only the order or labels of its folders differ", () => {
  const names = ["orchard-web", "orchard-api", "orchard-jobs"];

  const keys = (order: readonly string[], label: string, saved: MachineWithT3["projects"]) => {
    const clones = names.map((name) => ({
      ...testClone(`/srv/${name}`),
      label: `${label}/${name}`,
    }));

    const { page } = planT3Projects(
      [testProject("Orchard", order, { mainRepository: testClone("orchard-web").key })],
      [testMachine(birch, "Birch", clones, saved)],
    );

    return page.projects.flatMap(({ machines }) =>
      machines.flatMap(({ changes }) =>
        changes.map((change) => [change._tag, "key" in change && change.key]),
      ),
    );
  };

  for (const saved of [[], [testT3Project("/srv/orchard-web")]]) {
    const before = keys(names, "orchard", saved);

    assert.equal(before.length, 1);
    assert.deepEqual(keys(names.toReversed(), "garden", saved), before);
  }
});
