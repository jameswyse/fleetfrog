import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";

import { howItIsLost, whatGoes, whatStays, type Phase } from "./approvalCopy.ts";

import type { View } from "effect/ui";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

type Findings<Tag extends ApprovalFindings["_tag"]> = Extract<ApprovalFindings, { _tag: Tag }>;
type Child<M, R = never> = View.Children<M, R>[number];

export const lossHeading = Html.ref("What goes", "h2");

export const linkClass =
  "font-medium text-accent-text underline-offset-4 hover:underline pointer-coarse:py-2";

const code = "font-mono text-[0.8125rem]";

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

function row<M>(h: Html.H<M>, name: Child<M>, note: string, isNew: boolean) {
  return h.li
    .class("flex flex-wrap items-baseline gap-x-2 py-1")
    .children(
      name,
      isNew &&
        h.span
          .class("shrink-0 rounded bg-changes-soft px-1.5 text-xs font-medium text-changes")
          .children("New"),
      h.span.class("text-xs text-ink-muted").children(note),
    );
}

function scrollingList<M>(
  h: Html.H<M>,
  label: string,
  revision: string,
  rows: ReadonlyArray<Child<M>>,
) {
  return h.div
    .key(revision)
    .class("rounded-md border border-line")
    .children(
      h.div
        .attrs({ role: "region", "aria-label": label, tabindex: "0" })
        .class(
          "fades-above-and-below max-h-58 overflow-auto overscroll-contain rounded-md px-3 py-1.5",
        )
        .children(h.ul.children(rows)),
    );
}

const fileRows = <M>(h: Html.H<M>, { files }: Findings<"Discard">) =>
  files.map(({ path, kind, isNew }) =>
    row(
      h,
      h.span
        .attr("translate", "no")
        .class(`min-w-0 grow basis-28 break-all ${code}`)
        .children(path),
      fileKinds[kind],
      isNew,
    ),
  );

const versionRows = <M>(h: Html.H<M>, { versions }: Findings<"DeleteLibraryItem">) =>
  versions.map(({ version, file, files, size, trashed, isNew }) =>
    row(
      h,
      h.span
        .class("min-w-0 grow basis-28")
        .children(
          `Version ${version}, ${file}${files > 1 ? ` and ${plural(files - 1, "more file")}` : ""}`,
        ),
      `${formatBytes(size)}${trashed ? ", in the Trash" : ""}`,
      isNew,
    ),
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
    findings._tag === "Discard"
      ? findings.files.length > 0 &&
        scrollingList(h, "Files to discard", revision, fileRows(h, findings))
      : scrollingList(h, "Versions to erase", revision, versionRows(h, findings)),
    findings._tag === "Discard" ? h.p.children(whatStays(findings)) : records(h, findings),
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

  const { machine, path, branch, switchTo } = findings;

  return [
    ["Machine", machine],
    ["Folder", h.span.attr("translate", "no").class(code).children(path)],
    [
      switchTo === null ? "Branch" : "Branch now",
      branch === null
        ? "Not on a branch"
        : h.span.attr("translate", "no").class(code).children(branch),
    ],
  ];
}
