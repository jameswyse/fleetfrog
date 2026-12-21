import { Cause, Schema } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { locked, Message, Page } from "./directoryModel.ts";
import { ProjectError } from "./ownerClient.ts";
import { Projects, save, arrange } from "./Projects.ts";

const projectId = "f036d74d-b741-4c46-a7ea-cf941322049a";
const other = "f036d74d-9bad-4101-9980-137910dc4934";

const snapshot = {
  directory: { revision: 0, groups: [], appearances: [] },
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

test("after history fails, returning to a refused project keeps the previous draft hidden", () => {
  const name = HtmlLocator.role("textbox", { name: "Title" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Add folder")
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
  assert.equal(
    scene.all(Locator.and(HtmlLocator.role("link"), Locator.attr("target", "_blank"))).length,
    5,
  );
  assert(scene.query(Locator.and(Locator.tag("p"), Locator.text("garden/firmware"))));
  assert.equal(scene.query(Locator.text("Build firmware")), undefined);
  assert.equal(scene.query(Locator.text("Prioritise work")), undefined);
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Manage links")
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
    .type(HtmlLocator.role("searchbox", { name: "Search repositories" }), "APP");
  assert.equal(scene.query(HtmlLocator.role("checkbox", { name: /api/ })), undefined);
  scene
    .click(HtmlLocator.role("checkbox", { name: /app/ }))
    .click(HtmlLocator.role("button", { name: "Link repositories" }));
  const first = pendingChange(scene);
  assert.match(first, { _tag: "Link", projectId: other, key: "remote:example.test/api" });
  scene
    .resolve(
      save,
      Message.Failed({ command: first, error: new ProjectError({ reason: "ProjectNotVisible" }) }),
    )
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(Locator.text("project list is catching up")));
  scene.click(HtmlLocator.role("button", { name: "Retry" }));
  assert.deepEqual(pendingChange(scene), first);
  scene.resolve(
    save,
    Message.Committed({
      receipt: { projectId: other, commandId: first.commandId, revision: 2, status: "Saved" },
    }),
  );
  const second = pendingChange(scene);
  assert.match(second, {
    _tag: "Link",
    projectId: other,
    key: "remote:example.test/app",
  });
  scene.resolve(
    save,
    Message.Failed({ command: second, error: new ProjectError({ reason: "Conflict" }) }),
  );
  assert(scene.query(Locator.text("Some repositories couldn’t be linked")));
});

test("the first project starts with one action and no directory to search", () => {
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
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("button", { name: "Create project" })));
});

test("deleting the last project waits for the directory to catch up", () => {
  const one = { ...snapshot, projects: snapshot.projects.slice(0, 1) };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", one)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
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
  assert(
    scene.query(
      Locator.and(HtmlLocator.role("button", { name: "Create project" }), Locator.attr("disabled")),
    ),
  );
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
    .type(HtmlLocator.role("textbox", { name: "Project name" }), "Greenhouse")
    .click("Save changes");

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
    .click(HtmlLocator.role("button", { name: "Create project" }))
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

test("a missing delete reply offers retry until the hub confirms the conflict", () => {
  const submit = HtmlLocator.role("button", { name: "Delete project" });

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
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

test("search reveals a collapsed group without changing its collapsed state", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", {
      ...snapshot,
      directory: {
        revision: 2,
        groups: [{ id: other, revision: 1, name: "Work", color: "green", icon: null }],
        appearances: [{ projectId, groupId: other, icon: null, revision: 1 }],
      },
    })
    .resolve(HtmlCommand.Focus, { found: true });

  const item = HtmlLocator.role("button", { name: `Orchard · ${projectId}` });
  const search = HtmlLocator.role("searchbox", { name: "Search projects" });
  assert(scene.query(item));
  scene.click(HtmlLocator.role("button", { name: "Work" }));
  assert.equal(scene.query(item), undefined);
  scene.type(search, "orchard");
  assert(scene.query(item));
  scene.type(search, "");
  assert.equal(scene.query(item), undefined);
});

test("Jira project and board links retain their separate destinations", () => {
  const project = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Add service")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Title" }), "Planning");

  const field = HtmlLocator.role("textbox", { name: "Jira project or board URL" });
  project.type(field, "https://user@garden.atlassian.net/browse/APP").click("Save service");
  assert(project.query(Locator.and(field, Locator.attr("aria-invalid", "true"))));
  project
    .resolve(HtmlCommand.Focus, { found: true })
    .type(field, "https://garden.atlassian.net/browse/APP")
    .click("Save service");
  assert.match(pendingChange(project), {
    _tag: "AddReference",
    target: { _tag: "JiraProject", site: "garden.atlassian.net", key: "APP" },
  });

  const board = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Add service")
    .resolve(HtmlCommand.Focus, { found: true })
    .type(HtmlLocator.role("textbox", { name: "Title" }), "Review");

  board
    .type(
      field,
      "https://garden.atlassian.net/jira/software/projects/APP/boards/42?selectedIssue=APP-7",
    )
    .click("Save service");
  assert.match(pendingChange(board), {
    _tag: "AddReference",
    target: { _tag: "JiraBoard", site: "garden.atlassian.net", boardId: "42" },
  });
});

