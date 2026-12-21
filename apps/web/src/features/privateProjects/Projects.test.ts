import { Cause, Schema } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Conflict, Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { History } from "../history/History.ts";
import { detailsPage } from "./detailsPage.ts";
import { Message, Page, locked, Submission } from "./directoryModel.ts";
import { Save, Arrange } from "./projectCommands.ts";
import { ProjectEditor } from "./ProjectEditor.ts";
import { ProjectLinks } from "./ProjectLinks.ts";
import { ProjectList } from "./ProjectList.ts";
import { Projects } from "./Projects.ts";
import { draft } from "./referenceDraft.ts";
import { RepositoryPicker } from "./RepositoryPicker.ts";
import { snapshot, other } from "./testProjects.ts";

const orchard = { name: "Orchard", projectId: other, revision: 1, links: [], references: [] };

function details(name: string, icon: string | null, groupId: string | null) {
  return Message.Submitted({ submission: Submission.Details({ name, icon, groupId }) });
}

test("after history fails, returning to a refused project keeps the previous draft hidden", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectLinks, {
      _tag: "Opened",
      page: Page.Reference({ value: { ...draft(), label: "Greenhouse" } }),
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Browse sessions")
    .childFailure(History, Cause.die("History failed"));

  assert(scene.query(HtmlLocator.role("alert")));
  scene.click("Back to project").loadFailed("projects", new Denied());
  assert.equal(scene.query(HtmlLocator.role("textbox")), undefined);
  assert.equal(scene.query(Locator.text("Orchard")), undefined);
  assert(scene.query(Locator.text("don't have access")));
});

function pendingChange(scene: HtmlScene.Steps<typeof Projects>) {
  const args = scene.pending[0]?.command.args;

  return Schema.decodeUnknownSync(Schema.Struct({ command: ProjectCommand }))(args).command;
}

test("linking repositories retries the same command and reports a partial result", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectLinks, { _tag: "Opened", page: Page.LinkMany() })
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(RepositoryPicker, other, {
      _tag: "Submitted",
      submission: Submission.Links({
        keys: ["remote:example.test/api", "remote:example.test/app"],
      }),
    });

  const first = pendingChange(scene);
  assert.match(first, { _tag: "Link", projectId: other, key: "remote:example.test/api" });
  scene
    .resolve(
      Save,
      Message.Failed({ command: first, error: { _tag: "ProjectNotVisible", projectId: other } }),
    )
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(Locator.text("project list is catching up")));
  scene.click(HtmlLocator.role("button", { name: "Retry" }));
  assert.deepEqual(pendingChange(scene), first);
  scene.resolve(
    Save,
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
  scene.resolve(Save, Message.Failed({ command: second, error: new Conflict() }));
  const warning = Locator.text("Some repositories couldn’t be linked");
  assert(scene.query(warning));
  scene.resolve(HtmlCommand.Focus, { found: true }).childEmit(ProjectLinks, {
    _tag: "ChangedFeedback",
    edit: { _tag: "Clipboard", success: true },
  });
  assert(scene.query(warning));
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
    .childEmit(ProjectEditor, "Create", { _tag: "Cancelled" })
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("button", { name: "Create project" })));
});

test("deleting the last project waits for the directory to catch up", () => {
  const one = { ...snapshot, projects: snapshot.projects.slice(0, 1) };

  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", one)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(scene.pending.length, 0);
  scene.click(HtmlLocator.role("button", { name: "Delete project" }));
  const command = pendingChange(scene);
  assert(command._tag === "Delete");
  assert.equal(command.projectId, other);
  assert.equal(command.revision, 1);
  scene.resolve(
    Save,
    Message.Committed({
      receipt: {
        commandId: command.commandId,
        projectId: other,
        revision: 2,
        status: "CatchingUp",
      },
    }),
  );
  assert(scene.query(Locator.text("Waiting for the project list")));
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(scene.query(Locator.tag("aside")), undefined);
  scene.click("Create project");
  assert(scene.query(HtmlLocator.role("heading", { name: "Create project" })));
});

test("deleting a project elsewhere releases the view waiting for a rename", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", details("Greenhouse", null, null));

  const command = pendingChange(scene);
  scene
    .resolve(
      Save,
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
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit);

  const command = pendingChange(scene);
  scene.resolve(Save, Message.Failed({ command, error: new Conflict() }));
  assert.equal(scene.query(submit), undefined);
  assert(scene.query(Locator.text("Cancel and review")));
});

test("cancelling creation after the original project disappeared selects a remaining project", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectList, { _tag: "Opened", page: Page.Create({ groupId: null }) })
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects: snapshot.projects.slice(1) })
    .childEmit(ProjectEditor, "Create", { _tag: "Cancelled" });

  assert(scene.query(HtmlLocator.role("heading", { name: "Orchard" })));
});

test("first creation focuses the project when it appears", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Create project")
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectEditor, "Create", details("Greenhouse", null, null));

  const { commandId, projectId: createdId } = pendingChange(scene);
  scene
    .resolve(
      Save,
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
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
    .resolve(HtmlCommand.Focus, { found: true })
    .click(submit);

  const command = pendingChange(scene);
  scene
    .resolve(Save, Message.Failed({ command, error: new ProjectsUnavailable() }))
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", {
      ...snapshot,
      projects: snapshot.projects.map((p) => ({ ...p, revision: 2 })),
    });
  assert.equal(scene.query(HtmlLocator.role("alert")), undefined);
  scene.click(HtmlLocator.role("button", { name: "Retry" }));
  assert.deepEqual(pendingChange(scene), command);
});

