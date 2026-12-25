import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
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
  ShowedAll: {},
  Navigated: { selection: Schema.NullOr(RepositorySelection) },
  StartedDrag: { dragged: Dragged },
  EnteredSection: { id: Schema.NullOr(Schema.String) },
  EndedDrag: {},
  ChangedLayout: { edit: GridEdit },
  ChangedPinFocus: { key: Schema.NullOr(RepositoryKey) },
  ChangedPins: { previous: Schema.Array(RepositoryKey) },
  Failed: { error: Schema.String },
  OpenedDialog: { dialog: GridDialog },
  ClosedDialog: {},
});

export function findGridCell(selection: RepositorySelection) {
  return document.querySelector<HTMLButtonElement>(
    `button[data-selection="${CSS.escape(selectionKey(selection))}"]`,
  );
}

export function findSummaryRow(selection: RepositorySelection, section: string | null) {
  const rows = document.querySelectorAll<HTMLButtonElement>(
    `button[data-summary-selection="${CSS.escape(selectionKey(selection))}"]`,
  );

  return [...rows].find((row) => row.dataset.summarySection === section) ?? rows[0];
}

export const pinButton = Html.ref("Pin repository", "button");
const cell = Html.ref("Repository cell", "button");
export const cellRef = (selection: RepositorySelection) => cell.at(selectionKey(selection));
export const groupHeading = Html.ref("Group heading", "button");
export const choose = Html.ref("Choose repositories", "button");
export const dragType = "application/x-fleetfrog-grid";

export const focusRing =
  "outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";