test("empty groups stay out of the sidebar", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", {
      ...snapshot,
      directory: {
        revision: 1,
        groups: [{ id: other, revision: 1, name: "Garden", color: "green", icon: null }],
        appearances: [],
      },
    })
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(scene.query(HtmlLocator.role("button", { name: "Garden" })), undefined);
});

test("moving a project to a group releases the editor once the new directory arrives", () => {
  const group = { id: other, revision: 1, name: "Garden", color: null, icon: null };

  const scene = Story.start(Projects, { owner: "tester" })
    .loaded("projects", {
      ...snapshot,
      directory: { revision: 1, groups: [group], appearances: [] },
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.EditProject({ id: other }))
    .send(Message.ChoseGroup({ id: other }))
    .send(Message.SaveDetails())
    .resolve(arrange, Message.SavedDirectory({ revision: 2 }))
    .resolve(HtmlCommand.Focus, { found: true });

  assert(locked(scene.model));
  scene.loaded("projects", {
    ...snapshot,
    directory: {
      revision: 2,
      groups: [group],
      appearances: [{ projectId: other, revision: 1, groupId: other, icon: null }],
    },
  });
  assert(!locked(scene.model));
});

test("group settings count assignments that arrived before the project list caught up", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester", groups: true })
    .loaded("projects", {
      ...snapshot,
      projects: [],
      directory: {
        revision: 2,
        groups: [{ id: other, revision: 1, name: "Garden", color: null, icon: null }],
        appearances: [{ projectId, groupId: other, revision: 1, icon: null }],
      },
    })
    .resolve(HtmlCommand.Focus, { found: true });

  assert(scene.query(Locator.text("1 project")));
});

test("a new project waits for its group and icon before opening", () => {
  const group = { id: other, revision: 1, name: "Garden", color: null, icon: null };
  const directory = { revision: 1, groups: [group], appearances: [] };

  const scene = Story.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, projects: [], directory })
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.Opened({ page: Page.Create({}) }))
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.Named({ name: "Seedlings" }))
    .send(Message.ChoseGroup({ id: other }))
    .send(Message.ChangedIcon({ icon: "leaf" }))
    .send(Message.SaveDetails());

  const { commandId, projectId: created } = Schema.decodeUnknownSync(
    Schema.Struct({ command: ProjectCommand.cases.Create }),
  )(scene.pending[0]?.command.args).command;

  scene.resolve(
    save,
    Message.Committed({ receipt: { projectId: created, commandId, revision: 1, status: "Saved" } }),
  );
  assert.deepEqual(scene.pending[0]?.command.args, {
    owner: "tester",
    change: {
      _tag: "SetAppearance",
      projectId: created,
      groupId: other,
      revision: 0,
      icon: "leaf",
    },
  });

  const projects = [
    { projectId: created, name: "Seedlings", revision: 1, links: [], references: [] },
  ];

  scene
    .resolve(arrange, Message.SavedDirectory({ revision: 2 }))
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects, directory });
  assert(locked(scene.model));
  scene
    .loaded("projects", {
      ...snapshot,
      projects,
      directory: {
        revision: 2,
        groups: [group],
        appearances: [{ projectId: created, groupId: other, revision: 1, icon: "leaf" }],
      },
    })
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.model.projectId, created);
  assert.equal(scene.model.page._tag, "Browse");
});

