import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { workingTreesOf } from "@fleetfrog/protocol/domain/workingTrees";

import { ListSection } from "./ListSection.ts";
import { Fact, Facts } from "./PanelSection.ts";
import { PathText } from "./PathText.ts";

import type { Html } from "effect/ui/html";

import type { GithubState } from "@fleetfrog/protocol/domain/checkout";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { CloneOutline } from "@fleetfrog/protocol/domain/workingTrees";

function RemoteState<M>(h: Html.H<M>, { github }: { readonly github: GithubState }) {
  if (github.trackingSha === null) {
    return h.span.class("text-ink-muted").children("Not fetched on this machine yet");
  }

  return github.trackingSha === github.remoteSha
    ? h.span.class("text-clean").children("Matches this machine's last fetch")
    : h.span.class("text-sync").children("Has commits this machine hasn't fetched");
}

export function AboutTab<M>(
  h: Html.H<M>,
  {
    repository,
    machine,
    clones,
  }: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly clones: ReadonlyArray<CloneOutline>;
  },
) {
  const github = clones.flatMap(({ anchor }) => anchor?.checkout.github ?? [])[0] ?? null;

  const onGithub =
    repository.identity._tag === "Remote" && repository.identity.host === "github.com";

  const layout =
    "grid grid-cols-1 items-start gap-5 @min-[56rem]:grid-cols-2 @min-[39rem]:[&_dl]:grid-cols-[8rem_minmax(0,1fr)]";

  const cards = h.div.class(layout).children(
    (github !== null || onGithub) &&
      ListSection(h, {
        title: "GitHub",
        children: [
          h.div.class("px-2.5 py-2").children(
            github === null
              ? h.p
                  .class("text-sm text-ink-muted")
                  .children(
                    machine.info.githubCli._tag === "Unavailable"
                      ? `${machineLabel(machine)} can't compare this repo with GitHub, because the GitHub CLI (gh) isn't installed or signed in there.`
                      : "Not available: GitHub couldn't be reached on the last check.",
                  )
              : Facts(h, {
                  children: [
                    ...Fact(h, {
                      term: "Default branch",
                      children: [
                        h.span.class("font-mono text-[0.8125rem]").children(github.defaultBranch),
                      ],
                    }),
                    ...Fact(h, {
                      term: "Remote",
                      children: [RemoteState(h, { github })],
                    }),
                    ...Fact(h, {
                      term: "Checked",
                      children: [
                        RelativeTime(h, {
                          key: "github-checked",
                          props: { at: github.checkedAt },
                        }),
                      ],
                    }),
                  ],
                }),
          ),
        ],
      }),
    clones.map((clone) => {
      const git = clone.anchor?.git ?? null;

      const [scannedAt] = workingTreesOf(clone)
        .flatMap(({ entry }) => (entry === null ? [] : [entry.checkout.scannedAt]))
        .toSorted((left, right) => left.epochMilliseconds - right.epochMilliseconds);

      return ListSection(h, {
        title: clones.length === 1 ? "On this machine" : "Clone",
        children: [
          h.div.class("px-2.5 py-2").children(
            Facts(h, {
              children: [
                ...Fact(h, {
                  term: "Clone",
                  children: [
                    h.span
                      .class("font-mono text-[0.8125rem] [overflow-wrap:anywhere]")
                      .children(PathText(h, clone.path)),
                  ],
                }),
                ...(clone.linked.length > 0
                  ? Fact(h, {
                      term: "Worktrees",
                      children: [
                        h.ul
                          .class("space-y-1")
                          .children(
                            clone.linked.map((tree) =>
                              h.li
                                .key(tree.path)
                                .class("font-mono text-[0.8125rem] [overflow-wrap:anywhere]")
                                .children(PathText(h, tree.path)),
                            ),
                          ),
                      ],
                    })
                  : []),
                ...Fact(h, {
                  term: "Fetched",
                  children: [
                    git === null || git.lastFetchedAt === null
                      ? h.span.class("text-ink-muted").children("Never")
                      : RelativeTime(h, {
                          key: `fetched:${clone.path}`,
                          props: { at: git.lastFetchedAt },
                        }),
                  ],
                }),
                ...Fact(h, {
                  term: "Scanned",
                  children: [
                    scannedAt === undefined
                      ? h.span.class("text-ink-muted").children("Not yet")
                      : RelativeTime(h, {
                          key: `scanned:${clone.path}`,
                          props: { at: scannedAt },
                        }),
                  ],
                }),
              ],
            }),
          ),
        ],
      }).key(clone.path);
    }),
  );

  return h.div.class("@container").children(cards);
}
