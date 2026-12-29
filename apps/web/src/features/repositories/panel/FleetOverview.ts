import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  FilePen,
  GitPullRequest,
  Monitor,
  TriangleAlert,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { Glyph, problemTones, problemWords } from "../CellContent.ts";
import { cellFor, checkoutKey } from "../cellSummary.ts";
import { fleetPullRequests } from "../githubSummary.ts";
import { selectionKey } from "../RepositorySelection.ts";
import { PanelHeader } from "./PanelHeader.ts";
import { PanelSection } from "./PanelSection.ts";
import { ShortList } from "./ShortList.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { CellSummary } from "../cellSummary.ts";
import type { RepositoryFleet } from "../repositoryFleet.ts";
import type { RepositorySelection } from "../RepositorySelection.ts";

interface FleetCell {
  readonly repository: Repository;
  readonly machine: Machine;
  readonly cell: CellSummary;
}

function fleetCells(fleet: RepositoryFleet) {
  return fleet.repositories.flatMap((repository) =>
    fleet.machines.flatMap((machine) => {
      const cell = cellFor(repository, machine.id);

      return cell === null ? [] : [{ repository, machine, cell }];
    }),
  );
}

const listClassName = "-mx-1.5 space-y-0.5";

function CellRow<M>(
  h: Html.H<M>,
  {
    section,
    item,
    onSelect,
    children,
  }: {
    readonly section: string;
    readonly item: FleetCell;
    readonly onSelect: (selection: RepositorySelection, section: string) => M;
    readonly children: View.Children<M, never>;
  },
) {
  const selection = {
    repository: checkoutKey(item.repository, item.cell.primary),
    machine: item.machine.id,
  };

  return h.li.key(JSON.stringify([item.repository.key, item.machine.id])).children(
    h.button
      .attrs({
        type: "button",
        "data-summary-selection": selectionKey(selection),
        "data-summary-section": section,
      })
      .on("click", onSelect(selection, section))
      .class(
        "flex w-full flex-wrap items-center gap-x-3 rounded-lg px-1.5 py-1 text-start text-sm max-md:min-h-11 hover:bg-fill",
      )
      .children(
        h.span
          .class("flex-auto wrap-anywhere font-medium max-xs:basis-full")
          .children(item.repository.label),
        h.span.class("flex max-w-full items-center gap-1.5 text-xs text-ink-muted").children(
          MachineGlyph(h, {
            key: JSON.stringify([section, item.repository.key, item.machine.id]),
            machine: item.machine,
          }),
          h.span.class("wrap-anywhere").children(machineLabel(item.machine)),
        ),
        h.span.class("contents text-xs font-medium tabular-nums").children(children),
      ),
  );
}

function MachineRow<M>(
  h: Html.H<M>,
  {
    fleet,
    machine,
    admin,
  }: { admin: boolean; readonly fleet: RepositoryFleet; readonly machine: Machine },
) {
  const { connection } = machine;
  const online = connection._tag === "Online";

  const repositories = fleet.repositories.filter(({ checkouts }) =>
    checkouts.some(({ machineId }) => machineId === machine.id),
  ).length;

  const row = "flex flex-wrap items-center gap-x-2 px-1.5 py-1 text-sm";

  const details = [
    h.span
      .class("flex flex-auto items-center gap-2")
      .children(
        h.span
          .attr("aria-hidden", "true")
          .class(`size-2 shrink-0 rounded-full ${online ? "bg-clean" : "bg-ink-muted"}`),
        MachineGlyph(h, { key: machine.id, machine, className: "text-ink-muted" }),
        h.span.class("wrap-anywhere font-medium").children(machineLabel(machine)),
      ),
    h.span
      .class(
        "wrap-anywhere text-xs text-balance text-ink-muted max-sm:basis-full max-sm:ps-10 max-xs:ps-0",
      )
      .children(
        connection._tag === "Online" &&
          h.span.children(
            h.span.class("sr-only").children("Online, "),
            plural(repositories, "repository", "repositories"),
            machine.lastDiscoveryAt !== null && [
              " · scanned ",
              RelativeTime(h, { key: machine.id, props: { at: machine.lastDiscoveryAt } }),
            ],
          ),
        connection._tag === "Offline" &&
          h.span.children(
            "Offline",
            connection.lastSeenAt !== null && [
              " · seen ",
              RelativeTime(h, { key: machine.id, props: { at: connection.lastSeenAt } }),
            ],
          ),
      ),
  ];

  return h.li.key(machine.id).children(
    admin
      ? h.a
          .attr("href", AppRoute.Machine.href({ params: { machineId: machine.id } }))
          .class(row + " rounded-lg max-md:min-h-11 hover:bg-fill")
          .children(details)
      : h.div.class(row).children(details),
  );
}

