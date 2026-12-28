import { Monitor } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon, HostIcon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { RunActivity } from "../../actions/RunActivity.ts";
import { activeCloneFor, activeRunOn } from "../../actions/runLookup.ts";
import { CellContent } from "../CellContent.ts";
import { cellFor, checkoutKey } from "../cellSummary.ts";
import { githubSummary } from "../githubSummary.ts";
import { originalRepositories } from "../renamedRepositories.ts";
import { RepositoryActions } from "../RepositoryActions.ts";
import { PanelHeader } from "./PanelHeader.ts";
import { Fact, Facts, PanelSection } from "./PanelSection.ts";
import { pullRequestList } from "./pullRequestList.ts";
import { RepositoryLink } from "./RepositoryLink.ts";

import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet } from "../repositoryFleet.ts";
import type { RepositorySelection } from "../RepositorySelection.ts";

function MachineLine<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  const online = machine.connection._tag === "Online";

  return h.span
    .class("flex items-center gap-2 text-sm")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(`size-2 shrink-0 rounded-full ${online ? "bg-clean" : "bg-ink-muted"}`),
      MachineGlyph(h, { key: machine.id, machine, className: "text-ink-muted" }),
      h.span.class("min-w-0 truncate font-medium").children(machineLabel(machine)),
      h.span
        .class(online ? "sr-only" : "text-xs text-ink-muted")
        .children(online ? ", online" : "offline"),
    );
}

export function AcrossMachines<M>(
  h: Html.H<M>,
  {
    fleet,
    repository,
    onSelect,
    admin,
    onClose,
    runs,
  }: {
    readonly fleet: RepositoryFleet;
    readonly repository: Repository;
    readonly onSelect: (selection: RepositorySelection) => M;
    readonly onClose: M;
    readonly admin: boolean;
    readonly runs: RunsSnapshot;
  },
) {
  const names = originalRepositories(fleet, repository);
  const { defaultBranch, checkedAt, pullRequests } = githubSummary(repository);

  return [
    PanelHeader(h, {
      focusKey: repository.key,
      title: h.span.class("truncate").children(repository.label),
      subtitle: h.span.class("flex flex-wrap gap-x-3").children(
        RepositoryLink(h, { identity: repository.identity }),
        admin &&
          names.map(({ key, label }) =>
            h.a
              .key(key)
              .attr("href", AppRoute.CleanUp.href({ search: { q: label } }))
              .class("text-accent-text hover:underline")
              .children(names.length === 1 ? "Clean up" : `Clean up ${label}`),
          ),
      ),
      actions: RepositoryActions(h, { key: repository.key, props: { fleet, repository } }),
      onClose,
    }),
    h.div.class("space-y-3 px-4 pb-6").children(
      checkedAt !== null &&
        PanelSection(h, {
          title: "GitHub",
          icon: HostIcon(h, { name: "GitHub", logo: "github", colour: null }, "size-3.5"),
          tone: "neutral",
          children: [
            Facts(h, {
              children: [
                ...(defaultBranch === null
                  ? []
                  : Fact(h, {
                      term: "Default branch",
                      children: [
                        h.span.class("font-mono text-[0.8125rem]").children(defaultBranch),
                      ],
                    })),
                ...Fact(h, {
                  term: "Pull requests",
                  children: [
                    pullRequests.length === 0
                      ? h.span.class("text-ink-muted").children("None open")
                      : `${pullRequests.length} open`,
                  ],
                }),
                ...Fact(h, {
                  term: "Checked",
                  children: [RelativeTime(h, { key: "github", props: { at: checkedAt } })],
                }),
              ],
            }),
            pullRequests.length > 0 &&
              h.div.class("mt-3").children(pullRequestList(h, pullRequests)),
          ],
        }),
      PanelSection(h, {
        title: "Machines",
        icon: Icon(h, Monitor, "size-3.5"),
        tone: "sync",
        count: `${fleet.machines.filter((machine) => repository.checkouts.some(({ machineId }) => machineId === machine.id)).length} of ${fleet.machines.length}`,
        children: [
          h.ul.class("-mx-3 -my-3 divide-y divide-line").children(
            fleet.machines.map((machine) => {
              const cell = cellFor(repository, machine.id);

              if (cell === null) {
                const cloning = activeCloneFor(runs, {
                  machineId: machine.id,
                  repositoryKeys: names.map(({ key }) => key),
                });

                return h.li
                  .key(machine.id)
                  .class("px-3 py-2.5 text-ink-muted")
                  .children(
                    MachineLine(h, { machine }),
                    h.p
                      .class("mt-1 text-xs")
                      .children(
                        cloning === undefined
                          ? "Not on this machine"
                          : RunActivity(h, { run: cloning, layout: "Stacked", align: "Start" }),
                      ),
                  );
              }

              const git =
                cell.primary.checkout.status._tag === "Read"
                  ? cell.primary.checkout.status.git
                  : null;

              const active = activeRunOn(runs, cell.entries);

              const former = names
                .slice(1)
                .filter((repo) => repo.checkouts.some(({ machineId }) => machineId === machine.id));

              return h.li.key(machine.id).children(
                h.button
                  .attr("type", "button")
                  .on(
                    "click",
                    onSelect({
                      repository: checkoutKey(repository, cell.primary),
                      machine: machine.id,
                    }),
                  )
                  .class(
                    `block w-full px-3 py-2.5 text-start hover:bg-fill ${cell.problem === null ? "" : "bg-danger-soft"}`,
                  )
                  .children(
                    MachineLine(h, { machine }),
                    former.map(({ key, label }) =>
                      h.span.key(key).class("block mt-1 text-xs text-ink-muted").children(label),
                    ),
                    h.span.class("mt-1.5 block").children(
                      CellContent(h, {
                        cell,
                        align: "Start",
                        activity:
                          active === undefined
                            ? null
                            : h.span.class("mt-0.5 block text-xs").children(
                                RunActivity(h, {
                                  run: active,
                                  layout: "Inline",
                                  align: "Start",
                                }),
                              ),
                      }),
                    ),
                    git !== null &&
                      git.lastCommit !== null &&
                      h.span
                        .class(
                          "mt-1 flex gap-2 text-xs text-ink-muted max-xs:flex-wrap max-xs:gap-y-0",
                        )
                        .children(
                          h.span
                            .class("min-w-0 flex-1 truncate max-xs:basis-full")
                            .children(git.lastCommit.subject),
                          h.span.class("shrink-0").children(
                            RelativeTime(h, {
                              key: machine.id,
                              props: { at: git.lastCommit.committedAt },
                            }),
                          ),
                        ),
                  ),
              );
            }),
          ),
        ],
      }),
    ),
  ];
}
