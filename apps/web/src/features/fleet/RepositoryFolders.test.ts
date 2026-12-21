import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { SaveState } from "../settings/useAutoSave.ts";
import { CreateFolder, Creation } from "./CreateFolder.ts";
import { RepositoryFolders, SaveRoots, FolderMessage } from "./RepositoryFolders.ts";
import { machine, unconfirmed } from "./testFleet.ts";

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
        roots: ["~/Code", "~/New"],
        added: "~/New",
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
    .expectExact(SaveRoots.make({ machineId: machine.id, roots: [], added: null, create: null }));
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
