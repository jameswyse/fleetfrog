import { Schema } from "effect";
import { Router } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { editorHistory } from "#/ui/editorHistory.ts";
import { Conflict, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { detailsPage } from "./detailsPage.ts";
import { Message, Page, locked, Submission } from "./directoryModel.ts";
import { Save, Arrange } from "./projectCommands.ts";
import { ProjectEditor } from "./ProjectEditor.ts";
import { ProjectResources } from "./ProjectResources.ts";
import { Projects } from "./Projects.ts";
import { ProjectsRoute } from "./projectSelection.ts";
import { ProjectSidebar } from "./ProjectSidebar.ts";
import { ProjectsOverview } from "./ProjectsOverview.ts";
import { RepositoryPicker } from "./RepositoryPicker.ts";
import { snapshot, other, projectId } from "./testProjects.ts";

const orchard = { name: "Orchard", projectId: other, revision: 1, links: [], references: [] };

function at(id?: string) {
  return {
    owner: "tester",
    admin: true,
    route: id === undefined ? AppRoute.Projects() : AppRoute.Project({ params: { projectId: id } }),
  };
}

function land<Page extends HtmlScene.Steps<typeof Projects> | Story.Steps<typeof Projects>>(
  page: Page,
  navigation: typeof Router.Push | typeof Router.Replace = Router.Push,
) {
  const pending = page.pending.find(({ command }) => command.name === navigation.key);

  const { route } = Schema.decodeUnknownSync(Schema.Struct({ route: ProjectsRoute }))(
    pending?.command.args,
  );

  page.resolve(navigation, "navigated").props({ ...page.current.props, route });

  return page;
}

function details(name: string, icon: string | null, groupId: string | null) {
  return Message.Submitted({ submission: Submission.Details({ name, icon, groupId }) });
}

function pendingChange(scene: HtmlScene.Steps<typeof Projects>) {
  const args = scene.pending[0]?.command.args;

  return Schema.decodeUnknownSync(Schema.Struct({ command: ProjectCommand }))(args).command;
}

test("repositories that couldn’t be linked leave a warning", () => {
  const scene = HtmlScene.start(Projects, at(other))
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectResources, { _tag: "Opened", page: Page.LinkMany() })
    .expectMount(editorHistory({}))
    .childEmit(RepositoryPicker, other, {
      _tag: "Submitted",
      submission: Submission.Links({
        keys: ["remote:example.test/api", "remote:example.test/app"],
      }),
    });

  const command = pendingChange(scene);
  scene.resolve(Save, Message.Failed({ command, error: new Conflict() }));
  const warning = Locator.text("Some repositories couldn’t be linked");
  assert(scene.query(warning));
});

test("deleting the last project waits for the directory to catch up", () => {
  const one = { ...snapshot, projects: snapshot.projects.slice(0, 1) };

  const scene = HtmlScene.start(Projects, at(other))
    .loaded("projects", one)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" });

  assert.equal(scene.pending.length, 0);
  scene.click(HtmlLocator.role("button", { name: "Delete project" }));
  const command = pendingChange(scene);
  assert(command._tag === "Delete");
  assert.equal(command.projectId, other);
  assert.equal(command.revision, 1);
  scene.resolve(
    Save,
    Message.Committed({
      orderedServices: false,
      receipt: {
        commandId: command.commandId,
        projectId: other,
        revision: 2,
        status: "CatchingUp",
      },
    }),
  );
  assert(scene.query(Locator.text("Updating the project list")));
  scene
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects: [] });
  land(scene, Router.Replace);
  assert.deepEqual(scene.current.props, at());
});

test("deleting a project elsewhere releases the view waiting for a rename", () => {
  const scene = HtmlScene.start(Projects, at(other))
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", details("Greenhouse", null, null));

  const command = pendingChange(scene);
  scene
    .resolve(
      Save,
      Message.Committed({
        orderedServices: false,
        receipt: { projectId: other, commandId: command.commandId, revision: 2, status: "Saved" },
      }),
    )
    .loaded("projects", { ...snapshot, projects: [] });
  assert(!scene.query(Locator.text("Updating the project list")));
  assert(scene.query(Locator.text("This project isn't in your list")));
});

