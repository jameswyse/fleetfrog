import { plural } from "#/ui/plural.ts";

import { chosenOn, isSelectable } from "./chosenT3Changes.ts";
import { describeUpdate } from "./t3ProjectCopy.ts";

import type { Html } from "effect/ui/html";

import type {
  PlannedT3Change,
  PlannedT3Project,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

type MachineChanges = PlannedT3Project["machines"][number];

function describeProject(change: PlannedT3Change) {
  if (change._tag === "Add") {
    return change.folders.length > 1
      ? `Add project with ${plural(change.folders.length, "folder")}`
      : "Add project";
  }

  return change._tag === "Update" ? describeUpdate(change) : null;
}

function describeArchives({ changes }: MachineChanges, chosen: ReadonlySet<PlannedT3Change>) {
  const old = changes.filter((change) => change._tag === "Archive");
  const selectable = old.filter(isSelectable);
  const ticked = selectable.filter((change) => chosen.has(change)).length;
  const waiting = old.length - selectable.length;
  const all = plural(selectable.length, "old project");

  const archived =
    ticked === 0
      ? "Keep " + all
      : `Archive ${ticked < selectable.length ? `${ticked} of ` : ""}${all}`;

  return [
    selectable.length > 0 && archived,
    waiting > 0 && `${plural(waiting, "old project")} must wait`,
  ].filter((line) => line !== false);
}

export const crossedOut = <M>(h: Html.H<M>, text: string) => [
  h.span.class("sr-only").children("Not selected: "),
  h.span.class("line-through").children(text),
];

export function machineCell<M>(
  h: Html.H<M>,
  machine: MachineChanges,
  flipped: ReadonlySet<string>,
) {
  const chosen = new Set<PlannedT3Change>(chosenOn(machine, flipped));

  return [
    ...machine.changes.flatMap((change) => {
      const text = describeProject(change);

      if (text === null) {
        return [];
      }

      return chosen.has(change)
        ? h.span.key("project").class("block").children(text)
        : h.span.key("project").class("block text-ink-muted").children(crossedOut(h, text));
    }),
    ...describeArchives(machine, chosen).map((line) =>
      h.span.key(line).class("block text-ink-muted").children(line),
    ),
    machine.changes.some(({ _tag }) => _tag === "FolderTaken") &&
      h.span.key("taken").class("block text-ink-muted").children("Can't add project"),
  ];
}
