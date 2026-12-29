import { ChevronDown, GitPullRequest, TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { summariseCheckout, type MergeProof } from "@fleetfrog/protocol/domain/checkoutSummary";

import { unfetchedCommits } from "../CellContent.ts";
import { fileSize } from "../folderSize.ts";
import { pullRequestFor } from "../githubSummary.ts";
import { UnavailableCheckout } from "../UnavailableCheckout.ts";
import { CheckoutActions } from "./CheckoutActions.ts";
import { CountPill, sectionTitleClass } from "./ListSection.ts";
import { Fact, Facts } from "./PanelSection.ts";
import { PathText } from "./PathText.ts";
import { ShortList } from "./ShortList.ts";

import type { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import type {
  ChangedFile,
  Checkout,
  FileState,
  GitStatus,
  Upstream,
} from "@fleetfrog/protocol/domain/checkout";
import type { CheckoutDiskUse } from "@fleetfrog/protocol/domain/diskUse";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { WorkingTree, WorkingTreeProblem } from "@fleetfrog/protocol/domain/workingTrees";

const stateWords = {
  ".": "",
  M: "modified",
  T: "type changed",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "conflicted",
} satisfies Record<FileState, string>;

function describeChange(file: ChangedFile) {
  const staged = stateWords[file.staged];
  const unstaged = stateWords[file.unstaged];

  return [staged && `${staged}, staged`, unstaged].filter(Boolean).join("; ");
}

const letterTones = new Map([
  ["??", "bg-canvas text-ink-muted"],
  ["U", "bg-danger-soft text-danger"],
  ["D", "bg-danger-soft text-danger"],
  ["A", "bg-clean/15 text-clean"],
]);

function changeLetter(file: ChangedFile | null) {
  if (file === null) {
    return "??";
  }

  return file.unstaged === "." ? file.staged : file.unstaged;
}

function ChangeCode<M>(h: Html.H<M>, { file }: { readonly file: ChangedFile | null }) {
  const letter = changeLetter(file);

  return h.span
    .attr("aria-hidden", "true")
    .class(
      `inline-grid h-5 w-6 shrink-0 place-items-center rounded font-mono text-[0.6875rem] font-semibold ${letterTones.get(letter) ?? "bg-changes-soft text-changes"}`,
    )
    .children(letter);
}

function problemText(problem: WorkingTreeProblem) {
  switch (problem._tag) {
    case "Unreadable":
      return `Couldn't read this checkout: ${problem.message}`;
    case "Conflicts":
      return problem.files === 1
        ? "1 file has merge conflicts"
        : `${problem.files} files have merge conflicts`;
    case "Operation":
      return `A ${problem.operation} is in progress`;

    default: {
      const _exhaustive: never = problem;

      return _exhaustive;
    }
  }
}

function syncStatus(upstream: Upstream, checkout: Checkout) {
  const summary = summariseCheckout(checkout);

  const needsFetch =
    upstream.behind === 0 &&
    summary._tag === "Read" &&
    summary.remoteMoved &&
    upstream.name === `origin/${checkout.github?.defaultBranch}`;

  const counts = [
    upstream.ahead > 0 && `${upstream.ahead} to push`,
    upstream.behind > 0 && `${upstream.behind} to pull`,
  ].filter(Boolean);

  if (needsFetch) {
    counts.push(unfetchedCommits);
  }

  return { needsFetch, text: counts.join(needsFetch ? " · " : ", ") };
}

function branchStatus<M>(
  h: Html.H<M>,
  git: GitStatus,
  checkout: Checkout,
  merge: MergeProof | null,
) {
  const { head } = git;
  const status = h.span.class("min-w-0 wrap-anywhere");

  switch (head._tag) {
    case "Branch": {
      if (head.upstream && !head.upstream.gone) {
        const sync = syncStatus(head.upstream, checkout);

        return status
          .class(sync.needsFetch && "flex-[1_1_10rem] py-2 text-balance text-sync")
          .children(sync.text || "Up to date");
      }

      if (!head.upstream && merge?._tag === "PullRequest") {
        return status.children(`Merged #${merge.pullRequest.number}`);
      }

      if (head.upstream?.gone && merge) {
        return status.children("Upstream deleted after merging");
      }

      const tip = git.branches.items.find(({ name }) => name === head.name)?.tip;

      const standing =
        tip && branchStanding({ name: head.name, tip }, checkout.github?.mergedPullRequests ?? []);

      return status
        .class("text-changes")
        .children(
          standing?._tag === "LocalOnly" &&
            standing.commits > 0 &&
            `${standing.commits} to push · `,
          head.upstream ? "Upstream deleted, no merge found" : "No upstream",
        );
    }

    case "Detached":
      return head.unpushedCommits
        ? status
            .class("text-changes")
            .children(`${plural(head.unpushedCommits, "commit")} on no branch`)
        : status.children("Detached HEAD");
    case "Unborn":
      return status.children("No commits yet");

    default: {
      const unexpected: never = head;

      return unexpected;
    }
  }
}

function UpstreamValue<M>(
  h: Html.H<M>,
  {
    upstream,
    merge,
    checkout,
  }: {
    readonly checkout: Checkout;
    readonly upstream: Upstream | null;
    readonly merge: MergeProof | null;
  },
) {
  if (upstream === null) {
    return [h.span.class("text-ink-muted").children("None")];
  }

  const name = h.span.class("font-mono text-[0.8125rem] break-all").children(upstream.name);

  if (upstream.gone) {
    return merge !== null
      ? [name, " ", h.span.class("text-ink-muted").children("· deleted after merging")]
      : [name, " ", h.span.class("text-changes").children("· deleted, and no merge was found")];
  }

  const sync = syncStatus(upstream, checkout);

  return [
    name,
    " ",
    h.span
      .class(sync.needsFetch ? "text-sync" : "text-ink-muted")
      .children("· ", sync.text || "up to date"),
  ];
}

function HeadFact<M>(
  h: Html.H<M>,
  {
    git,
    merge,
    checkout,
  }: { readonly git: GitStatus; readonly merge: MergeProof | null; readonly checkout: Checkout },
) {
  const { head } = git;

  switch (head._tag) {
    case "Branch":
      return Fact(h, {
        term: "Upstream",
        children: UpstreamValue(h, { upstream: head.upstream, merge, checkout }),
      });
    case "Detached":
      return Fact(h, {
        term: "HEAD",
        children: [
          "Detached",
          git.lastCommit !== null && ` at ${git.lastCommit.sha.slice(0, 7)}`,
          (head.unpushedCommits ?? 0) > 0 &&
            h.span
              .class("text-changes")
              .children(` · ${plural(head.unpushedCommits ?? 0, "commit")} on no branch`),
        ],
      });
    case "Unborn":
      return Fact(h, {
        term: "Commits",
        children: [h.span.class("text-ink-muted").children("None yet")],
      });

    default: {
      const _exhaustive: never = head;

      return _exhaustive;
    }
  }
}

export function WorkingTreeDetail<M>(
  h: Html.H<M>,
  {
    id,
    details,
    repository,
    machine,
    receivedAt,
    tree,
    checkout,
    onShowWorkingTree,
    use,
  }: {
    readonly id: string;
    readonly details: { readonly open: boolean; readonly toggle: M } | null;
    readonly use: CheckoutDiskUse | undefined;
    readonly repository: Repository;
    readonly machine: Machine;
    readonly receivedAt: DateTime.Utc;
    readonly tree: WorkingTree;
    readonly checkout: Checkout;
    readonly onShowWorkingTree: (path: string) => M;
  },
) {
  const { git, problem } = tree;
  const head = git?.head ?? null;

  const showDetails = details === null || details.open;

  const pullRequest =
    head?._tag === "Branch" ? pullRequestFor(repository.github, checkout, head.name) : null;

  const files: ReadonlyArray<{ readonly path: string; readonly file: ChangedFile | null }> =
    git === null
      ? []
      : [
          ...git.changed.items.map((file) => ({
            path: file.originalPath === null ? file.path : `${file.originalPath} → ${file.path}`,
            file,
          })),
          ...git.untracked.items.map((path) => ({ path, file: null })),
        ];

  const changes = git === null ? 0 : git.changed.total + git.untracked.total;

  return h.div
    .attr("id", id)
    .class("divide-y divide-line border-t border-line")
    .children(
      problem !== null &&
        h.p
          .class("flex items-start gap-2 px-3 py-2 text-sm text-danger")
          .children(
            Icon(h, TriangleAlert, "mt-0.5 shrink-0"),
            h.span.class("min-w-0 break-words").children(problemText(problem)),
          ),
      h.div.class("px-3 py-2.5").children(
        checkout.unavailable
          ? UnavailableCheckout(h, {
              key: checkout.path,
              props: { machineId: machine.id, path: checkout.path, scannedAt: checkout.scannedAt },
            })
          : CheckoutActions(h, {
              key: JSON.stringify([machine.id, clonePath(checkout), checkout.path]),
              props: { repository, machine, checkout, receivedAt, phone: details !== null },
              onEmit: { ChosePath: ({ path }) => onShowWorkingTree(path) },
            }),
      ),
      h.div.class("px-3 md:py-2.5").children(
        details &&
          h.div.class("flex flex-wrap items-center gap-x-3 text-sm").children(
            git && branchStatus(h, git, checkout, tree.merge),
            pullRequest &&
              h.a
                .attrs({ href: pullRequest.url, target: "_blank", rel: "noreferrer" })
                .class(
                  "inline-flex min-h-11 min-w-0 items-center gap-1 text-accent-text hover:underline",
                )
                .children(
                  Icon(h, GitPullRequest, "size-4 shrink-0"),
                  h.span.class("sr-only").children("Pull request "),
                  h.span.class("min-w-0 wrap-anywhere").children(`#${pullRequest.number}`),
                  h.span.class("text-ink-muted").children(pullRequest.draft ? "draft" : "open"),
                  h.span.class("sr-only").children(" (opens in a new tab)"),
                ),
            h.button
              .attrs({
                type: "button",
                "aria-expanded": details.open ? "true" : "false",
                "aria-label": "Checkout details",
              })
              .class("ms-auto flex min-h-11 items-center gap-1 text-ink-muted hover:text-ink")
              .on("click", details.toggle)
              .children(
                "Details",
                Icon(h, ChevronDown, "size-4 shrink-0 " + (details.open ? "rotate-180" : "")),
              ),
          ),
        showDetails &&
          Facts(h, {
            children: [
              use?.changedAt &&
                Fact(h, {
                  term: "Last changed",
                  children: [
                    RelativeTime(h, {
                      key: "changed",
                      props: { at: use.changedAt, format: "phrase" },
                    }),
                  ],
                }),
              use &&
                use.rebuildableBytes > 0 &&
                Fact(h, { term: "Rebuildable", children: [fileSize(use.rebuildableBytes)] }),
              details && head?._tag === "Branch"
                ? head.upstream &&
                  Fact(h, {
                    term: "Upstream",
                    children: [
                      h.span
                        .class("font-mono text-[0.8125rem] break-all")
                        .children(head.upstream.name),
                    ],
                  })
                : git !== null && HeadFact(h, { git, merge: tree.merge, checkout }),
              pullRequest !== null &&
                Fact(h, {
                  term: "Pull request",
                  children: details
                    ? [pullRequest.title]
                    : [
                        h.a
                          .attr("href", pullRequest.url)
                          .attr("target", "_blank")
                          .attr("rel", "noreferrer")
                          .class("inline-flex items-start gap-1.5 text-accent-text hover:underline")
                          .children(
                            Icon(h, GitPullRequest, "mt-0.5 size-3.5 shrink-0"),
                            h.span
                              .class("min-w-0")
                              .children(
                                "#",
                                String(pullRequest.number),
                                " ",
                                pullRequest.title,
                                pullRequest.draft &&
                                  h.span.class("text-ink-muted").children(" · draft"),
                              ),
                            h.span.class("sr-only").children(" (opens in a new tab)"),
                          ),
                      ],
                }),
              git !== null &&
                git.lastCommit !== null &&
                Fact(h, {
                  term: "Last commit",
                  children: [
                    h.span.class("block").children(git.lastCommit.subject),
                    h.span.class("block text-xs text-ink-muted").children(
                      h.span.class("font-mono").children(git.lastCommit.sha.slice(0, 7)),
                      " ·",
                      " ",
                      RelativeTime(h, {
                        key: "commit",
                        props: { at: git.lastCommit.committedAt },
                      }),
                    ),
                  ],
                }),
              Fact(h, {
                term: "Folder",
                children: [
                  h.span
                    .class("font-mono text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]")
                    .children(PathText(h, checkout.path)),
                ],
              }),
            ].flat(),
          }).class("max-md:pb-3"),
      ),
      changes > 0 &&
        h.section
          .attr("aria-labelledby", `${id}-changes`)
          .class("px-3 py-2.5")
          .children(
            h.div
              .class("mb-2 flex flex-wrap items-center gap-2")
              .children(
                h.h4.attr("id", `${id}-changes`).class(sectionTitleClass).children("Changes"),
                CountPill(h, { count: changes }),
                git !== null &&
                  git.untracked.total > 0 &&
                  h.span
                    .class("text-xs text-ink-muted")
                    .children(`including ${plural(git.untracked.total, "untracked file")}`),
              ),
            ShortList(h, {
              items: files,
              total: changes,
              noun: "changed file",
              render: ({ path, file }) =>
                h.li
                  .key(file === null ? "untracked:" + path : "tracked:" + file.path)
                  .class("flex items-start gap-2 text-[0.8125rem]")
                  .attr("title", file === null ? "untracked" : describeChange(file))
                  .children(
                    ChangeCode(h, { file }),
                    h.span.class("min-w-0 font-mono break-all").children(path),
                    h.span
                      .class("sr-only")
                      .children(", ", file === null ? "untracked" : describeChange(file)),
                  ),
              key: checkout.path,
            }),
          ),
    );
}
