import { Cause, Schema } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectError, ProjectCommand } from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { Message } from "./directoryModel.ts";
import { Projects, save } from "./Projects.ts";

const projectId = "f036d74d-b741-4c46-a7ea-cf941322049a";
const other = "f036d74d-9bad-4101-9980-137910dc4934";

const snapshot = {
  projects: [other, projectId].map((id) => ({
    projectId: id,
    name: "Orchard",
    revision: 1,
    links: [],
    references: [],
  })),
  machines: [],
  repositories: [],
};

test("returning from sessions restores the selected project and its unfinished reference", () => {
  const picker = (id: string) => HtmlLocator.role("button", { name: `Orchard · ${id}` });
  const label = HtmlLocator.role("textbox", { name: "Title" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click(picker(projectId))
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Add folder")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(label, "Climate station")
    .click(HtmlLocator.role("button", { name: `Browse sessions for Orchard · ${projectId}` }));

  assert.equal(scene.query(label), undefined);
  scene.click("Back to project");
  assert.equal(scene.query(label), undefined);
  scene.loaded("projects", snapshot);
  assert.equal(HtmlLocator.value(scene.get(label)), "Climate station");
  assert(scene.query(Locator.and(picker(projectId), Locator.attr("aria-current", "page"))));
});

const matchStatus = (message: string) =>
  Locator.and(HtmlLocator.role("status", { hidden: true }), Locator.text(message));

test("folder matches stay separate from the chosen project until the owner opens one", () => {
  const machineId = "83db8c34-7c57-41df-bb17-6c367019f8cd";
  const picker = (id: string) => HtmlLocator.role("button", { name: `Orchard · ${id}` });
  const search = HtmlLocator.role("searchbox", { name: "Folder path", hidden: true });
  const open = HtmlLocator.role("button", { name: `Show Orchard · ${projectId}`, hidden: true });

  const reference = {
    linkId: "f6bcdcea-51f8-42c0-ae09-a6d1d152bc59",
    purpose: "Read the design notes",
    label: "Drawings",
    revision: 1,
    target: { _tag: "Folder", machineId, path: "/work/cad" },
  } as const;

  const projects = snapshot.projects.map((project) =>
    project.projectId === projectId ? { ...project, references: [reference] } : project,
  );

  const unavailable = HtmlLocator.role("option", {
    name: `Unavailable · ${machineId}`,
    hidden: true,
  });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, machines: [{ machineId, label: "Workshop" }], projects })
    .resolve(HtmlCommand.Focus, { found: true })
    .type(search, "/work/cad");

  assert(scene.query(matchStatus("Choose a machine")));
  scene.change(
    HtmlLocator.role("combobox", { name: "Machine to search", hidden: true }),
    machineId,
  );
  assert(scene.query(open));

  const invalid = Locator.and(search, Locator.attr("aria-invalid", "true"));

  const prefixOfLength = (length: number) => "/" + "x".repeat(length - 2) + "/";

  for (const prefix of ["/", "/work/", "/work/cad/", prefixOfLength(4095)]) {
    scene.type(search, prefix);
    assert.equal(scene.query(invalid), undefined);
    assert.equal(scene.query(open), undefined);
  }

  for (const path of [
    "/work//",
    "/work/cad/../other",
    prefixOfLength(4096),
    prefixOfLength(4097),
  ]) {
    scene.type(search, path);
    assert(scene.query(invalid));
    assert(scene.query(matchStatus("Check the folder path")));
  }

  assert.equal(scene.query(open), undefined);
  scene.type(search, "/work/cad/lid");
  assert.equal(scene.query(invalid), undefined);
  assert(scene.query(Locator.text(`Workshop · ${machineId} · /work/cad/lid`)));
  assert.equal(scene.query(unavailable), undefined);
  assert(scene.query(matchStatus("One matching project")));
  assert(scene.query(Locator.text("No environment specified")));
  scene.loaded("projects", {
    ...snapshot,
    projects: projects.map((item) => ({
      ...item,
      references: item.references.map((ref) => ({
        ...ref,
        revision: 2,
        resource: "Cover",
        environment: "staging",
      })),
    })),
  });
  assert(scene.query(Locator.text("Cover · Environment: staging")));
  assert(scene.query(unavailable));

  assert(scene.query(Locator.and(picker(other), Locator.attr("aria-current", "page"))));
  assert(scene.query(open));
  scene.click("Add folder").resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(Locator.text("Save or cancel your edit")));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  scene.click(open).resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(Locator.and(picker(projectId), Locator.attr("aria-current", "page"))));
  scene.loaded("projects", snapshot);
  assert(scene.query(matchStatus("No matching projects")));
  assert(scene.query(unavailable));
  assert(scene.query(Locator.and(picker(projectId), Locator.attr("aria-current", "page"))));
});

