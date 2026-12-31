import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ContextMenuChange } from "#/ui/ContextMenu.ts";
import { BatchRequest } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroup, RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { batchResults } from "../actions/StartBatch.ts";
import { DragEvent } from "../groups/groupDrag.ts";
import { GridEdit, Placement } from "./gridLayout.ts";
import { RepositoryDialog } from "./RepositoryActionMenu.ts";
import { BatchDialog } from "./repositoryBatch.ts";
import { RepositorySelection, selectionKey } from "./RepositorySelection.ts";
import { RescanFleet } from "./rescanFleet.ts";

export const GroupAction = Schema.Struct({
  group: RepositoryGroup,
  action: Schema.Literals(["Edit", "Delete", "Choose"]),
});

const SectionBatch = Schema.Struct({
  action: Schema.Literal("SectionBatch"),
  batch: BatchDialog,
  section: Schema.String,
  title: Schema.String,
  keys: Schema.Array(RepositoryKey),
});

const MachinePull = Schema.Struct({
  action: Schema.Literal("MachinePull"),
  machineId: MachineId,
});

export const GridDialog = Schema.Union([GroupAction, RepositoryDialog, SectionBatch, MachinePull]);

export const GridMessage = UiSchema.TaggedEnum({
  Selected: { selection: RepositorySelection },
  ResetFilters: { hidden: Schema.Boolean },
  ChangedDensity: { compact: Schema.Boolean },
  Navigated: { selection: Schema.NullOr(RepositorySelection) },
  Dragged: { event: DragEvent },
  ChangedActions: { change: ContextMenuChange },
  RequestedBatch: { request: BatchRequest },
  ...batchResults,
  RequestedRescan: { machineId: MachineId },
  RescanAccepted: {},
  RescanFailed: { error: RescanFleet.error },
  RequestedGroup: { repository: RepositoryKey },
  ChangedLayout: { edit: GridEdit },
  Placed: { edit: Placement },
  ChangedPinFocus: { key: Schema.NullOr(RepositoryKey) },
  ChangedSections: { previous: RepositoryLayout },
  Saved: {},
  Failed: { error: Schema.String },
  OpenedDialog: { dialog: GridDialog },
  ClosedDialog: {},
});

export function findGridCell(selection: RepositorySelection) {
  const key = CSS.escape(selectionKey(selection));

  return document.querySelector<HTMLButtonElement>(
    `button[data-selection="${key}"],button[data-aliases~="${key}"]`,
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

export const focusRing =
  "focus-visible:outline-hidden focus-visible:-outline-offset-2 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset";
