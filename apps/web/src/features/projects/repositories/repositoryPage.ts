import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import { ChevronLeft } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { isPlainClick } from "#/ui/plainClick.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { outlineCell } from "@fleetfrog/protocol/domain/workingTrees";

import { cellFor } from "../../repositories/cellSummary.ts";
import { githubSummary } from "../../repositories/githubSummary.ts";
import { machineCell } from "../../repositories/machineCell.ts";
import { AboutTab } from "../../repositories/panel/AboutTab.ts";
import { CloneSections } from "../../repositories/panel/CloneSections.ts";
import { ListSection } from "../../repositories/panel/ListSection.ts";
import { pullRequestList } from "../../repositories/panel/pullRequestList.ts";
import { RepositoryLink } from "../../repositories/panel/RepositoryLink.ts";
import { WorkingTreesTab } from "../../repositories/panel/WorkingTreesTab.ts";
import { RepositoryActions } from "../../repositories/RepositoryActions.ts";
import { selectionKey } from "../../repositories/RepositorySelection.ts";
import { machineName } from "./machineName.ts";

import type { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet } from "../../repositories/repositoryFleet.ts";

const focusOnOpen = Mount.make("FocusRepository", {}, (heading: HTMLElement) =>
  Effect.sync(() => {
    heading.focus({ preventScroll: true });

    return Component.noop;
  }),
);

export function repositoryHeading<M>(h: Html.H<M>, title: string) {
  return h.h3
    .onMount(focusOnOpen({}))
    .attr("tabindex", "-1")
    .class(
      "text-lg leading-tight font-semibold max-xs:min-w-0 wrap-anywhere max-xs:wrap-break-word focus-visible:outline-none",
    )
    .children(title);
}

export function backToRepositories<M>(h: Html.H<M>, href: string) {
  return h.a
    .attr("href", href)
    .class(
      "-ms-1 inline-flex min-h-9 items-center gap-1 rounded pe-2 font-medium text-accent-text hover:underline",
    )
    .children(Icon(h, ChevronLeft, "size-4 rtl:-scale-x-100"), "Repos");
}

function machineChoice<M>(
  h: Html.H<M>,
  options: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly runs: RunsSnapshot;
    readonly current: boolean;
    readonly href: string;
    readonly onChoose: M;
  },
) {
  const { repository, machine, runs, current, href, onChoose } = options;

  return h.a
    .key(machine.id)
    .attrs({ href, "aria-current": current ? "page" : undefined })
    .on("click", (event) => (isPlainClick(event) ? onChoose : undefined), { preventDefault: true })
    .class(
      "min-h-20 w-52 max-w-80 shrink-0 grow rounded-xl border border-line bg-surface px-3.5 py-2.5 hover:bg-surface-raised focus-visible:-outline-offset-2 aria-[current]:border-accent aria-[current]:bg-accent-soft aria-[current]:ring-1 aria-[current]:ring-accent aria-[current]:ring-inset",
    )
    .children(
      h.span
        .class("mb-1 block font-semibold")
        .children(machineName(h, { key: machine.id, machine, className: "truncate" })),
      machineCell(h, {
        repository,
        machine,
        runs,
        align: "Start",
        absent: h.span.class("text-[0.8125rem] text-ink-muted").children("No copy"),
      }),
    );
}

export function repositoryPage<M>(
  h: Html.H<M>,
  options: {
    readonly fleet: RepositoryFleet;
    readonly receivedAt: DateTime.Utc;
    readonly runs: RunsSnapshot;
    readonly repository: Repository;
    readonly title: string;
    readonly purpose: string;
    readonly machine: Machine["id"] | null;
    readonly path: string | null;
    readonly href: (machine: Machine) => string;
    readonly onChooseMachine: (machine: Machine) => M;
    readonly onChoosePath: (path: string) => M;
  },
) {
  const { fleet, receivedAt, runs, repository, title, purpose, path, href } = options;
  const holds = ({ id }: Machine) => repository.checkouts.some(({ machineId }) => machineId === id);

  const machines = fleet.machines.toSorted(
    (left, right) => Number(holds(right)) - Number(holds(left)),
  );

  const machine =
    options.machine === null ? machines[0] : machines.find(({ id }) => id === options.machine);

  const { pullRequests, checkedAt } = githubSummary(repository);

  const pulls =
    pullRequests.length > 0 &&
    ListSection(h, {
      title: "Pull requests",
      count: pullRequests.length,
      action:
        checkedAt !== null &&
        h.span
          .class("text-xs text-ink-muted")
          .children("Checked ", RelativeTime(h, { key: "github", props: { at: checkedAt } })),
      children: [h.div.class("p-1").children(pullRequestList(h, pullRequests))],
    });

  const copy = (chosen: Machine) => {
    const cell = cellFor(repository, chosen.id);
    const key = selectionKey({ repository: repository.key, machine: chosen.id });

    const { ignoredBranches } = fleet.cleanup;

    const shown =
      cell && (cell.entries.find(({ checkout }) => checkout.path === path) ?? cell.primary);

    return [
      h.div.class("min-w-0 grow-999 basis-136").children(
        shown
          ? WorkingTreesTab(h, {
              key,
              props: {
                repository,
                machine: chosen,
                receivedAt,
                ignoredBranches,
                selectedPath: shown.checkout.path,
              },
              onEmit: { ChosePath: (event) => options.onChoosePath(event.path) },
            })
          : CloneSections(h, { key, props: { fleet, repository, machine: chosen } }),
      ),
      h.div.class("min-w-0 grow basis-80 space-y-5").children(
        pulls,
        cell &&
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
            repositoryHeading(h, title),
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
      .onMount(keepTabInView({ current: machine?.id ?? "" }))
      .children(
        machines.map((item) =>
          machineChoice(h, {
            repository,
            machine: item,
            runs,
            current: item === machine,
            href: href(item),
            onChoose: options.onChooseMachine(item),
          }),
        ),
      ),
    machine === undefined
      ? h.p
          .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
          .children("That copy isn't available. Choose another.")
      : h.section
          .attr("aria-label", `${title} on ${machineLabel(machine)}`)
          .class("flex flex-wrap items-start gap-5")
          .children(copy(machine)),
  ];
}