test("shared worktree matches show the observed branch and cannot discard a link draft", () => {
  const machineId = "1a504c8e-8b1c-4707-8718-e77b250f5f12";
  const key = "remote:example.test/backend";

  const link = {
    linkId: "383eb554-3eb4-4c5b-bbdd-bf7341ef004e",
    key,
    purpose: "Shared backend",
    revision: 1,
    copies: [
      {
        machineId,
        machine: "Workshop",
        path: "/backend",
        worktree: "/main",
        branch: "release",
        archived: false,
        online: true,
        observedAt: "2026-12-20T00:00:00Z",
      },
    ],
  };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", {
      projects: snapshot.projects.map((project) => ({ ...project, links: [link] })),
      machines: [{ machineId, label: "Workshop" }],
      repositories: [{ key: "remote:example.test/docs", label: "Notes" }],
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .change(HtmlLocator.role("combobox", { name: "Machine to search", hidden: true }), machineId)
    .type(HtmlLocator.role("searchbox", { name: "Folder path", hidden: true }), "/backend/app");

  const open = HtmlLocator.role("button", { name: `Show Orchard · ${projectId}`, hidden: true });
  const disabled = Locator.and(open, Locator.attr("disabled"));
  assert(scene.query(matchStatus("Several projects")));
  assert.equal(
    scene.all(
      Locator.inside(
        HtmlLocator.role("group", { name: "Find projects by folder" }),
        Locator.text("Shared backend"),
      ),
    ).length,
    2,
  );
  assert.equal(
    scene.all(
      Locator.inside(
        HtmlLocator.role("group", { name: "Find projects by folder" }),
        Locator.text("Branch release"),
      ),
    ).length,
    2,
  );
  assert(scene.query(open));
  assert.equal(scene.query(disabled), undefined);
  scene
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: `Edit link for ${key}` }))
    .resolve(HtmlCommand.Focus, { found: true });
  scene.change(HtmlLocator.role("combobox", { name: "Repository" }), "remote:example.test/docs");
  scene.click("Unlink repository");
  assert(scene.query(Locator.and(Locator.tag("strong"), Locator.text(key))));
  scene.change(HtmlLocator.role("combobox", { name: "Repository" }), key);
  assert.equal(scene.query(Locator.text("Confirm removal")), undefined);
  assert(scene.query(disabled));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  scene
    .click(HtmlLocator.role("button", { name: `Edit link for ${key}` }))
    .resolve(HtmlCommand.Focus, { found: true });
  scene.type(HtmlLocator.role("textbox", { name: /Purpose/ }), "Design notes");
  assert(scene.query(disabled));
  scene.click("Cancel").resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.query(disabled), undefined);
  scene.click("Add folder").resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(disabled));
});

test("after history fails, returning to a refused project keeps the previous draft hidden", () => {
  const name = HtmlLocator.role("textbox", { name: "Project name" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: "Rename project" }))
    .resolve(HtmlCommand.Focus, { found: true })
    .type(name, "Greenhouse")
    .click("Browse sessions")
    .childFailure(History, Cause.die("History failed"));

  assert(scene.query(HtmlLocator.role("alert")));
  scene.click("Back to project").loadFailed("projects", new ProjectError({ reason: "Denied" }));
  assert.equal(scene.query(name), undefined);
  assert.equal(scene.query(HtmlLocator.role("combobox")), undefined);
});

