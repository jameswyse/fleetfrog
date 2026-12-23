import { Html } from "effect/ui/html";
import { ChevronLeft } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { centreCurrent } from "#/ui/PageTabs.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { RunActivity } from "../../actions/RunActivity.ts";
import { activeCloneFor, activeRunOn } from "../../actions/runLookup.ts";
import { CellContent } from "../../repositories/CellContent.ts";
import { cellFor, openPullRequests } from "../../repositories/cellSummary.ts";
import { AboutTab } from "../../repositories/panel/AboutTab.ts";
import { CloneSections } from "../../repositories/panel/CloneSections.ts";
import { ListSection } from "../../repositories/panel/ListSection.ts";
import { pullRequestList } from "../../repositories/panel/pullRequestList.ts";
import { RepositoryLink } from "../../repositories/panel/RepositoryLink.ts";
import { WorkingTreesTab } from "../../repositories/panel/WorkingTreesTab.ts";
import { RepositoryActions } from "../../repositories/RepositoryActions.ts";
import { selectionKey } from "../../repositories/RepositorySelection.ts";
import { outlineCell } from "../../repositories/workingTrees.ts";

import type { DateTime } from "effect";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

export const repositoryHeading = Html.ref("Repository", "h3");
export const copyRegion = Html.ref("Copy on a machine", "section");

export function backToRepositories<M>(h: Html.H<M>, href: string) {
  return h.a
    .attr("href", href)
    .class(
      "-ms-1 inline-flex min-h-9 items-center gap-1 rounded pe-2 font-medium text-accent-text hover:underline",
    )
    .children(Icon(h, ChevronLeft, "size-4 rtl:-scale-x-100"), "Repositories");
}

function machineChoice<M>(
  h: Html.H<M>,
  options: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly runs: RunsSnapshot;
    readonly current: boolean;
    readonly href: string;
  },
) {
  const { repository, machine, runs, current, href } = options;
  const cell = cellFor(repository, machine.id);
  const online = machine.connection._tag === "Online";

  const run =
    cell === null
      ? activeCloneFor(runs, { machineId: machine.id, repositoryKey: repository.key })
      : activeRunOn(runs, cell.entries);

  const activity =
    run === undefined
      ? null
      : h.span
          .class("mt-0.5 block text-xs")
          .children(RunActivity(h, { run, layout: "Inline", align: "Start" }));

  return h.a
    .key(machine.id)
    .attrs({ href, "aria-current": current ? "page" : undefined })
    .class(
      "min-h-20 w-52 shrink-0 grow rounded-xl border border-line bg-surface px-3.5 py-2.5 hover:bg-surface-raised focus-visible:-outline-offset-2 aria-[current]:border-accent aria-[current]:bg-accent-soft aria-[current]:ring-1 aria-[current]:ring-accent aria-[current]:ring-inset @machines:max-w-80",
    )
    .children(
      h.span
        .class("mb-1 flex items-center gap-2 font-semibold")
        .children(
          h.span
            .class("size-2 shrink-0 rounded-full " + (online ? "bg-clean" : "bg-ink-muted"))
            .attr("title", online ? "Online" : "Offline"),
          MachineGlyph(h, { key: machine.id, machine, className: "size-4.5 shrink-0" }),
          h.span.class("truncate").children(machineLabel(machine)),
          !online && h.span.class("text-xs font-normal text-ink-muted").children("Offline"),
        ),
      cell === null
        ? (activity ?? h.span.class("text-[13px] text-ink-muted").children("No copy"))
        : CellContent(h, { cell, activity, align: "Start" }),
    );
}

export function repositoryPage<M>(
  h: Html.H<M>,
  options: {
    readonly fleet: Fleet;
    readonly receivedAt: DateTime.Utc;
    readonly runs: RunsSnapshot;
    readonly repository: Repository;
    readonly title: string;
    readonly purpose: string;
    readonly machine: Machine["id"] | null;
    readonly path: string | null;
    readonly href: (machine: Machine) => string;
    readonly onChoosePath: (path: string) => M;
  },
) {
  const { fleet, receivedAt, runs, repository, title, purpose, path, href, onChoosePath } = options;
  const holds = ({ id }: Machine) => repository.checkouts.some(({ machineId }) => machineId === id);

  const machines = fleet.machines.toSorted(
    (left, right) => Number(holds(right)) - Number(holds(left)),
  );

  const machine = machines.find(({ id }) => id === options.machine) ?? machines[0];
  const pullRequests = openPullRequests(repository);

  const pulls =
    pullRequests.length > 0 &&
    ListSection(h, {
      title: "Pull requests",
      count: pullRequests.length,
      children: [h.div.class("p-1").children(pullRequestList(h, pullRequests))],
    });

  const copy = (chosen: Machine) => {
    const cell = cellFor(repository, chosen.id);
    const key = selectionKey({ repository: repository.key, machine: chosen.id });

    if (cell === null) {
      return [
        CloneSections(h, { key, props: { fleet, repository, machine: chosen } }),
        h.div.class("min-w-0 space-y-5").children(pulls),
      ];
    }

    const { ignoredBranches } = fleet.cleanup;
    const shown = cell.entries.find(({ checkout }) => checkout.path === path) ?? cell.primary;

    return [
      WorkingTreesTab(h, {
        key,
        props: {
          repository,
          machine: chosen,
          receivedAt,
          ignoredBranches,
          selectedPath: shown.checkout.path,
        },
        onEmit: { ChosePath: (event) => onChoosePath(event.path) },
      }),
      h.div.class("min-w-0 space-y-5").children(
        pulls,
        AboutTab(h, {
          repository,
          machine: chosen,
          clones: outlineCell({ entries: cell.entries, ignoredBranches }),
        }),
      ),
    ];
  };

  return [
    h.div
      .class("flex flex-wrap items-center gap-x-4")
      .children(
        h.div
          .class("flex min-w-0 items-center gap-1.5")
          .children(
            h.h3
              .ref(repositoryHeading)
              .attr("tabindex", "-1")
              .class("text-lg leading-tight font-semibold wrap-anywhere focus-visible:outline-none")
              .children(title),
            RepositoryActions(h, { key: repository.key, props: { fleet, repository } }),
          ),
        h.div
          .class("flex min-w-0 flex-wrap gap-x-3 text-ink-muted")
          .children(
            RepositoryLink(h, { identity: repository.identity }),
            purpose !== "" && h.span.class("wrap-anywhere").children(purpose),
          ),
      ),
    h.nav
      .attr("aria-label", "Copies")
      .class("fades-at-ends relative flex gap-2 overflow-x-auto overscroll-x-contain")
      .onMount(centreCurrent({ current: machine?.id ?? "" }))
      .children(
        machines.map((item) =>
          machineChoice(h, {
            repository,
            machine: item,
            runs,
            current: item === machine,
            href: href(item),
          }),
        ),
      ),
    machine &&
      h.section
        .key(machine.id)
        .ref(copyRegion)
        .attrs({ tabindex: "-1", "aria-label": `${title} on ${machineLabel(machine)}` })
        .class(
          "focus-visible:outline-none grid grid-cols-[minmax(0,1fr)] items-start gap-5 @min-[56rem]:grid-cols-[minmax(0,1fr)_20rem]",
        )
        .children(copy(machine)),
  ];
}
