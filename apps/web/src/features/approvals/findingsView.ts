import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";

import { howItIsLost, whatGoes, whatStays, type Phase } from "./approvalCopy.ts";
import { emptyingLoss, settingBefore } from "./automaticEmptying.ts";
import { machineFacts, machineLoss } from "./machineRemoval.ts";
import { copyLoss, trashLoss, worktreeLoss } from "./removalView.ts";
import { code, listRow, scrollingList } from "./scrollingList.ts";

import type { View } from "effect/ui";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

type Findings<Tag extends ApprovalFindings["_tag"]> = Extract<ApprovalFindings, { _tag: Tag }>;
type Child<M, R = never> = View.Children<M, R>[number];

export const lossHeading = Html.ref("What goes", "h2");

export const linkClass =
  "font-medium text-accent-text underline-offset-4 hover:underline pointer-coarse:py-2";

const fileKinds = {
  Added: "Added",
  Changed: "Changed",
  Deleted: "Deleted",
  Renamed: "Renamed",
  Untracked: "Untracked",
  UntrackedFolder: "Folder and its contents",
} satisfies Record<Findings<"Discard">["files"][number]["kind"], string>;

export function facts<M, R>(h: Html.H<M>, rows: ReadonlyArray<readonly [string, Child<M, R>]>) {
  return h.div
    .class("@container")
    .children(
      h.dl
        .class("grid gap-x-4 gap-y-1.5 @min-[14rem]:grid-cols-[auto_minmax(0,1fr)]")
        .children(
          rows.flatMap(([name, value]) => [
            h.dt.class("text-ink-muted").children(name),
            h.dd.children(value),
          ]),
        ),
    );
}

const fileRows = <M>(h: Html.H<M>, { files }: Findings<"Discard">) =>
  files.map(({ path, kind, isNew }) =>
    listRow(h, {
      name: h.span
        .attr("translate", "no")
        .class(`min-w-0 grow basis-28 break-all ${code}`)
        .children(path),
      note: fileKinds[kind],
      isNew,
    }),
  );

const versionRows = <M>(h: Html.H<M>, { versions }: Findings<"DeleteLibraryItem">) =>
  versions.map(({ version, file, files, size, trashed, isNew }) =>
    listRow(h, {
      name: h.span
        .class("min-w-0 grow basis-28")
        .children(
          `Version ${version}, ${file}${files > 1 ? ` and ${plural(files - 1, "more file")}` : ""}`,
        ),
      note: `${formatBytes(size)}${trashed ? ", in the Trash" : ""}`,
      isNew,
    }),
  );

function records<M>(h: Html.H<M>, { records: pointing }: Findings<"DeleteLibraryItem">) {
  if (pointing.length === 0) {
    return null;
  }

  const count = (kind: (typeof pointing)[number]["kind"]) =>
    pointing.filter((record) => record.kind === kind).length;

  const kinds = [
    count("result") > 0 && plural(count("result"), "result"),
    count("decision") > 0 && plural(count("decision"), "decision"),
  ].filter((text) => text !== false);

  return h.div.children(
    h.p.children(
      `${kinds.join(" and ")} ${pointing.length === 1 ? "points" : "point"} to it and will lose the link:`,
    ),
    h.ul.class("mt-1 list-disc ps-5").children(pointing.map(({ title }) => h.li.children(title))),
  );
}

function details<M>(
  h: Html.H<M>,
  findings: ApprovalFindings,
  revision: string,
  phase: Phase,
): ReadonlyArray<Child<M>> {
  switch (findings._tag) {
    case "Discard":
      return [
        findings.files.length > 0 &&
          scrollingList(h, "Files to discard", revision, [h.ul.children(fileRows(h, findings))]),
        h.p.children(whatStays(findings)),
      ];
    case "DeleteLibraryItem":
      return [
        scrollingList(h, "Versions to erase", revision, [h.ul.children(versionRows(h, findings))]),
        records(h, findings),
      ];
    case "DeleteCopy":
      return copyLoss(h, findings, revision);
    case "RemoveWorktree":
      return worktreeLoss(h, findings, revision);
    case "EmptyTrash":
      return trashLoss(h, findings, revision, phase);
    case "EmptyTrashAutomatically":
      return emptyingLoss(h, findings, revision, phase);
    case "RemoveMachine":
      return machineLoss(h, findings, revision);

    default: {
      const _exhaustive: never = findings;

      return _exhaustive;
    }
  }
}

export function whatIsLost<M>(
  h: Html.H<M>,
  findings: ApprovalFindings,
  revision: string,
  phase: Phase,
) {
  const how = howItIsLost(findings);

  return [
    h.div.children(
      h.h2
        .ref(lossHeading)
        .attr("tabindex", "-1")
        .class("text-base font-semibold outline-none")
        .children(whatGoes(findings, phase)),
      how !== null &&
        h.p.class(`mt-1 ${findings._tag === "Discard" ? "text-ink-muted" : ""}`).children(how),
    ),
    ...details(h, findings, revision, phase),
  ];
}

export function whereItIs<M>(
  h: Html.H<M>,
  findings: ApprovalFindings,
  name: string,
  phase: Phase,
): ReadonlyArray<readonly [string, Child<M>]> {
  if (findings._tag === "DeleteLibraryItem") {
    return [
      [
        "Item",
        phase === "Waiting"
          ? h.a
              .attrs({
                href: AppRoute.LibraryItem.href({ params: { item: findings.item } }),
                target: "_blank",
              })
              .class(linkClass)
              .children(name)
          : name,
      ],
    ];
  }

  if (findings._tag === "EmptyTrash") {
    const machines = [...new Set(findings.items.map(({ machine }) => machine))];
    const size = findings.items.reduce((total, { sizeBytes }) => total + (sizeBytes ?? 0), 0);

    return [
      [machines.length === 1 ? "Machine" : "Machines", machines.join(", ")],
      ...(size > 0 ? [["Size", formatBytes(size)] as const] : []),
    ];
  }

  if (findings._tag === "EmptyTrashAutomatically") {
    return [["Setting before", settingBefore(findings)]];
  }

  if (findings._tag === "RemoveMachine") {
    return machineFacts(findings);
  }

  const { machine, path } = findings;

  const folder: ReadonlyArray<readonly [string, Child<M>]> = [
    ["Machine", machine],
    ["Folder", h.span.attr("translate", "no").class(code).children(path)],
  ];

  if (findings._tag === "DeleteCopy") {
    return [...folder, ["Size", formatBytes(findings.sizeBytes)]];
  }

  if (findings._tag === "RemoveWorktree") {
    return folder;
  }

  const { branch, switchTo } = findings;

  return [
    ...folder,
    [
      switchTo === null ? "Branch" : "Branch now",
      branch === null
        ? "Not on a branch"
        : h.span.attr("translate", "no").class(code).children(branch),
    ],
  ];
}