test("the directory uses custom titles and opens resources in a new tab", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" }).loaded("projects", {
    ...snapshot,
    projects: [
      {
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
      },
    ],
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
  assert.equal(scene.all(HtmlLocator.role("link")).length, 5);
  assert(scene.query(Locator.and(Locator.tag("p"), Locator.text("github.com/garden/firmware"))));
  assert.equal(scene.query(Locator.text("Build firmware")), undefined);
  assert.equal(scene.query(Locator.text("Prioritise work")), undefined);
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: "Edit link for remote:github.com/garden/firmware" }));
  assert.equal(
    HtmlLocator.value(scene.get(HtmlLocator.role("textbox", { name: /Title/ }))),
    "Controller",
  );
  assert.equal(
    HtmlLocator.value(scene.get(HtmlLocator.role("textbox", { name: /Purpose/ }))),
    "Build firmware",
  );
});

function pendingChange(scene: HtmlScene.Steps<typeof Projects>) {
  const args = scene.pending.find((item) => item.command.name === save.name)?.command.args;

  return Schema.decodeUnknownSync(Schema.Struct({ command: ProjectCommand }))(args).command;
}

test("an interrupted inventory import keeps the created project selected", () => {
  const repositories = ["api", "app"].map((label) => ({
    key: "remote:example.test/" + label,
    label,
  }));

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, repositories })
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: "Create or import project" }))
    .click("Import from inventory")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Project name" }), "Greenhouse")
    .click(HtmlLocator.role("checkbox", { name: /api/ }))
    .click(HtmlLocator.role("checkbox", { name: /app/ }))
    .click("Import project");

  const create = pendingChange(scene);
  assert.equal(create._tag, "Create");

  const receipt = {
    projectId: create.projectId,
    commandId: create.commandId,
    revision: 1,
    status: "CatchingUp",
  } as const;

  scene.resolve(save, Message.Committed({ receipt })).resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.pending.length, 0);
  scene.loaded("projects", {
    ...snapshot,
    repositories,
    projects: [
      ...snapshot.projects,
      { projectId: create.projectId, name: "Greenhouse", revision: 1, links: [], references: [] },
    ],
  });
  const first = pendingChange(scene);
  assert.match(first, {
    _tag: "Link",
    projectId: create.projectId,
    key: "remote:example.test/api",
  });
  scene.resolve(
    save,
    Message.Committed({
      receipt: { ...receipt, commandId: first.commandId, status: "Saved", revision: 2 },
    }),
  );
  const second = pendingChange(scene);
  assert.match(second, {
    _tag: "Link",
    projectId: create.projectId,
    key: "remote:example.test/app",
  });
  scene.resolve(
    save,
    Message.Failed({ command: second, error: new ProjectError({ reason: "Conflict" }) }),
  );
  assert(scene.query(Locator.text("Some repositories couldn’t be linked")));
  assert(
    scene.query(
      Locator.and(
        HtmlLocator.role("button", { name: "Greenhouse" }),
        Locator.attr("aria-current", "page"),
      ),
    ),
  );
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Import project" })), undefined);
});

test("linking an existing project checks keys and sends only the selected repositories", () => {
  const repositories = ["api", "app", "legacy"].map((label) => ({
    label,
    key:
      label === "legacy"
        ? "remote:example.test/" + "x".repeat(2048)
        : "remote:example.test/" + label,
  }));

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, repositories })
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Link repositories")
    .resolve(HtmlCommand.Focus, { found: true });

  assert(
    scene.query(
      Locator.and(HtmlLocator.role("checkbox", { name: /legacy/ }), Locator.attr("disabled")),
    ),
  );
  scene
    .click(HtmlLocator.role("checkbox", { name: /api/ }))
    .click(HtmlLocator.role("checkbox", { name: /app/ }))
    .click(HtmlLocator.role("button", { name: "Link repositories" }));
  const first = pendingChange(scene);
  assert.match(first, { _tag: "Link", projectId: other, key: "remote:example.test/api" });
  scene.resolve(
    save,
    Message.Committed({
      receipt: { projectId: other, commandId: first.commandId, revision: 2, status: "Saved" },
    }),
  );
  assert.match(pendingChange(scene), {
    _tag: "Link",
    projectId: other,
    key: "remote:example.test/app",
  });
});

test("the first project starts with either action and no directory to search", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" });
  const directory = HtmlLocator.role("navigation", { name: "Project directory" });
  assert.equal(scene.query(Locator.tag("aside")), undefined);
  scene
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.query(directory), undefined);
  scene
    .click("Create project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Cancel")
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Import from inventory");
  assert(scene.query(HtmlLocator.role("heading", { name: "Import from inventory" })));
});