test("dropping a project into a group preserves its icon and checks the current revision", () => {
  const scene = Story.start(Projects, { owner: "tester" })
    .loaded("projects", {
      ...snapshot,
      directory: {
        revision: 3,
        groups: [{ id: other, name: "Garden", icon: null, color: null, revision: 1 }],
        appearances: [{ projectId, revision: 2, icon: "leaf", groupId: null }],
      },
    })
    .resolve(HtmlCommand.Focus, { found: true });

  scene.send(Message.Drag({ id: projectId })).send(Message.Drop({ id: other }));
  assert.deepEqual(scene.pending[0]?.command.args, {
    owner: "tester",
    change: { _tag: "SetAppearance", projectId, icon: "leaf", revision: 2, groupId: other },
  });
});

test("cancelling group deletion from the menu preserves the uploaded icon", () => {
  const group = {
    id: other,
    revision: 1,
    name: "Garden",
    color: "green",
    icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAAAA",
  } as const;

  const scene = HtmlScene.start(Projects, { owner: "tester", groups: true })
    .loaded("projects", {
      ...snapshot,
      directory: { revision: 1, groups: [group], appearances: [] },
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .keydown(HtmlLocator.role("button", { name: /^Garden/ }), "F10", { shift: true })
    .click("Delete group")
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Cancel");

  assert(scene.query(Locator.attr("src", group.icon)));
});

for (const rename of [false, true]) {
  test(
    rename
      ? "renaming during a retry preserves the pending icon"
      : "retrying with a different icon opens the project once it appears",
    () => {
      const scene = Story.start(Projects, { owner: "tester" })
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .send(Message.Opened({ page: Page.Create({}) }))
        .resolve(HtmlCommand.Focus, { found: true })
        .send(Message.Named({ name: "Seedlings" }))
        .send(Message.ChangedIcon({ icon: "leaf" }))
        .send(Message.SaveDetails());

      const { commandId, projectId: created } = Schema.decodeUnknownSync(
        Schema.Struct({ command: ProjectCommand.cases.Create }),
      )(scene.pending[0]?.command.args).command;

      scene
        .resolve(
          save,
          Message.Committed({
            receipt: { commandId, projectId: created, revision: 1, status: "CatchingUp" },
          }),
        )
        .resolve(
          arrange,
          Message.FailedDirectory({ error: new ProjectError({ reason: "Unavailable" }) }),
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", snapshot);
      assert.equal(scene.model.edit._tag, "Problem");
      scene.send(Message.ChangedIcon({ icon: "rocket" })).loaded("projects", snapshot);

      if (rename) {
        scene.send(Message.Named({ name: "Shoots" }));
      }

      scene.send(Message.SaveDetails());

      if (rename) {
        const { command } = Schema.decodeUnknownSync(
          Schema.Struct({ command: ProjectCommand.cases.Rename }),
        )(scene.pending[0]?.command.args);

        assert.equal(command.projectId, created);
        scene.resolve(
          save,
          Message.Committed({
            receipt: {
              projectId: created,
              commandId: command.commandId,
              revision: 2,
              status: "CatchingUp",
            },
          }),
        );
      }

      assert.deepEqual(scene.pending[0]?.command.args, {
        owner: "tester",
        change: {
          _tag: "SetAppearance",
          projectId: created,
          revision: 0,
          groupId: null,
          icon: "rocket",
        },
      });

      const directory = {
        revision: 1,
        groups: [],
        appearances: [{ projectId: created, revision: 1, groupId: null, icon: "rocket" }],
      };

      scene
        .resolve(arrange, Message.SavedDirectory({ revision: 1 }))
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", { ...snapshot, directory });
      assert(locked(scene.model));
      scene
        .loaded("projects", {
          ...snapshot,
          directory,
          projects: [
            ...snapshot.projects,
            {
              projectId: created,
              name: rename ? "Shoots" : "Seedlings",
              revision: rename ? 2 : 1,
              links: [],
              references: [],
            },
          ],
        })
        .resolve(HtmlCommand.Focus, { found: true });
      assert.equal(scene.model.projectId, created);
      assert.equal(scene.model.page._tag, "Browse");
      assert(!locked(scene.model));
    },
  );
}

for (const path of [
  "software/projects/APP/list",
  "software/c/projects/APP/issues?filter=mine",
  "core/projects/APP/summary",
]) {
  test("link a Jira project from " + path, () => {
    const scene = HtmlScene.start(Projects, { owner: "tester" })
      .loaded("projects", snapshot)
      .resolve(HtmlCommand.Focus, { found: true })
      .click("Add service")
      .resolve(HtmlCommand.Focus, { found: true })
      .type(HtmlLocator.role("textbox", { name: "Title" }), "Review")
      .type(
        HtmlLocator.role("textbox", { name: "Jira project or board URL" }),
        "https://garden.atlassian.net/jira/" + path,
      )
      .click("Save service");

    assert.match(pendingChange(scene), {
      _tag: "AddReference",
      target: { _tag: "JiraProject", site: "garden.atlassian.net", key: "APP" },
    });
  });
}

for (const create of [false, true]) {
  test(
    create
      ? "reset after a lost reply checks the newly created project's appearance"
      : "reset after a lost reply checks the edited project's appearance",
    () => {
      const scene = Story.start(Projects, { owner: "tester" })
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true });

      if (create) {
        scene
          .send(Message.Opened({ page: Page.Create({}) }))
          .resolve(HtmlCommand.Focus, { found: true })
          .send(Message.Named({ name: "Seedlings" }));
      } else {
        scene.send(Message.EditProject({ id: projectId }));
      }

      scene.send(Message.ChangedIcon({ icon: "leaf" })).send(Message.SaveDetails());
      let id = projectId;

      if (create) {
        const { command } = Schema.decodeUnknownSync(
          Schema.Struct({ command: ProjectCommand.cases.Create }),
        )(scene.pending[0]?.command.args);

        id = command.projectId;
        scene.resolve(
          save,
          Message.Committed({
            receipt: { projectId: id, commandId: command.commandId, revision: 1, status: "Saved" },
          }),
        );
      }

      scene
        .resolve(
          arrange,
          Message.FailedDirectory({ error: new ProjectError({ reason: "Unavailable" }) }),
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", {
          ...snapshot,
          directory: {
            revision: 1,
            groups: [],
            appearances: [{ projectId: id, revision: 1, groupId: null, icon: "leaf" }],
          },
        })
        .send(Message.ChangedIcon({ icon: null }))
        .send(Message.SaveDetails());
      assert.deepEqual(scene.pending[0]?.command.args, {
        owner: "tester",
        change: { _tag: "SetAppearance", projectId: id, revision: 0, groupId: null, icon: null },
      });
      scene.resolve(
        arrange,
        Message.FailedDirectory({ error: new ProjectError({ reason: "Conflict" }) }),
      );
      assert.equal(scene.model.edit._tag, "Problem");
    },
  );
}
