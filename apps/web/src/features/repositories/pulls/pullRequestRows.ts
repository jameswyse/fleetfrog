import { DateTime } from "effect";
import { Html } from "effect/ui/html";
import {
  CircleCheck,
  CircleX,
  Clock3,
  ExternalLink,
  FilePenLine,
  MessagesSquare,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  MessageSquare,
  TriangleAlert,
  type IconNode,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { projectIcon, ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { groupColors } from "@fleetfrog/protocol/domain/group";
import { defaultPullRequestSort, pullRequestColumns } from "@fleetfrog/protocol/domain/preferences";

import { shownColumns } from "../../overview/columnOrder.ts";
import { sortButton, overviewGroup, OverviewPlainRow } from "../../overview/OverviewTable.ts";
import { localWorkFocus } from "../local/localWorkFocus.ts";
import { ActionResult } from "./ActionResult.ts";
import { Reviewers } from "./Reviewers.ts";

import type {
  PullRequestCopy,
  PullRequestPage,
  PullRequestRow,
  PullRequestStatus,
} from "@fleetfrog/protocol/dashboard/pullRequests";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type {
  PullRequestColumn,
  PullRequestsView,
  PullRequestSort,
} from "@fleetfrog/protocol/domain/preferences";

import type { Snapshot } from "../../projects/directoryModel.ts";

const labels = {
  status: "Status",
  reviewers: "Reviewers",
  comments: "Comments",
  checks: "Checks",
  changes: "Changes",
  local: "Local work",
  updated: "Updated",
  author: "Author",
  branch: "Branch",
  opened: "Opened",
};

export const columns = pullRequestColumns.map((column) => ({ column, label: labels[column] }));

type Badge = readonly [IconNode, string, string];

const statuses: Record<PullRequestStatus, Badge> = {
  draft: [GitPullRequestDraft, "Draft", "text-ink-muted"],
  conflicts: [TriangleAlert, "Conflicts", "text-danger"],
  "changes-requested": [FilePenLine, "Changes requested", "text-changes"],
  "your-review": [MessageSquare, "Review requested", "text-accent-text"],
  "awaiting-review": [Clock3, "Awaiting review", "text-ink-muted"],
  behind: [Clock3, "Behind base", "text-changes"],
  blocked: [TriangleAlert, "Blocked", "text-changes"],
  ready: [GitMerge, "Ready to merge", "text-clean"],
  approved: [CircleCheck, "Approved", "text-clean"],
  open: [GitPullRequest, "Open", "text-ink-muted"],
  unknown: [GitPullRequest, "Open", "text-ink-muted"],
};

const widths = {
  status: 1.45,
  reviewers: 1.25,
  comments: 1.05,
  checks: 1.38,
  changes: 0.85,
  local: 2.25,
  updated: 0.7,
  author: 1.15,
  branch: 1.4,
  opened: 0.7,
};

function checks(state: string | null, layout: "phone" | "column"): Badge | null {
  switch (state ?? "") {
    case "SUCCESS":
      return [CircleCheck, layout === "phone" ? "Checks passed" : "Passed", "text-clean"];
    case "FAILURE":
    case "ERROR":
      return [CircleX, layout === "phone" ? "Checks failed" : "Failed", "text-danger"];
    case "EXPECTED":
      return [Clock3, layout === "phone" ? "Checks pending" : "Pending", "text-ink-muted"];
    case "PENDING":
      return [Clock3, layout === "phone" ? "Checks running" : "Running", "text-ink-muted"];
    default:
      return null;
  }
}

function badge<M>(h: Html.H<M>, value: Badge | null) {
  if (!value) {
    return null;
  }

  const [icon, label, tone] = value;

  return h.span
    .class("flex items-center gap-1 @machines:gap-1.5 " + tone)
    .children(Icon(h, icon, "size-3.5 shrink-0"), label);
}

const commitMismatch = "Local commit differs from GitHub";

function copyNotice(copy: PullRequestCopy) {
  const messages = [];

  if (copy.awaitingScan) {
    messages.push("Awaiting scan");
  } else if (copy.parked === null) {
    messages.push("Worktree unavailable", "Branch location unknown");
  } else if (copy.matches === false) {
    messages.push(commitMismatch);
  } else if (!copy.unavailable && copy.matches === null) {
    messages.push(copy.branchVerified ? "Commit not compared" : "Branch match unverified");
  }

  if (copy.unavailable || !copy.online) {
    messages.push(
      copy.unavailable ? "Unavailable" : "Offline",
      "Last read " + dateAndTime.format(DateTime.toDate(copy.scannedAt)),
    );
  }

  return messages.join(" · ");
}

function localCopy<M>(
  h: Html.H<M>,
  copy: PullRequestCopy,
  machines: readonly Machine[],
  { id, compact }: { id: string; compact: boolean },
) {
  const key = JSON.stringify([id, copy.machine, copy.path]);
  const notice = copyNotice(copy);

  const target = copy.awaitingScan
    ? h.span
    : h.a
        .attr(
          "href",
          AppRoute.RepositoryGrid.href({
            search: { repo: copy.repository, machine: copy.machine, path: copy.path },
          }),
        )
        .class("block text-accent-text hover:underline");

  const last = copy.lastSession;

  const shortcut = compact || Boolean(notice);

  const sessionTitle =
    last && "Last session in this folder · " + (last.title ?? agentNames[last.tool]);

  return h.div
    .key(key)
    .class("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1")
    .children(
      target.attr("title", copy.path).children(
        h.span
          .attr("data-work-row", key)
          .class("flex min-h-6 min-w-0 items-center gap-1.5")
          .children(
            h.span
              .class("truncate")
              .children(
                MachineLabel(h, { key, id: copy.machine, machines, name: copy.name }),
                copy.parked && " · Parked",
              ),
            notice &&
              compact &&
              h.span
                .attrs({ role: "img", "aria-label": notice, title: notice })
                .class("shrink-0 text-changes")
                .children(Icon(h, TriangleAlert, "size-4")),
          ),
        notice &&
          !compact &&
          h.span
            .attr("title", notice)
            .class("block text-changes @machines:truncate")
            .children(notice),
      ),
      last &&
        sessionTitle &&
        h.a
          .attrs({
            href: AppRoute.Session.href({ params: { session: last.session } }),
            title: sessionTitle,
            ...(shortcut && { "aria-label": sessionTitle }),
          })
          .class(
            shortcut
              ? "grid size-7 place-items-center rounded text-ink-muted hover:bg-fill hover:text-accent-text"
              : "col-span-full block min-h-6 text-ink-muted hover:underline @machines:truncate",
          )
          .children(
            h.span
              .attr("data-work-row", key + "-session")
              .children(
                shortcut
                  ? Icon(h, MessagesSquare, "size-4")
                  : (last.title ?? agentNames[last.tool]),
              ),
          ),
    );
}

export const pullTitle = Html.ref("Pull request on GitHub", "a");

export function checksOwner(row: PullRequestRow) {
  return row.label.split("/")[0] ?? row.label;
}

function checkResult<M>(
  h: Html.H<M>,
  row: PullRequestRow,
  phone: boolean,
  setup: (owner: string) => M | undefined,
) {
  const empty = () => (phone ? null : h.span.class("text-ink-muted").children("–"));

  if (row.actions === "needs-access") {
    const owner = checksOwner(row);
    const message = setup(owner);

    if (!message) {
      return empty();
    }

    return h.button
      .attrs({ type: "button", "aria-label": "Set up checks for " + owner })
      .class("min-h-6 text-start text-accent-text hover:underline pointer-coarse:min-h-11")
      .on("click", message)
      .children(phone ? "Set up checks" : "Set up");
  }

  if (row.actions) {
    return ActionResult(h, { key: row.url, props: { result: row.actions } });
  }

  return badge(h, checks(row.checks, phone ? "phone" : "column")) ?? empty();
}

function cell<M>(
  h: Html.H<M>,
  row: PullRequestRow,
  column: PullRequestColumn,
  machines: readonly Machine[],
  view: PullRequestsView,
  setup: (owner: string) => M | undefined,
) {
  function age(at: PullRequestRow["createdAt"]) {
    return at ? RelativeTime(h, { key: row.url + column, props: { at, format: "age" } }) : "—";
  }

  switch (column) {
    case "status":
      return badge(h, statuses[row.status]);
    case "reviewers":
      return row.reviewers && Reviewers(h, { key: row.url, props: row.reviewers });
    case "comments":
      return row.comments?.toLocaleString() ?? null;
    case "checks":
      return checkResult(h, row, false, setup);
    case "changes":
      return row.additions === null || row.deletions === null
        ? "—"
        : h.span
            .class("tabular-nums")
            .children(
              h.span.class("text-clean").children(`+${row.additions}`),
              " ",
              h.span.class("text-danger").children(`−${row.deletions}`),
            );
    case "local":
      return row.copies.length
        ? row.copies.map((copy) =>
            localCopy(h, copy, machines, { id: row.url, compact: view.compact }),
          )
        : h.span.class("text-ink-muted").children("No local branch");
    case "branch":
      return row.branch;
    case "author":
      return row.author ? "@" + row.author : "Author unknown";
    case "updated":
      return age(row.updatedAt);
    case "opened":
      return age(row.createdAt);

    default: {
      const unexpected: never = column;

      return unexpected;
    }
  }
}

export function pullRequestRows<M>(
  h: Html.H<M>,
  page: PullRequestPage,
  machines: readonly Machine[],
  view: PullRequestsView,
  {
    snapshot,
    simple,
    count,
    onSort,
    setup,
  }: {
    snapshot: Snapshot | null;
    simple: boolean;
    count: number;
    onSort: (sort: PullRequestSort) => M;
    setup: (owner: string) => M | undefined;
  },
) {
  const visible = shownColumns(columns, view);

  const groups = Map.groupBy(page.rows, (row) =>
    view.groupByRepo ? row.label : "Open pull requests",
  );

  const author = !simple && !visible.some(({ column }) => column === "author");

  const showReview = simple || visible.some(({ column }) => column === "status");
  const showBranch = simple || view.hiddenColumns.includes("branch");
  const localHidden = !simple && view.hiddenColumns.includes("local");

  const identity = (row: PullRequestRow) =>
    h.div.class("col-span-6 min-w-0 @machines:col-span-1").children(
      h.a
        .ref(pullTitle.at(row.url))
        .attrs({ href: row.url, target: "_blank", rel: "noreferrer" })
        .class("block hover:underline max-md:min-h-11")
        .children(
          h.span
            .class("block font-medium")
            .children(
              row.title,
              h.span
                .class("ms-1 inline-block align-middle text-ink-muted md:hidden")
                .children(Icon(h, ExternalLink, "size-3.5")),
            ),
          h.span
            .class("mt-0.5 block text-[0.8125rem] text-ink-muted")
            .children(
              `#${row.number}`,
              !view.groupByRepo && " · " + row.label,
              showBranch && " · " + row.branch,
              row.section === "review" &&
                (!showReview || row.status !== "your-review") &&
                h.span.class("text-accent-text").children(" · Your review"),
              author &&
                h.span
                  .class("inline")
                  .children(row.author ? " · @" + row.author : " · Author unknown"),
              localHidden &&
                row.copies.some((copy) => copy.matches === false) &&
                h.span.class("text-changes").children(" · " + commitMismatch),
            ),
          h.span.class("sr-only").children(" on GitHub"),
        ),
      row.stale &&
        h.span
          .class("block text-xs text-changes")
          .children("Read ", RelativeTime(h, { key: row.url, props: { at: row.readAt } })),
    );

  const renderRow = (row: PullRequestRow) =>
    OverviewPlainRow(h, {
      id: row.url,
      compact: view.compact,
      identity: identity(row),
      cells: simple
        ? [
            h.div
              .class("col-span-6 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[0.8125rem]")
              .children(
                badge(h, statuses[row.status]),
                !view.hiddenColumns.includes("reviewers") &&
                  row.reviewers &&
                  (row.reviewers.partial ||
                    row.reviewers.approved.length +
                      row.reviewers.changesRequested.length +
                      row.reviewers.awaitingReview.length >
                      0) &&
                  Reviewers(h, { key: row.url, props: row.reviewers }),
                checkResult(h, row, true, setup),
                row.copies.map((copy) => {
                  const notice = copyNotice(copy);
                  const key = JSON.stringify([row.url, copy.machine, copy.path]);

                  return (
                    notice &&
                    h.span
                      .key(key)
                      .class("basis-full text-changes")
                      .children(
                        row.copies.length > 1 &&
                          MachineLabel(h, { key, id: copy.machine, machines, name: copy.name }),
                        row.copies.length > 1 && " · ",
                        notice,
                      )
                  );
                }),
              ),
          ]
        : visible.map(({ column, label }) =>
            h.div
              .key(column)
              .class(
                "min-w-0 text-[0.8125rem] @machines:col-span-1",
                column === "local" ? "col-span-6" : "col-span-3 max-xs:col-span-6",
              )
              .children(
                h.span
                  .class("block text-ink-muted @machines:sr-only", column === "status" && "sr-only")
                  .children(label + " "),
                cell(h, row, column, machines, view, setup),
              ),
          ),
    });

  return h.div
    .attrs({ role: "region", "aria-label": "Pull requests", "data-preview-grid": "" })
    .style({
      "--pull-width": `${18 + visible.reduce((total, { column }) => total + widths[column] * 6 + 1.5, 0)}rem`,
      "--overview-columns": [
        "minmax(12rem,3.9fr)",
        ...visible.map(({ column }) => `minmax(0,${widths[column]}fr)`),
      ].join(" "),
    })
    .onMount(localWorkFocus())
    .class("@container space-y-4 overflow-x-auto @machines:[&>section]:min-w-(--pull-width)")
    .children(
      [...groups].map(([name, rows], index) => {
        const first = rows[0];

        if (!first) {
          return null;
        }

        const project =
          view.groupByRepo &&
          snapshot?.projects.find(({ links }) =>
            links.some((link) => link.key === first.repository),
          );

        return overviewGroup(h, {
          id: `pulls-${index}`,
          group: null,
          title: project
            ? ProjectLabel(h, name, { name, icon: projectIcon(snapshot, project.projectId) })
            : name,
          count: page.rows.length === count ? rows.length : null,
          color: view.groupByRepo ? (groupColors[index % groupColors.length] ?? null) : "blue",
          headings: visible.map((column) =>
            sortButton(h, {
              column,
              sort: view.sort,
              defaultSort: defaultPullRequestSort,
              onSort: (sort) => onSort(sort ?? defaultPullRequestSort),
            }),
          ),
          content: h.ul.class(sectionBody + " wrap-anywhere").children(rows.map(renderRow)),
        });
      }),
    );
}