test("deleting the last project waits for the directory to catch up", () => {
  const one = { ...snapshot, projects: snapshot.projects.slice(0, 1) };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", one)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Delete project")
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(scene.pending.length, 0);
  scene.click(HtmlLocator.role("button", { name: "Delete project" }));
  const command = pendingChange(scene);
  assert(command._tag === "Delete");
  assert.equal(command.projectId, other);
  assert.equal(command.revision, 1);
  scene.resolve(
    save,
    Message.Committed({
      receipt: {
        commandId: command.commandId,
        projectId: other,
        revision: 2,
        status: "CatchingUp",
      },
    }),
  );
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Create project" })), undefined);
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.query(Locator.tag("aside")), undefined);
  scene.click("Create project");
  assert(scene.query(HtmlLocator.role("textbox", { name: "Project name" })));
});

test("deleting a project elsewhere releases the view waiting for a rename", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: "Rename project" }))
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Project name" }), "Greenhouse")
    .click("Save name");

  const command = pendingChange(scene);
  scene
    .resolve(
      save,
      Message.Committed({
        receipt: { projectId: other, commandId: command.commandId, revision: 2, status: "Saved" },
      }),
    )
    .loaded("projects", { ...snapshot, projects: [] });
  assert(scene.query(HtmlLocator.role("button", { name: "Create project" })));
});

test("a rejected deletion must be reopened before submitting again", () => {
  const submit = HtmlLocator.role("button", { name: "Delete project" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit)
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit);

  const command = pendingChange(scene);
  scene.resolve(save, Message.Failed({ command, error: new ProjectError({ reason: "Conflict" }) }));
  assert.equal(scene.query(submit), undefined);
  assert(scene.query(Locator.text("Cancel and review")));
});

test("cancelling creation after the original project disappeared selects a remaining project", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click(HtmlLocator.role("button", { name: "Create or import project" }))
    .click("Create project")
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects: snapshot.projects.slice(1) })
    .click("Cancel");

  assert(scene.query(HtmlLocator.role("heading", { name: "Orchard" })));
});

test("first creation focuses the project when it appears", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Create project")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Project name" }), "Greenhouse")
    .click(HtmlLocator.role("button", { name: "Create project" }));

  const { commandId, projectId: createdId } = pendingChange(scene);
  scene
    .resolve(
      save,
      Message.Committed({
        receipt: { projectId: createdId, commandId, revision: 1, status: "Saved" },
      }),
    )
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", {
      ...snapshot,
      projects: [
        { projectId: createdId, name: "Greenhouse", revision: 1, links: [], references: [] },
      ],
    });
  assert(scene.query(HtmlLocator.role("heading", { name: "Greenhouse" })));
  scene.resolve(HtmlCommand.Focus, { found: true });
});

test("stopping an import while reconnecting prevents the first repository link", () => {
  const data = {
    ...snapshot,
    projects: [],
    repositories: [{ key: "remote:example.test/garden/app", label: "Garden app" }],
  };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", data)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Import from inventory")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Project name" }), "Garden")
    .click(HtmlLocator.role("checkbox", { name: /Garden app/ }))
    .click("Import project");

  const command = pendingChange(scene);

  const receipt = {
    commandId: command.commandId,
    projectId: command.projectId,
    revision: 1,
    status: "Saved",
  } as const;

  scene
    .resolve(save, Message.Committed({ receipt }))
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", null)
    .click("Stop import")
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", {
      ...data,
      projects: [
        { projectId: command.projectId, name: "Garden", revision: 1, links: [], references: [] },
      ],
    });
  assert.equal(scene.pending.length, 0);
  assert(scene.query(HtmlLocator.role("heading", { name: "Garden" })));
});

test("a missing delete reply offers retry until the hub confirms the conflict", () => {
  const submit = HtmlLocator.role("button", { name: "Delete project" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit)
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit);

  const command = pendingChange(scene);
  scene
    .resolve(save, Message.Failed({ command, error: new ProjectError({ reason: "Unavailable" }) }))
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", {
      ...snapshot,
      projects: snapshot.projects.map((p) => ({ ...p, revision: 2 })),
    });
  assert.equal(scene.query(HtmlLocator.role("alert")), undefined);
  scene.click(HtmlLocator.role("button", { name: "Retry" }));
  assert.deepEqual(pendingChange(scene), command);
});
