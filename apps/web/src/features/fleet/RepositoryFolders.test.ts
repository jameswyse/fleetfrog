import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { SaveState } from "#/ui/SaveState.ts";

import { CreateFolder, Creation } from "./CreateFolder.ts";
import { RepositoryFolders, SaveRoots, FolderMessage } from "./RepositoryFolders.ts";
import { machine, unconfirmed } from "./testFleet.ts";

test("a linked folder counts repositories under its target", () => {
  const scene = HtmlScene.start(RepositoryFolders, {
    machine: {
      ...machine,
      discoveryRoots: [{ path: "~/Code", resolvedPath: "/volume", status: "Folder" }],
    },
    receivedAt: machine.pairedAt,
    repositoryPaths: [["/volume/team/backend"]],
  });

  assert(scene.query(Locator.text("1 repository")));
});

test("a rejected folder change restores the draft and the original default", () => {
  const story = Story.start(RepositoryFolders, {
    machine,
    receivedAt: machine.pairedAt,
    repositoryPaths: [],
  })
    .send(FolderMessage.ChangedDraft({ value: "~/New" }))
    .send(FolderMessage.SubmittedFolder());

  story
    .expectExact(
      SaveRoots.make({
        machineId: machine.id,
        action: "Add",
        path: "~/New",
        create: { path: "~/New", attempt: 1 },
      }),
    )
    .emitted(SaveState.Saving())
    .next(
      SaveRoots,
      FolderMessage.FinishedSaving({
        added: "~/New",
        creating: null,
        state: SaveState.Failed({ message: unconfirmed }),
      }),
    )
    .emitted(SaveState.Failed({ message: unconfirmed }))
    .end(SaveRoots)
    .expectNone();
  assert.deepEqual(story.model.submitted, []);
  assert.equal(story.model.draft, "~/New");
});

test("a duplicate repository folder keeps the input available for correction", () => {
  const scene = HtmlScene.start(RepositoryFolders, {
    machine,
    receivedAt: machine.pairedAt,
    repositoryPaths: [],
  });

  scene
    .type(HtmlLocator.role("textbox", { name: "New repository folder" }), "  ~/Code ")
    .submit(Locator.tag("form"))
    .resolve(HtmlCommand.Focus, { found: true })
    .expectNone();
  assert(scene.query(Locator.text("already in the list")));
});

test("a folder report that arrives before the save reply shows both admins' additions", () => {
  const props = {
    machine,
    receivedAt: machine.pairedAt,
    repositoryPaths: [],
  };

  const scene = HtmlScene.start(RepositoryFolders, props)
    .type(HtmlLocator.role("textbox", { name: "New repository folder" }), "~/One")
    .submit(Locator.tag("form"))
    .emitted(SaveState.Saving())
    .expectExact(SaveRoots)
    .props({
      ...props,
      machine: {
        ...machine,
        discoveryRoots: ["~/Code", "~/Two", "~/One"].map((path) => ({ path, status: null })),
      },
    })
    .next(
      SaveRoots,
      FolderMessage.FinishedSaving({
        added: "~/One",
        creating: null,
        state: SaveState.Saved(),
      }),
    )
    .emitted(SaveState.Saved())
    .end(SaveRoots);

  assert(scene.query(Locator.text("~/Two")));
  assert(scene.query(Locator.text("~/One")));
});

const folders = (paths: readonly string[]) => ({
  machine: { ...machine, discoveryRoots: paths.map((path) => ({ path, status: null })) },
  receivedAt: machine.pairedAt,
  repositoryPaths: [],
});

test("a newer default reported before the save reply stays selected", () => {
  const scene = HtmlScene.start(RepositoryFolders, folders(["/a", "/b", "/c"]))
    .click(HtmlLocator.role("button", { name: "Make /b the default" }))
    .emitted(SaveState.Saving())
    .resolve(HtmlCommand.Focus, { found: true })
    .expectExact(SaveRoots)
    .props(folders(["/c", "/b", "/a"]))
    .next(
      SaveRoots,
      FolderMessage.FinishedSaving({ added: null, creating: null, state: SaveState.Saved() }),
    )
    .emitted(SaveState.Saved())
    .end(SaveRoots);

  assert(scene.query(HtmlLocator.role("button", { name: "Make /b the default" })));
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Make /c the default" })), undefined);
});

