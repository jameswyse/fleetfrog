import { DateTime } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";

import {
  changesNote,
  copyNotes,
  foundHeadings,
  trashedNote,
  trashNotes,
  worktreeNotes,
  type Copy,
  type Trash,
  type Worktree,
} from "./removalCopy.ts";
import { code, listRow, scrollingList } from "./scrollingList.ts";

import type { Html } from "effect/ui/html";

import type { FoundItems, TrashedItem } from "@fleetfrog/protocol/dashboard/approvals";

import type { Phase } from "./approvalCopy.ts";

const trashedAt = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" });

export const named = <M>(
  h: Html.H<M>,
  name: string,
  basis: "basis-28" | "basis-full" = "basis-28",
) =>
  h.span
    .attr("translate", "no")
    .class(`min-w-0 grow ${basis} wrap-anywhere ${code}`)
    .children(name);

export const notes = <M>(h: Html.H<M>, lines: ReadonlyArray<string>) =>
  lines.map((line) => h.p.children(line));

function itemNote({ commits, sizeBytes }: FoundItems["items"][number]) {
  if (commits !== undefined) {
    return plural(commits, "commit");
  }

  return sizeBytes === undefined ? "" : formatBytes(sizeBytes);
}

export function groups<M>(h: Html.H<M>, found: ReadonlyArray<FoundItems>) {
  return found.map(({ kind, items, total }) =>
    h.section.class("py-1").children(
      h.h3.class("text-xs font-medium text-ink-muted").children(foundHeadings[kind]),
      h.ul.children(
        items.map((item) =>
          listRow(h, { name: named(h, item.name), note: itemNote(item), isNew: item.isNew }),
        ),
        total > items.length &&
          h.li
            .class("py-1 text-ink-muted")
            .children(`and ${(total - items.length).toLocaleString()} more`),
      ),
    ),
  );
}

export function copyLoss<M>(h: Html.H<M>, copy: Copy, revision: string) {
  return [
    copy.lost.length > 0 && scrollingList(h, "What would be lost", revision, groups(h, copy.lost)),
    ...notes(h, copyNotes(copy)),
  ];
}

export function worktreeLoss<M>(h: Html.H<M>, worktree: Worktree, revision: string) {
  return [
    worktree.lost.length > 0 &&
      scrollingList(h, "What would be lost", revision, groups(h, worktree.lost)),
    worktree.changes.length > 0 && h.p.children(changesNote(worktree)),
    worktree.changes.length > 0 &&
      scrollingList(h, "Changes you can get back", revision, groups(h, worktree.changes)),
    ...notes(h, worktreeNotes(worktree)),
  ];
}

export function trashedRow<M>(
  h: Html.H<M>,
  item: TrashedItem,
  {
    severalMachines,
    ending = `trashed ${trashedAt.format(DateTime.toEpochMillis(item.trashedAt))}`,
  }: { readonly severalMachines: boolean; readonly ending?: string },
) {
  return listRow(h, {
    name: named(h, item.name, "basis-full"),
    note: `${trashedNote(item, { severalMachines })}, ${ending}`,
  });
}

export function trashLoss<M>(h: Html.H<M>, trash: Trash, revision: string, phase: Phase) {
  const severalMachines = new Set(trash.items.map(({ machine }) => machine)).size > 1;

  const rows = trash.items.map((item) => trashedRow(h, item, { severalMachines }));

  return [
    scrollingList(h, "Items to delete", revision, [h.ul.children(rows)]),
    ...notes(h, trashNotes(trash, phase)),
  ];
}