test("a rejected deletion must be reopened before submitting again", () => {
  const submit = HtmlLocator.role("button", { name: "Delete project" });

  const scene = HtmlScene.start(Projects, at(other))
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
    .click(submit);

  const command = pendingChange(scene);
  scene.resolve(Save, Message.Failed({ command, error: new Conflict() }));
  assert.equal(scene.query(submit), undefined);
  assert(scene.query(Locator.text("Cancel and review")));
});

test("a draft of a new project survives another project being deleted elsewhere", () => {
  const scene = HtmlScene.start(Projects, at())
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectsOverview, { _tag: "Opened", page: Page.Create({ groupId: null }) })
    .loaded("projects", { ...snapshot, projects: snapshot.projects.slice(1) });

  assert(scene.query(HtmlLocator.role("dialog", { name: "Create project" })));
});

test("first creation focuses the project when it appears", () => {
  const scene = HtmlScene.start(Projects, at())
    .loaded("projects", { ...snapshot, projects: [] })
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectsOverview, { _tag: "Opened", page: Page.Create({ groupId: null }) })
    .childEmit(ProjectEditor, "Create", details("Greenhouse", null, null));

  const { commandId, projectId: createdId } = pendingChange(scene);
  scene
    .resolve(
      Save,
      Message.Committed({
        orderedServices: false,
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
  land(scene);
  assert(scene.query(HtmlLocator.role("heading", { name: "Greenhouse" })));
  scene.resolve(HtmlCommand.Focus, { found: true });
});

test("a missing delete reply offers retry until the hub confirms the conflict", () => {
  const submit = HtmlLocator.role("button", { name: "Delete project" });

  const scene = HtmlScene.start(Projects, at(other))
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .click("Edit project")
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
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

  const scene = Story.start(Projects, at(other))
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

  const scene = Story.start(Projects, at())
    .loaded("projects", { ...snapshot, projects: [], directory })
    .resolve(HtmlCommand.Focus, { found: true })
    .send(Message.Opened({ page: Page.Create({ groupId: null }) }))
    .send(details("Seedlings", "leaf", other));

  const { commandId, projectId: created } = Schema.decodeUnknownSync(
    Schema.Struct({ command: ProjectCommand.cases.Create }),
  )(scene.pending[0]?.command.args).command;

  assert.match(scene.pending[0]?.command.args, {
    owner: "tester",
    command: { appearance: { groupId: other, revision: 0, icon: "leaf" } },
  });

  const projects = [
    { projectId: created, name: "Seedlings", revision: 1, links: [], references: [] },
  ];

  scene
    .resolve(
      Save,
      Message.SavedDirectory({
        revision: 2,
        receipt: { projectId: created, commandId, revision: 1, status: "Saved" },
      }),
    )
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("projects", { ...snapshot, projects, directory });
  assert(locked(scene.model));
  scene.loaded("projects", {
    ...snapshot,
    projects,
    directory: {
      revision: 2,
      groups: [group],
      appearances: [{ projectId: created, groupId: other, revision: 1, icon: "leaf" }],
    },
  });
  assert.deepEqual(land(scene).current.props, at(created));
  assert.equal(scene.model.page._tag, "Browse");
});

test("a project created from a group's menu opens when the list updates before the reply", () => {
  const group = { id: other, revision: 1, name: "Garden", color: null, icon: null };
  const directory = { revision: 1, groups: [group], appearances: [] };

  const scene = HtmlScene.start(Projects, at(projectId))
    .loaded("projects", { ...snapshot, directory })
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectSidebar, { _tag: "Opened", page: Page.Create({ groupId: group.id }) })
    .childEmit(ProjectEditor, "Create", details("Seedlings", "leaf", group.id));

  const { commandId, projectId: created } = pendingChange(scene);

  scene
    .loaded("projects", {
      ...snapshot,
      projects: [
        ...snapshot.projects,
        { projectId: created, name: "Seedlings", revision: 1, links: [], references: [] },
      ],
      directory: {
        revision: 2,
        groups: [group],
        appearances: [{ projectId: created, groupId: group.id, revision: 1, icon: "leaf" }],
      },
    })
    .resolve(
      Save,
      Message.SavedDirectory({
        revision: 2,
        receipt: { projectId: created, commandId, revision: 1, status: "Saved" },
      }),
    );
  assert.deepEqual(land(scene).current.props, at(created));
});

for (const rename of [false, true]) {
  test(
    rename
      ? "renaming during a retry preserves the pending icon"
      : "retrying with a different icon opens the project once it appears",
    () => {
      const scene = Story.start(Projects, at(other))
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .send(Message.Opened({ page: Page.Create({ groupId: null }) }))
        .send(details("Seedlings", "leaf", null));

      const { commandId, projectId: created } = Schema.decodeUnknownSync(
        Schema.Struct({ command: ProjectCommand.cases.Create }),
      )(scene.pending[0]?.command.args).command;

      const createdReceipt = {
        commandId,
        projectId: created,
        revision: 1,
        status: "CatchingUp" as const,
      };

      scene
        .resolve(
          Save,
          Message.FailedDirectory({ receipt: createdReceipt, error: new ProjectsUnavailable() }),
        )
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", snapshot);
      assert.equal(scene.model.edit._tag, "PartialDetails");
      scene.send(details(rename ? "Shoots" : "Seedlings", "rocket", null));

      const appearance = {
        _tag: "SetAppearance",
        projectId: created,
        revision: 0,
        groupId: null,
        icon: "rocket",
      };

      if (rename) {
        const { command } = Schema.decodeUnknownSync(
          Schema.Struct({ command: ProjectCommand.cases.Rename }),
        )(scene.pending[0]?.command.args);

        assert.equal(command.projectId, created);
        assert.deepEqual(command.appearance, { groupId: null, revision: 0, icon: "rocket" });
        const receipt = { ...createdReceipt, commandId: command.commandId, revision: 2 };
        scene.resolve(Save, Message.SavedDirectory({ revision: 1, receipt }));
      } else {
        assert.deepEqual(scene.pending[0]?.command.args, {
          owner: "tester",
          change: appearance,
          receipt: createdReceipt,
        });
        scene.resolve(Arrange, Message.SavedDirectory({ revision: 1, receipt: createdReceipt }));
      }

      const directory = {
        revision: 1,
        groups: [],
        appearances: [{ projectId: created, revision: 1, groupId: null, icon: "rocket" }],
      };

      scene
        .resolve(HtmlCommand.Focus, { found: true })
        .loaded("projects", { ...snapshot, directory });
      assert(locked(scene.model));
      scene.loaded("projects", {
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
      });
      assert.deepEqual(land(scene).current.props, at(created));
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
      const scene = Story.start(Projects, at(other))
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true });

      if (create) {
        scene.send(Message.Opened({ page: Page.Create({ groupId: null }) }));
      } else {
        scene.send(Message.Opened({ page: detailsPage(snapshot, orchard), projectId: other }));
      }

      scene.send(details(create ? "Seedlings" : "Orchard", "leaf", null));

      const command = create
        ? Schema.decodeUnknownSync(Schema.Struct({ command: ProjectCommand.cases.Create }))(
            scene.pending[0]?.command.args,
          ).command
        : undefined;

      const id = command?.projectId ?? other;

      const saved = command
        ? {
            receipt: {
              projectId: id,
              commandId: command.commandId,
              revision: 1,
              status: "Saved" as const,
            },
          }
        : {};

      const lost = Message.FailedDirectory({ ...saved, error: new ProjectsUnavailable() });

      if (create) {
        scene.resolve(Save, lost);
      } else {
        scene.resolve(Arrange, lost);
      }

      scene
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
        ...saved,
        change: { _tag: "SetAppearance", projectId: id, revision: 0, groupId: null, icon: null },
      });
      scene.resolve(Arrange, Message.FailedDirectory({ ...saved, error: new Conflict() }));
      assert.equal(scene.model.edit._tag, create ? "PartialDetails" : "Problem");
    },
  );
}