test("moving a project to a group releases the editor once the new directory arrives", () => {
  const group = { id: other, revision: 1, name: "Garden", color: null, icon: null };

  const scene = Story.start(Projects, { owner: "tester" })
    .loaded("projects", {
      ...snapshot,
      directory: { revision: 1, groups: [group], appearances: [] },
    })
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.Opened({ page: detailsPage(snapshot, orchard) }))
    .send(details("Orchard", null, other))
    .resolve(Arrange, Message.SavedDirectory({ revision: 2 }))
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

test("a new project waits for its group and icon before opening", () => {
  const group = { id: other, revision: 1, name: "Garden", color: null, icon: null };
  const directory = { revision: 1, groups: [group], appearances: [] };

  const scene = Story.start(Projects, { owner: "tester" })
    .loaded("projects", { ...snapshot, projects: [], directory })
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.Opened({ page: Page.Create({ groupId: null }) }))
    .resolve(HtmlCommand.Focus, { found: true })
    .send(details("Seedlings", "leaf", other));

  const { commandId, projectId: created } = Schema.decodeUnknownSync(
    Schema.Struct({ command: ProjectCommand.cases.Create }),
  )(scene.pending[0]?.command.args).command;

  scene.resolve(
    Save,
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
    .resolve(Arrange, Message.SavedDirectory({ revision: 2 }))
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

for (const rename of [false, true]) {
  test(
    rename
      ? "renaming during a retry preserves the pending icon"
      : "retrying with a different icon opens the project once it appears",
    () => {
      const scene = Story.start(Projects, { owner: "tester" })
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .send(Message.Opened({ page: Page.Create({ groupId: null }) }))
        .resolve(HtmlCommand.Focus, { found: true })
        .send(details("Seedlings", "leaf", null));

      const { commandId, projectId: created } = Schema.decodeUnknownSync(
        Schema.Struct({ command: ProjectCommand.cases.Create }),
      )(scene.pending[0]?.command.args).command;

      scene
        .resolve(
          Save,
          Message.Committed({
            receipt: { commandId, projectId: created, revision: 1, status: "CatchingUp" },
          }),
        )
        .resolve(Arrange, Message.FailedDirectory({ error: new ProjectsUnavailable() }))
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", snapshot);
      assert.equal(scene.model.edit._tag, "Problem");
      scene.send(details(rename ? "Shoots" : "Seedlings", "rocket", null));

      if (rename) {
        const { command } = Schema.decodeUnknownSync(
          Schema.Struct({ command: ProjectCommand.cases.Rename }),
        )(scene.pending[0]?.command.args);

        assert.equal(command.projectId, created);
        scene.resolve(
          Save,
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
        .resolve(Arrange, Message.SavedDirectory({ revision: 1 }))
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
          .send(Message.Opened({ page: Page.Create({ groupId: null }) }))
          .resolve(HtmlCommand.Focus, { found: true });
      } else {
        scene.send(Message.Opened({ page: detailsPage(snapshot, orchard), projectId: other }));
      }

      scene.send(details(create ? "Seedlings" : "Orchard", "leaf", null));
      let id = other;

      if (create) {
        const { command } = Schema.decodeUnknownSync(
          Schema.Struct({ command: ProjectCommand.cases.Create }),
        )(scene.pending[0]?.command.args);

        id = command.projectId;
        scene.resolve(
          Save,
          Message.Committed({
            receipt: { projectId: id, commandId: command.commandId, revision: 1, status: "Saved" },
          }),
        );
      }

      scene
        .resolve(Arrange, Message.FailedDirectory({ error: new ProjectsUnavailable() }))
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", {
          ...snapshot,
          directory: {
            revision: 1,
            groups: [],
            appearances: [{ projectId: id, revision: 1, groupId: null, icon: "leaf" }],
          },
        })
        .send(details(create ? "Seedlings" : "Orchard", null, null));
      assert.deepEqual(scene.pending[0]?.command.args, {
        owner: "tester",
        change: { _tag: "SetAppearance", projectId: id, revision: 0, groupId: null, icon: null },
      });
      scene.resolve(Arrange, Message.FailedDirectory({ error: new Conflict() }));
      assert.equal(scene.model.edit._tag, "Problem");
    },
  );
}

test("copying a second path clears the previous confirmation while it is pending", () => {
  const scene = HtmlScene.start(Projects, { owner: "tester" })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectLinks, {
      _tag: "ChangedFeedback",
      edit: { _tag: "Clipboard", success: true },
    });

  const confirmation = Locator.text("Path copied.");
  assert(scene.query(confirmation));

  const links = Story.start(ProjectLinks, {
    snapshot,
    projectId: other,
    managing: false,
    blocked: false,
  }).send({ _tag: "RequestedCopy", path: "/work/tools" });

  const pending = links.current.emitted[0];
  assert(pending);
  scene.childEmit(ProjectLinks, pending);
  assert.equal(scene.query(confirmation), undefined);
});