test("a combined report can match an earlier default after two selections", () => {
  const scene = HtmlScene.start(RepositoryFolders, folders(["/a", "/b", "/c"]));

  for (const path of ["/b", "/c"]) {
    scene
      .click(HtmlLocator.role("button", { name: "Make " + path + " the default" }))
      .emitted(SaveState.Saving())
      .resolve(HtmlCommand.Focus, { found: true })
      .next(
        SaveRoots,
        FolderMessage.FinishedSaving({ added: null, creating: null, state: SaveState.Saved() }),
      )
      .emitted(SaveState.Saved())
      .end(SaveRoots);
  }

  scene.props(folders(["/b", "/a", "/c"]));
  assert(scene.query(HtmlLocator.role("button", { name: "Make /c the default" })));
  assert.equal(scene.query(HtmlLocator.role("button", { name: "Make /b the default" })), undefined);
});

test("undoing an addition before a report does not hide a later addition", () => {
  const scene = HtmlScene.start(RepositoryFolders, folders(["/a"]))
    .type(HtmlLocator.role("textbox", { name: "New repository folder" }), "/b")
    .submit(Locator.tag("form"))
    .emitted(SaveState.Saving())
    .next(
      SaveRoots,
      FolderMessage.FinishedSaving({ added: "/b", creating: null, state: SaveState.Saved() }),
    )
    .emitted(SaveState.Saved())
    .end(SaveRoots)
    .click(HtmlLocator.role("button", { name: "Remove /b" }))
    .emitted(SaveState.Saving())
    .resolve(HtmlCommand.Focus, { found: true })
    .next(
      SaveRoots,
      FolderMessage.FinishedSaving({ added: null, creating: null, state: SaveState.Saved() }),
    )
    .emitted(SaveState.Saved())
    .end(SaveRoots)
    .props(folders(["/a", "/b"]));

  assert(scene.query(HtmlLocator.role("button", { name: "Remove /b" })));
});

test("a delayed folder report cannot undo a later removal", () => {
  const props = (paths: ReadonlyArray<string>) => ({
    machine: {
      ...machine,
      discoveryRoots: paths.map((path) => ({ path, status: "Folder" as const })),
    },
    receivedAt: machine.pairedAt,
    repositoryPaths: [],
  });

  const story = Story.start(RepositoryFolders, props(["/a", "/b", "/c"]));

  for (const path of ["/a", "/b"]) {
    story
      .send(FolderMessage.RemovedFolder({ path }))
      .emitted(SaveState.Saving())
      .resolve(HtmlCommand.Focus, { found: true })
      .next(
        SaveRoots,
        FolderMessage.FinishedSaving({ state: SaveState.Saved(), added: null, creating: null }),
      )
      .emitted(SaveState.Saved())
      .end(SaveRoots);
  }

  story
    .props(props(["/b", "/c"]))
    .send(FolderMessage.RemovedFolder({ path: "/c" }))
    .emitted(SaveState.Saving())
    .resolve(HtmlCommand.Focus, { found: true })
    .expectExact(
      SaveRoots.make({ machineId: machine.id, action: "Remove", path: "/c", create: null }),
    );
  story.next(
    SaveRoots,
    FolderMessage.FinishedSaving({ state: SaveState.Saved(), added: null, creating: null }),
  );
  assert.deepEqual(story.model.submitted.at(-1), []);
});

test("a folder that goes missing again can be recreated", () => {
  const props = (status: "Missing" | "Folder") => ({
    machine: { ...machine, discoveryRoots: [{ path: "~/Code", status }] },
    receivedAt: machine.pairedAt,
    repositoryPaths: [],
  });

  const button = HtmlLocator.role("button", { name: "Create ~/Code" });

  const scene = HtmlScene.start(RepositoryFolders, props("Missing"))
    .click(button)
    .resolve(CreateFolder, { path: "~/Code", attempt: 1, creation: Creation.Created() })
    .props(props("Folder"))
    .props(props("Missing"));

  assert(scene.query(button));
});