for (const refused of [false, true]) {
  test(
    refused
      ? "a refused appearance change after another tab deletes the project closes its editor"
      : "renaming a project that another tab deletes meanwhile doesn't lock the page",
    () => {
      const scene = Story.start(Projects, at(other))
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .send(Message.Opened({ page: detailsPage(snapshot, orchard), projectId: other }))
        .send(details("Upper orchard", "leaf", null))
        .keepPending(Save)
        .loaded("projects", { ...snapshot, projects: snapshot.projects.slice(1) });

      const receipt = {
        projectId: other,
        commandId: "cbbd7dd0-66a4-44d9-bf5f-6f3e0d6d8d4c",
        revision: 2,
        status: "Saved" as const,
      };

      scene.resolve(
        Save,
        refused
          ? Message.FailedDirectory({ receipt, error: new Conflict() })
          : Message.SavedDirectory({ receipt, revision: 1 }),
      );
      assert.equal(scene.model.page._tag, "Browse");
      assert(!locked(scene.model));
    },
  );
}

test("a project's dialogs open over the page they were chosen on, and act on that project", () => {
  const scene = HtmlScene.start(Projects, at(projectId))
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectSidebar, {
      _tag: "Opened",
      page: detailsPage(snapshot, orchard),
      projectId: other,
    });

  assert.deepEqual(scene.pending, []);
  scene
    .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
    .click(HtmlLocator.role("button", { name: "Delete project" }));
  assert.match(pendingChange(scene), { _tag: "Delete", projectId: other });
});

