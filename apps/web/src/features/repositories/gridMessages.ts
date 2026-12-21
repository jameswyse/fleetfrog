import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { RepositoryGroup } from "@fleetfrog/protocol/domain/repositoryLayout";

import { Dragged, GridEdit } from "./gridLayout.ts";
import { RepositoryDialog } from "./RepositoryActionMenu.ts";
import { RepositorySelection, selectionKey } from "./RepositorySelection.ts";

export const GroupAction = Schema.Struct({
  group: RepositoryGroup,
  action: Schema.Literals(["Edit", "Delete", "Choose"]),
});

export const GridDialog = Schema.Union([GroupAction, RepositoryDialog]);

export const GridMessage = UiSchema.TaggedEnum({
  Selected: { selection: RepositorySelection },
  Navigated: { selection: Schema.NullOr(RepositorySelection) },
  StartedDrag: { dragged: Dragged },
  EnteredSection: { id: Schema.NullOr(Schema.String) },
  EndedDrag: {},
  ChangedLayout: { edit: GridEdit },
  Failed: { error: Schema.String },
  OpenedDialog: { dialog: GridDialog },
  ClosedDialog: {},
});

export function findGridCell(selection: RepositorySelection | "current") {
  const selector =
    selection === "current"
      ? 'button[data-selection][aria-current="true"]'
      : `button[data-selection="${CSS.escape(selectionKey(selection))}"]`;

  return document.querySelector<HTMLButtonElement>(selector);
}

const cell = Html.ref("Repository cell", "button");
export const cellRef = (selection: RepositorySelection) => cell.at(selectionKey(selection));
export const groupHeading = Html.ref("Group heading", "button");
export const choose = Html.ref("Choose repositories", "button");
export const dragType = "application/x-fleetfrog-grid";

export const focusRing =
  "outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";
