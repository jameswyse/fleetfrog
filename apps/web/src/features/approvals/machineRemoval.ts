import { DateTime } from "effect";

import { dateAndTime } from "#/ui/dateFormats.ts";
import { plural } from "#/ui/plural.ts";

import { purposeLabels } from "../fleet/PurposeSelect.ts";
import { sentences } from "./removalCopy.ts";
import { named, notes } from "./removalView.ts";
import { listRow, scrollingList } from "./scrollingList.ts";

import type { Html } from "effect/ui/html";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

export type MachineRemoval = Extract<ApprovalFindings, { _tag: "RemoveMachine" }>;

export const removalNote = ({ machine }: MachineRemoval) =>
  `You can't undo this. To use ${machine} with FleetFrog again, you have to pair it again. It then starts with the default settings, including collecting sessions from every coding agent.`;

export function machineFacts({ machine, hostname, online, lastSeenAt }: MachineRemoval) {
  const lastSeen = lastSeenAt === null ? "Never" : dateAndTime.format(DateTime.toDate(lastSeenAt));

  return [
    ["Machine", machine],
    ["Hostname", hostname],
    ["Last seen", online ? "Online now" : lastSeen],
  ] as const;
}

export function machineLoss<M>(h: Html.H<M>, removal: MachineRemoval, revision: string) {
  const { purpose, group, links, repoFolders, archiveFolder, copies, repositories } = removal;

  const settings: ReadonlyArray<readonly [string, string]> = [
    ...(purpose === null ? [] : [["Purpose", purposeLabels[purpose]] as const]),
    ...(group === null ? [] : [["Group", group] as const]),
    ...links.map((link) => ["Link", link] as const),
    ...repoFolders.map((folder) => ["Repo folder", folder] as const),
    ...(archiveFolder === null ? [] : [["Archive folder", archiveFolder] as const]),
  ];

  return [
    settings.length > 0 &&
      scrollingList(h, "Settings to delete", revision, [
        h.ul.children(settings.map(([note, value]) => listRow(h, { name: named(h, value), note }))),
      ]),
    ...notes(
      h,
      sentences([
        copies > 0 &&
          `Repos stops listing its ${plural(copies, "copy", "copies")} of ${plural(repositories, "repo")}.`,
        "Its agent is disconnected. Every file on the machine stays, and so do sessions already collected.",
      ]),
    ),
  ];
}