test("Back to another tab of the open project dismisses another project's dialog", () => {
  const scene = HtmlScene.start(Projects, {
    ...at(projectId),
    route: AppRoute.Project({ params: { projectId }, search: { tab: "resources" } }),
  })
    .loaded("projects", snapshot)
    .resolve(HtmlCommand.Focus, { found: true })
    .childEmit(ProjectSidebar, {
      _tag: "Opened",
      page: Page.Delete({ revision: orchard.revision }),
      projectId: other,
    });

  const dialog = HtmlLocator.role("dialog", { name: "Delete project?" });
  assert(scene.query(dialog));
  scene.props(at(projectId));
  assert(!scene.query(dialog));
});

for (const leftFirst of [false, true]) {
  test(
    leftFirst
      ? "a deletion that fails after Back offers no retry on another project"
      : "Back from an unconfirmed deletion offers no retry on another project",
    () => {
      const submit = HtmlLocator.role("button", { name: "Delete project" });

      const scene = HtmlScene.start(Projects, at(other))
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .click("Edit project")
        .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
        .click(submit);

      const lost = Message.Failed({
        command: pendingChange(scene),
        error: new ProjectsUnavailable(),
      });

      if (leftFirst) {
        scene
          .keepPending(Save)
          .props(at(projectId))
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(Save, lost);
      } else {
        scene.resolve(Save, lost).resolve(HtmlCommand.Focus, { found: true }).props(at(projectId));
      }

      assert.equal(scene.query(HtmlLocator.role("button", { name: "Retry" })), undefined);
      assert(scene.query(Locator.text("may not have saved")));
    },
  );
}

for (const removedFirst of [false, true]) {
  test(
    removedFirst
      ? "a lost delete reply after the project disappears returns to the overview"
      : "the project disappearing after a lost delete reply returns to the overview",
    () => {
      const remaining = { ...snapshot, projects: snapshot.projects.slice(1) };

      const scene = HtmlScene.start(Projects, at(other))
        .loaded("projects", snapshot)
        .resolve(HtmlCommand.Focus, { found: true })
        .click("Edit project")
        .childEmit(ProjectEditor, "Details", { _tag: "RequestedDelete" })
        .click(HtmlLocator.role("button", { name: "Delete project" }));

      const lost = Message.Failed({
        command: pendingChange(scene),
        error: new ProjectsUnavailable(),
      });

      if (removedFirst) {
        scene.keepPending(Save).loaded("projects", remaining).resolve(Save, lost);
      } else {
        scene
          .resolve(Save, lost)
          .resolve(HtmlCommand.Focus, { found: true })
          .loaded("projects", remaining);
      }

      assert.deepEqual(land(scene, Router.Replace).current.props, at());
      assert.equal(scene.query(HtmlLocator.role("button", { name: "Retry" })), undefined);
    },
  );
}
