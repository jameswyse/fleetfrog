import { Predicate } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel, projectIcon } from "#/ui/ProjectLabel.ts";

import { savedCopy } from "../archive/savedCopy.ts";
import { cleanupDetails, cleanupSize } from "../containers/cleanupDetails.ts";
import { serviceDetails } from "../containers/ServiceUpdate.ts";
import { syncedProjects } from "../t3Projects/syncedProjects.ts";
import { howItIsLost, whatGoes, whatStays, type Phase } from "./approvalCopy.ts";
import { emptyingLoss, settingBefore } from "./automaticEmptying.ts";
import { machineFacts, machineLoss } from "./machineRemoval.ts";
import { copyLoss, groups, trashLoss, worktreeLoss } from "./removalView.ts";
import { code, listRow, scrollingList } from "./scrollingList.ts";
import { settingDetails } from "./settingDetails.ts";
import { skillChanges, type SkillChoices } from "./skillChanges.ts";

import type { View } from "effect/ui";

import type { OwnerClient } from "#/rpc/OwnerClient.ts";
import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

import type { Snapshot } from "../projects/directoryModel.ts";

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

export function facts<M, R>(
  h: Html.H<M>,
  rows: ReadonlyArray<readonly [string, Child<M, R>, tone?: "changed" | "quiet" | undefined]>,
) {
  return h.div
    .class("@container")
    .children(
      h.dl
        .class("grid gap-x-4 gap-y-1.5 @min-[14rem]:grid-cols-[fit-content(44%)_minmax(0,1fr)]")
        .children(
          rows.flatMap(([name, value, tone]) => [
            h.dt.class(tone === "changed" ? "font-semibold" : "text-ink-muted").children(name),
            h.dd
              .class(
                "whitespace-pre-line " +
                  (tone === "changed" ? "font-semibold" : tone === "quiet" ? "text-ink-muted" : ""),
              )
              .children(value),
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

const reviewLink =
  <M>(h: Html.H<M>, phase: Phase) =>
  (href: string, label: Child<M>) =>
    phase === "Waiting"
      ? h.a.attrs({ href, target: "_blank" }).class(linkClass).children(label)
      : label;

interface Surroundings<M> {
  readonly askedBy: Child<M>;
  readonly machines: readonly PicturedMachine[];
  readonly skills: SkillChoices<M>;
}

function details<M>(
  h: Html.H<M>,
  findings: ApprovalFindings,
  revision: string,
  phase: Phase,
  { askedBy, machines, skills }: Surroundings<M>,
): ReadonlyArray<Child<M, OwnerClient>> {
  switch (findings._tag) {
    case "ChangeSettings": {
      const { rows, warnings } = settingDetails(findings);

      const link = reviewLink(h, phase);

      const values = rows.map(([label, value, tone, detail]) => {
        if (!Predicate.isString(value)) {
          return [label, link(value.href, value.text), tone] as const;
        }

        return [
          label,
          findings.change._tag === "UnlinkGithub" ||
          label === "Email" ||
          label === "Name" ||
          label === "Tailscale login"
            ? h.span.attr("data-personal", "").children(value)
            : detail
              ? h.div.children(
                  h.span.children(value),
                  h.p.class("text-ink-muted font-normal").children(detail),
                )
              : value,
          tone,
        ] as const;
      });

      return [
        facts(h, [...values, ["Asked by", askedBy]]),
        ...warnings.map((warning) => h.p.children(warning)),
      ];
    }

    case "Discard":
      return [
        findings.files.length > 0 &&
          scrollingList(h, "Files to discard", revision, [h.ul.children(fileRows(h, findings))]),
        h.p.children(whatStays(findings)),
      ];

    case "DeleteProject": {
      const names = (items: readonly string[], kind: string) =>
        items.map((name) => listRow(h, { name: h.bdi.children(name), note: kind }));

      const rows = [
        ...names(findings.openProblems, "Open problem"),
        ...names(findings.links, "Repo"),
        ...names(findings.references, "Reference"),
      ];

      return [
        rows.length > 0 && scrollingList(h, "Project contents", revision, [h.ul.children(rows)]),
        h.p.children(
          "Your repos and files stay where they are. Sessions stay and can match other projects. Library items stay, but lose their project and folder.",
        ),
      ];
    }

    case "DeleteRecord":
      return [
        findings.mergedTitles &&
          scrollingList(h, "Merged problems to delete", revision, [
            h.ul.children(
              findings.mergedTitles.map((title) =>
                listRow(h, { name: h.bdi.children(title), note: "Merged problem" }),
              ),
            ),
          ]),
        findings.updateTexts &&
          scrollingList(h, "Updates to delete", revision, [
            h.ul.children(
              findings.updateTexts.map((text) =>
                listRow(h, { name: h.bdi.children(text), note: "Update" }),
              ),
            ),
          ]),
        h.p.children("Your sessions and Library files stay."),
      ];
    case "DeleteSession":
      return [
        h.p.children(
          "Local files stay on your machines. The hub stops collecting these sessions, even if an agent keeps writing to them. Restoring an older backup can bring them back.",
        ),
      ];
    case "DeleteLibraryComment":
      return [
        scrollingList(h, "Comment to delete", revision, [
          h.p.children(h.bdi.children(findings.text)),
        ]),
        findings.version !== null && h.p.children(`On version ${findings.version}`),
      ];
    case "DeleteLibraryVersion":
      return [
        scrollingList(h, "Files to erase", revision, [
          h.ul.children(
            findings.files.map(({ path, size }) =>
              listRow(h, {
                name: h.bdi.class(code).attr("translate", "no").children(path),
                note: formatBytes(size),
              }),
            ),
          ),
        ]),
        findings.remaining.length > 0 &&
          h.p.children(
            `The other versions stay. The item opens at version ${findings.remaining[0]}.`,
          ),
      ];
    case "DeleteLibraryItem":
      return [
        scrollingList(h, "Versions to erase", revision, [h.ul.children(versionRows(h, findings))]),
      ];
    case "ClearRebuildable":
      return [
        scrollingList(
          h,
          "Build folders",
          revision,
          findings.items.map(({ path, bytes, folders }) =>
            h.div
              .class("py-1.5")
              .children(
                h.div
                  .class("flex flex-wrap justify-between gap-x-2 font-medium")
                  .children(
                    h.bdi.attr("translate", "no").class(code, "wrap-anywhere").children(path),
                    formatBytes(bytes),
                  ),
                h.ul
                  .class("ps-4 text-ink-muted")
                  .children(
                    folders.map((folder) =>
                      h.li
                        .attr("translate", "no")
                        .class(code, "wrap-anywhere")
                        .children(h.bdi.children(folder)),
                    ),
                  ),
              ),
          ),
        ),
      ];
    case "Trash":
      return [scrollingList(h, "Cache folders", revision, groups(h, [findings.caches]))];
    case "UpdateService":
      return [serviceDetails(h, findings.review, findings.action)];
    case "CleanPackageCache":
      return [
        h.ul
          .class("space-y-1")
          .children(
            [findings.cache.path, ...findings.cache.otherPaths].map((path) =>
              h.li.children(h.code.attr("translate", "no").class("block break-all").children(path)),
            ),
          ),
      ];
    case "CleanContainers":
      return [cleanupDetails(h, findings.items)];
    case "DeleteCopy":
      return copyLoss(h, findings, revision);
    case "RemoveWorktree":
      return worktreeLoss(h, findings, revision);
    case "DeleteArchive":
      return [
        h.ul
          .class("divide-y divide-line")
          .children(
            findings.items.map((item) =>
              h.li
                .key(item.id)
                .class("space-y-1 py-3 wrap-anywhere")
                .children(
                  h.p.class("font-medium").children(item.source),
                  h.p.class(code).children(item.path),
                  savedCopy(h, item),
                ),
            ),
          ),
      ];
    case "EmptyTrash":
      return trashLoss(h, findings, revision, phase);
    case "EmptyTrashAutomatically":
      return emptyingLoss(h, findings, revision, phase);
    case "RemoveMachine":
      return machineLoss(h, findings, revision);
    case "SyncToT3Code":
      return [
        scrollingList(h, "Changes in T3 Code", revision, [syncedProjects(h, findings, machines)]),
      ];
    case "PublishSkills":
      return skillChanges(h, findings, skills);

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
  surroundings: Surroundings<M>,
) {
  const how = howItIsLost(findings, phase);

  return [
    h.div
      .class(findings._tag === "ChangeSettings" && phase === "Waiting" ? "sr-only" : "")
      .children(
        h.h2
          .ref(lossHeading)
          .attr("tabindex", "-1")
          .class("text-base font-semibold outline-none")
          .children(whatGoes(findings, phase)),
        how !== null &&
          h.p.class(`mt-1 ${findings._tag === "Discard" ? "text-ink-muted" : ""}`).children(how),
      ),
    ...details(h, findings, revision, phase, surroundings),
  ];
}

export function whereItIs<M>(
  h: Html.H<M>,
  findings: ApprovalFindings,
  name: string,
  phase: Phase,
  { machines, projects }: { machines: readonly PicturedMachine[]; projects: Snapshot | null },
): ReadonlyArray<readonly [string, Child<M>]> {
  const link = reviewLink(h, phase);

  if (
    findings._tag === "UpdateService" ||
    findings._tag === "SyncToT3Code" ||
    findings._tag === "PublishSkills"
  ) {
    return [];
  }

  if (findings._tag === "CleanPackageCache") {
    return [
      ["Version", findings.cache.version],
      ["Size", formatBytes(findings.cache.bytes)],
    ];
  }

  if (findings._tag === "CleanContainers") {
    const size = cleanupSize(findings.items);

    return size ? [["Space", size]] : [];
  }

  if (findings._tag === "ChangeSettings") {
    return [];
  }

  if (findings._tag === "DeleteSession") {
    return [
      [
        "Started",
        findings.startedAt ? dateAndTime.format(new Date(findings.startedAt)) : "Unknown",
      ],
      [
        "Session ID",
        link(
          AppRoute.Session.href({ params: { session: findings.session } }),
          h.span.class(code).children(findings.session),
        ),
      ],
      ["Recorded events", findings.events.toLocaleString()],
    ];
  }

  if (findings._tag === "DeleteRecord") {
    return [
      [
        "Project",
        link(
          AppRoute.Project.href({
            params: { projectId: findings.projectId },
            search: { tab: "problems", problem: findings.recordId },
          }),
          ProjectLabel(h, findings.projectId, {
            name: findings.project,
            icon: projectIcon(projects, findings.projectId),
          }),
        ),
      ],
      ["Recorded", dateAndTime.format(new Date(findings.recordedAt))],
    ];
  }

  if (findings._tag === "DeleteProject") {
    return [
      [
        "Project",
        link(
          AppRoute.Project.href({ params: { projectId: findings.projectId } }),
          ProjectLabel(h, findings.projectId, {
            name,
            icon: projectIcon(projects, findings.projectId),
          }),
        ),
      ],
      ["Library items kept", findings.items.toLocaleString()],
    ];
  }

  if (
    findings._tag === "DeleteLibraryComment" ||
    findings._tag === "DeleteLibraryItem" ||
    findings._tag === "DeleteLibraryVersion"
  ) {
    return [
      [
        "Item",
        link(
          findings._tag === "DeleteLibraryVersion"
            ? AppRoute.LibraryVersion.href({
                params: { item: findings.item, version: findings.version },
              })
            : AppRoute.LibraryItem.href({ params: { item: findings.item } }),
          name,
        ),
      ],
    ];
  }

  if (findings._tag === "ClearRebuildable") {
    return [
      ["Machine", findings.machine],
      [
        "Estimated saving",
        formatBytes(findings.items.reduce((total, item) => total + item.bytes, 0)),
      ],
    ];
  }

  if (findings._tag === "DeleteArchive") {
    return [];
  }

  if (findings._tag === "EmptyTrash") {
    const names = [...new Set(findings.items.map(({ machine }) => machine))];
    const size = findings.items.reduce((total, { sizeBytes }) => total + (sizeBytes ?? 0), 0);

    return [
      [names.length === 1 ? "Machine" : "Machines", names.join(", ")],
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
    [
      "Machine",
      MachineLabel(h, { key: findings.machineId, id: findings.machineId, name: machine, machines }),
    ],
    ["Folder", h.span.attr("translate", "no").class(code).children(path)],
  ];

  if (findings._tag === "DeleteCopy") {
    return [...folder, ["Size", formatBytes(findings.sizeBytes)]];
  }

  if (findings._tag === "RemoveWorktree" || findings._tag === "Trash") {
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
