import { DateTime } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { keepTextMenu } from "#/ui/keepTextMenu.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";

import { TrackGroupDrag } from "../groups/groupDrag.ts";
import { revealSearch } from "../overview/revealSearch.ts";
import { noText } from "../sessions/sessionList.ts";
import { orchard, snapshot, workshop } from "../sessions/testSessions.ts";
import { EditItem } from "./folders/EditItem.ts";
import { MoveItemDialog } from "./folders/MoveItemDialog.ts";
import { LibraryGroup } from "./groups/LibraryGroup.ts";
import { dragsAs, dropPlace } from "./libraryDrag.ts";
import { LibraryOverview } from "./LibraryOverview.ts";
import { listing, orchardItems } from "./testLibrary.ts";

const menuAround = (depth: "projects" | "items") =>
  Locator.make(`the menu for ${depth}`, (root) =>
    Locator.all(root, Locator.className("contents"))
      .filter((area) => Locator.query(area, Locator.attr("data-sortable-list", "results")))
      .slice(depth === "projects" ? 0 : 1)
      .slice(0, 1),
  );

test("a move that finishes in the background leaves a dialog opened since then alone", () => {
  const [lid, report] = orchardItems.map(listing);
  assert(lid && report);

  const scene = HtmlScene.start(LibraryOverview, {
    owner: "tester",
    overview: AppRoute.Library(),
    shown: true,
    text: noText,
    project: null,
  })
    .loaded("projects", snapshot)
    .loaded("day", { today: "2026-09-01", zone: DateTime.zoneMakeLocal() })
    .loaded("preferences", defaultPreferences)
    .loaded("counts", [
      { kind: "document", project: orchard, folder: null, machine: null, items: 2 },
    ])
    .keepPending("icons")
    .keepPending("status")
    .keepPending("archived")
    .expectMount(revealSearch())
    .expectMount(menuAround("projects"), keepTextMenu())
    .expectMount(menuAround("items"), keepTextMenu())
    .expectMount(keepRowFocus());

  const { "data-sortable-list": list } = dropPlace({ shownIn: "list", project: workshop }, null);

  scene
    .mounted(TrackGroupDrag, {
      _tag: "Dropped",
      id: dragsAs(lid),
      from: { list: "results", index: 0 },
      to: { list, index: 0 },
    })
    .keepPending(EditItem)
    .childEmit(LibraryGroup, orchard, {
      _tag: "Requested",
      request: { action: "Move", item: report },
    });

  scene.resolve(EditItem, { _tag: "Changed" });
  const finishMove = () => scene.childEmit(MoveItemDialog, "move", { _tag: "Moved" });
  finishMove();
  assert.throws(finishMove, /MoveItemDialog/);
});
