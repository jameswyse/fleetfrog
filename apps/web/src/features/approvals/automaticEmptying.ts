import { DateTime } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";

import { joined, sentences, trashedContentsNote } from "./removalCopy.ts";
import { notes, trashedRow } from "./removalView.ts";
import { scrollingList } from "./scrollingList.ts";

import type { Html } from "effect/ui/html";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

import type { Phase } from "./approvalCopy.ts";

export type AutomaticEmptying = Extract<ApprovalFindings, { _tag: "EmptyTrashAutomatically" }>;

const goesOn = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium" });

export function copiesGoing({ now, held }: AutomaticEmptying) {
  const due = now.length > 0 ? now : held;

  if (due.length === 0) {
    return "Nothing is old enough to delete yet";
  }

  const size = due.reduce((total, { sizeBytes }) => total + (sizeBytes ?? 0), 0);
  const copies = `${plural(due.length, "copy", "copies")} (${formatBytes(size)})`;

  return now.length > 0
    ? `${copies} will be deleted for good straight away`
    : `${copies} ${held.length === 1 ? "is" : "are"} old enough to delete for good`;
}

export const emptyingNote = ({ days }: AutomaticEmptying) =>
  `From then on, FleetFrog deletes every copy ${days} days after it goes to the Trash, without asking again. You can't undo a deletion.`;

export const settingBefore = ({ was }: AutomaticEmptying) =>
  was === null ? "Copies stay until someone empties the Trash" : `Copies go after ${was} days`;

function offlineNote([machine, ...others]: AutomaticEmptying["offline"]) {
  if (machine === undefined) {
    return false;
  }

  return others.length === 0
    ? `${machine} is offline. Its copies can't go until it reconnects.`
    : `${joined([machine, ...others])} are offline. Their copies can't go until they reconnect.`;
}

function repositoriesOffNote([machine, ...others]: AutomaticEmptying["repositoriesOff"]) {
  if (machine === undefined) {
    return false;
  }

  return others.length === 0
    ? `${machine} has Repositories off, so any copies in its Trash stay until that's turned on.`
    : `${joined([machine, ...others])} have Repositories off, so any copies in their Trash stay until that's turned on.`;
}

export function emptyingLoss<M>(
  h: Html.H<M>,
  { now, held, soon, later, offline, repositoriesOff, days }: AutomaticEmptying,
  revision: string,
  phase: Phase,
) {
  const listed = [...now, ...held, ...soon];

  const section = (heading: string, rows: ReadonlyArray<ReturnType<typeof trashedRow<M>>>) =>
    rows.length > 0 &&
    h.section
      .class("py-1")
      .children(
        h.h3.class("text-xs font-medium text-ink-muted").children(heading),
        h.ul.children(rows),
      );

  return [
    listed.length > 0 &&
      scrollingList(h, "Copies to delete", revision, [
        section(
          "Straight away",
          now.map((item) => trashedRow(h, item, { severalMachines: true })),
        ),
        section(
          "Waiting for their machine",
          held.map((item) => trashedRow(h, item, { severalMachines: true })),
        ),
        section(
          "Within 7 days",
          soon.map((item) =>
            trashedRow(h, item, {
              severalMachines: true,
              ending: `old enough on ${goesOn.format(DateTime.toEpochMillis(item.goesAt))}`,
            }),
          ),
        ),
      ]),
    ...notes(
      h,
      sentences([
        soon.length > 0 &&
          `${plural(soon.length, "more copy", "more copies")} will be old enough within 7 days.`,
        later > 0 &&
          `${plural(later, "more copy", "more copies")} in the Trash ${later === 1 ? "goes" : "go"} later, ${days} days after being trashed.`,
        phase === "Waiting" && listed.length > 0 && trashedContentsNote,
        offlineNote(offline),
        repositoriesOffNote(repositoriesOff),
        "Each copy goes with the branches and stashes inside it. Ones listed separately in the Trash stay.",
        "You can turn this off in Settings > Automation.",
      ]),
    ),
  ];
}
