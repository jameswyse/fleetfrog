import { GitPullRequest, Monitor } from "lucide";

import { Icon, HostIcon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { RunActivity } from "../../actions/RunActivity.ts";
import { activeCloneFor, activeRunOn } from "../../actions/runLookup.ts";
import { CellContent } from "../CellContent.ts";
import { cellFor, latestGithub, openPullRequests } from "../cellSummary.ts";
import { RepositoryActions } from "../RepositoryActions.ts";
import { PanelHeader } from "./PanelHeader.ts";
import { Fact, Facts, PanelSection } from "./PanelSection.ts";
import { RepositoryLink } from "./RepositoryLink.ts";

import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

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
    onClose,
    runs,
  }: {
    readonly fleet: Fleet;
    readonly repository: Repository;
    readonly onSelect: (selection: RepositorySelection) => M;
    readonly onClose: M;
    readonly runs: RunsSnapshot;
  },
) {
  const github = latestGithub(repository);
  const pullRequests = openPullRequests(repository);

  return [
    PanelHeader(h, {
      focusKey: repository.key,
      title: h.span.class("truncate").children(repository.label),
      subtitle: RepositoryLink(h, { identity: repository.identity }),
      actions: RepositoryActions(h, { key: repository.key, props: { fleet, repository } }),
      onClose,
    }),
    h.div.class("space-y-3 px-4 pb-6").children(
      github !== undefined &&
        PanelSection(h, {
          title: "GitHub",
          icon: HostIcon(h, { name: "GitHub", logo: "github", colour: null }, "size-3.5"),
          tone: "neutral",
          children: [
            Facts(h, {
              children: [
                ...Fact(h, {
                  term: "Default branch",
                  children: [h.span.class("font-mono text-[13px]").children(github.defaultBranch)],
                }),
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
                  children: [RelativeTime(h, { key: "github", props: { at: github.checkedAt } })],
                }),
              ],
            }),
            pullRequests.length > 0 &&
              h.ul.class("mt-3 space-y-1.5").children(
                pullRequests.map((pull) =>
                  h.li.key(String(pull.number)).children(
                    h.a
                      .attr("href", pull.url)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .class(
                        "flex items-start gap-2 rounded-lg bg-canvas px-2.5 py-2 text-sm text-accent-text hover:underline",
                      )
                      .children(
                        Icon(h, GitPullRequest, "mt-0.5"),
                        h.span
                          .class("min-w-0 flex-1")
                          .children(
                            "#",
                            String(pull.number),
                            " ",
                            pull.title,
                            h.span
                              .class("block font-mono text-xs text-ink-muted")
                              .children(pull.branch, pull.draft && " · draft"),
                          ),
                        h.span.class("sr-only").children(" (opens in a new tab)"),
                      ),
                  ),
                ),
              ),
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
                  repositoryKey: repository.key,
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

              return h.li.key(machine.id).children(
                h.button
                  .attr("type", "button")
                  .on("click", onSelect({ repository: repository.key, machine: machine.id }))
                  .class(
                    `block w-full px-3 py-2.5 text-start hover:bg-fill ${cell.problem === null ? "" : "bg-danger-soft"}`,
                  )
                  .children(
                    MachineLine(h, { machine }),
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
                      h.span.class("mt-1 flex gap-2 text-xs text-ink-muted").children(
                        h.span.class("min-w-0 flex-1 truncate").children(git.lastCommit.subject),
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