export function FleetOverview<M>(
  h: Html.H<M>,
  {
    fleet: all,
    hidden,
    onSelect,
    admin,
    expanded,
    onExpand,
    onClose,
  }: {
    readonly admin: boolean;
    readonly fleet: RepositoryFleet;
    readonly hidden: ReadonlyArray<RepositoryKey>;
    readonly expanded: ReadonlyArray<string>;
    readonly onSelect: (selection: RepositorySelection, section: string) => M;
    readonly onExpand: (section: string) => M;
    readonly onClose: M | null;
  },
) {
  const omitted = new Set(hidden);

  const repositories = all.repositories.filter(({ key }) => !omitted.has(key));
  const fleet = { ...all, repositories };
  const { machines } = fleet;
  const cells = fleetCells(fleet);
  const problems = cells.filter(({ cell }) => cell.problem !== null);

  const changed = cells
    .filter(({ cell }) => cell.changes > 0)
    .toSorted((left, right) => right.cell.changes - left.cell.changes);

  const toPush = cells
    .filter(({ cell }) => cell.ahead > 0)
    .toSorted((left, right) => right.cell.ahead - left.cell.ahead);

  const toPull = cells
    .filter(({ cell }) => cell.behind > 0 || cell.remoteMoved)
    .toSorted((left, right) => right.cell.behind - left.cell.behind);

  const pullRequests = fleetPullRequests(repositories);

  const online = machines.filter(({ connection }) => connection._tag === "Online").length;

  const expandable = (key: string) => ({
    key,
    movesFocus: true,
    initialExpanded: expanded.includes(key),
    onExpand: onExpand(key),
  });

  const settled = problems.length + changed.length + toPush.length + toPull.length === 0;

  return [
    PanelHeader(h, {
      title: "Summary",
      ...(onClose !== null && { focusKey: "summary", onClose }),
    }),
    h.div.class("space-y-3 px-4 pb-6 max-xs:px-2").children(
      PanelSection(h, {
        title: "Machines",
        icon: Icon(h, Monitor, "size-3.5"),
        tone: "neutral",
        count: `${online} of ${machines.length} online`,
        children: [
          h.ul
            .class(listClassName)
            .children(machines.map((machine) => MachineRow(h, { fleet, machine, admin }))),
        ],
      }),
      settled &&
        repositories.length === all.repositories.length &&
        h.p
          .class("flex items-center gap-2.5 rounded-xl border border-line px-3 py-2.5 text-sm")
          .children(Icon(h, CircleCheck, "text-clean"), "Everything is committed and up to date."),
      problems.length > 0 &&
        PanelSection(h, {
          title: "Problems",
          icon: Icon(h, TriangleAlert, "size-3.5"),
          tone: "danger",
          count: problems.length,
          children: [
            ShortList(h, {
              items: problems,
              total: problems.length,
              noun: "problem",
              listClassName,
              render: (item) =>
                CellRow(h, {
                  section: "problems",
                  item,
                  onSelect,
                  children: [
                    item.cell.problem !== null &&
                      h.span
                        .class(`basis-full font-normal ${problemTones[item.cell.problem]}`)
                        .children(problemWords[item.cell.problem]),
                  ],
                }),
              ...expandable("problems"),
            }),
          ],
        }),
      changed.length > 0 &&
        PanelSection(h, {
          title: "Uncommitted changes",
          icon: Icon(h, FilePen, "size-3.5"),
          tone: "changes",
          count: changed.length,
          children: [
            ShortList(h, {
              items: changed,
              total: changed.length,
              noun: "repository",
              pluralNoun: "repositories",
              listClassName,
              render: (item) =>
                CellRow(h, {
                  section: "changed",
                  item,
                  onSelect,
                  children: [
                    Glyph(h, {
                      className: "ms-auto text-changes",
                      symbol: `●${item.cell.changes}`,
                      meaning: plural(item.cell.changes, "changed file"),
                    }),
                  ],
                }),
              ...expandable("changed"),
            }),
          ],
        }),
      toPush.length > 0 &&
        PanelSection(h, {
          title: "To push",
          icon: Icon(h, ArrowUp, "size-3.5"),
          tone: "sync",
          count: toPush.length,
          children: [
            ShortList(h, {
              items: toPush,
              total: toPush.length,
              noun: "repository",
              pluralNoun: "repositories",
              listClassName,
              render: (item) =>
                CellRow(h, {
                  section: "toPush",
                  item,
                  onSelect,
                  children: [
                    Glyph(h, {
                      className: "ms-auto text-sync",
                      symbol: `↑${item.cell.ahead}`,
                      meaning: `${plural(item.cell.ahead, "commit")} to push`,
                    }),
                  ],
                }),
              ...expandable("toPush"),
            }),
          ],
        }),
      toPull.length > 0 &&
        PanelSection(h, {
          title: "To pull",
          icon: Icon(h, ArrowDown, "size-3.5"),
          tone: "sync",
          count: toPull.length,
          children: [
            ShortList(h, {
              items: toPull,
              total: toPull.length,
              noun: "repository",
              pluralNoun: "repositories",
              listClassName,
              render: (item) =>
                CellRow(h, {
                  section: "toPull",
                  item,
                  onSelect,
                  children: [
                    item.cell.behind > 0
                      ? Glyph(h, {
                          className: "ms-auto text-sync",
                          symbol: `↓${item.cell.behind}`,
                          meaning: `${plural(item.cell.behind, "commit")} to pull`,
                        })
                      : Glyph(h, {
                          className: "ms-auto text-sync",
                          symbol: "↓",
                          meaning: "New commits on GitHub, not fetched yet",
                        }),
                  ],
                }),
              ...expandable("toPull"),
            }),
          ],
        }),
      pullRequests.length > 0 &&
        PanelSection(h, {
          title: "Pull requests",
          icon: Icon(h, GitPullRequest, "size-3.5"),
          tone: "neutral",
          count: pullRequests.length,
          children: [
            ShortList(h, {
              items: pullRequests,
              total: pullRequests.length,
              noun: "pull request",
              listClassName,
              render: ({ repository, pull }) =>
                h.li.key(`${repository.key}#${pull.number}`).children(
                  h.a
                    .attr("href", pull.url)
                    .attr("target", "_blank")
                    .attr("rel", "noreferrer")
                    .class(
                      "flex items-baseline gap-2 rounded-lg px-1.5 py-1 text-sm max-xs:flex-wrap max-md:min-h-11 max-md:items-center hover:bg-fill",
                    )
                    .children(
                      h.span
                        .class("min-w-0 flex-1 truncate max-xs:basis-full")
                        .children(
                          h.span.class("text-accent-text").children("#", String(pull.number)),
                          " ",
                          pull.title,
                          pull.draft && h.span.class("text-ink-muted").children(" · draft"),
                        ),
                      h.span
                        .class(
                          "max-w-[40%] shrink-0 wrap-anywhere max-xs:max-w-full text-xs text-ink-muted",
                        )
                        .children(repository.label),
                      h.span.class("sr-only").children(" (opens in a new tab)"),
                    ),
                ),
              ...expandable("pullRequests"),
            }),
          ],
        }),
    ),
  ];
}
