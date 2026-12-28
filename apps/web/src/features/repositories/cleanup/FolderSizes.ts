import { DateTime, Predicate } from "effect";

import { AppRoute } from "#/app/routes.ts";
import { dateAndTime, dateOnly } from "#/ui/dateFormats.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { plural } from "#/ui/plural.ts";
import { revealSelected } from "#/ui/revealSelected.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { MachineDiskUse } from "../../fleet/MachineDiskUse.ts";
import { shownTab } from "../../fleet/machineTabs.ts";
import { revealCurrent } from "../../overview/OverviewSidebar.ts";
import { fileSize, folderSize } from "../folderSize.ts";

import type { Html } from "effect/ui/html";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Copy, Search } from "./copies.ts";
import type { Choice } from "./selection.ts";

const link =
  "inline-flex min-h-9 items-center font-medium text-accent-text hover:underline pointer-coarse:min-h-11";

const muted = "text-[0.8125rem] text-ink-muted";

const size = ({ use }: Copy) => (use ? folderSize(use) : "Not measured");
const when = (at: DateTime.Utc) => dateAndTime.format(DateTime.toDate(at));
const kind = ({ checkout }: Copy) => (checkout.worktree._tag === "Main" ? "Main copy" : "Worktree");

const copyKey = (copy: Copy) => copy.machine.id + ":" + copy.checkout.path;

const address = (search: Search, copy: Copy) =>
  AppRoute.CleanUp.href({
    search: { ...search, repo: copy.repository.key, on: copy.machine.id, path: copy.checkout.path },
  });

export function measurement<M>(h: Html.H<M>, fleet: Fleet, machine: Machine) {
  return shownTab(machine, "disk")
    ? MachineDiskUse(h, { key: machine.id, props: { fleet, machine, controlsOnly: true } })
    : h.p.class(muted).children("Update the agent to measure this disk.");
}

export function folderList<M>(
  h: Html.H<M>,
  search: Search,
  copies: readonly Copy[],
  options: {
    choices: ReadonlyMap<Copy, Choice | string>;
    selected: ReadonlySet<string>;
    toggle: (id: string) => M;
  },
) {
  if (!copies.length) {
    return h.p
      .attr("role", "status")
      .class("py-16 text-center text-sm text-ink-muted")
      .children("No folders match. Try a different machine or filter.");
  }

  const pageSize = 50;
  const last = Math.ceil(copies.length / pageSize) - 1;
  const page = Math.min(search.page ?? 0, last);
  const to = (number: number) => AppRoute.CleanUp.href({ search: { ...search, page: number } });

  const columns =
    "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 pe-3 md:grid-cols-[minmax(0,1fr)_minmax(8rem,0.55fr)_10rem_8rem]";

  return h.div.class("space-y-2").children(
    h.div.class("divide-y divide-line rounded-xl border border-line bg-surface text-sm").children(
      h.div
        .class(columns, "py-2 ps-11 text-xs font-medium text-ink-muted max-md:hidden")
        .children(
          "Repo and folder",
          h.span.children("Machine and Git"),
          h.span.children("Last changed"),
          h.span.class("text-end").children("Size"),
        ),
      copies.slice(page * pageSize, (page + 1) * pageSize).map((copy, index) => {
        const { repository, machine, checkout, branch, git, use, measuredAt } = copy;

        const key = copyKey(copy);
        const current = search.from === key;

        const option = options.choices.get(copy);
        const id = option && !Predicate.isString(option) ? option.id : null;
        const checked = id !== null && options.selected.has(id);

        const reason =
          Predicate.isString(option) && option !== git && machine.connection._tag !== "Offline"
            ? option
            : null;

        const row = h.a
          .key(key)
          .attrs({
            href: address({ ...search, from: key }, copy),
            autofocus: current ? "" : undefined,
          })
          .class(columns, "group scroll-mt-20 py-3 hover:bg-fill-hover focus-visible:relative");

        return h.div
          .key(key)
          .class(
            "grid grid-cols-[2.75rem_minmax(0,1fr)] items-stretch hover:bg-fill-hover",
            checked ? "bg-accent-soft" : "",
          )
          .children(
            h.label.class("grid min-h-11 place-items-center").children(
              h.input
                .attrs({
                  type: "checkbox",
                  "aria-label": "Select " + checkout.path + " on " + machineLabel(machine),
                  "aria-describedby": reason ? `reason-${index}` : undefined,
                })
                .class("size-4 accent-accent")
                .disabled(!id)
                .checked(checked)
                .on("change", () => options.toggle(id ?? "")),
            ),
            (current ? row.onMount(revealSelected()) : row).children(
              h.div
                .class("min-w-0")
                .children(
                  h.div
                    .class("flex flex-wrap items-baseline gap-x-2 wrap-anywhere")
                    .children(
                      h.span
                        .class("font-semibold group-hover:underline")
                        .children(repository.label),
                      h.span.class(muted).children(branch),
                    ),
                  h.div
                    .attr("title", checkout.path)
                    .class("truncate text-[0.8125rem] text-ink-muted")
                    .children(checkout.path),
                ),
              h.div
                .class(
                  "min-w-0 wrap-anywhere max-md:col-span-2 max-md:flex max-md:flex-wrap max-md:gap-x-2",
                )
                .children(
                  h.div.children(
                    machineLabel(machine),
                    machine.connection._tag === "Offline" && " (offline)",
                  ),
                  h.div.class(muted).children(kind(copy), " · ", git),
                  reason &&
                    h.div
                      .attr("id", `reason-${index}`)
                      .class("text-xs text-changes")
                      .children(reason),
                ),
              h.div
                .class(
                  "max-md:col-span-2 max-md:flex max-md:flex-wrap max-md:gap-x-2 max-md:text-[0.8125rem] max-md:text-ink-muted",
                )
                .children(
                  use?.changedAt
                    ? h.span
                        .attr("title", when(use.changedAt))
                        .children(
                          h.span.class("md:sr-only").children("Changed "),
                          dateOnly.format(DateTime.toDate(use.changedAt)),
                        )
                    : "Change date unknown",
                  !search.machine &&
                    measuredAt &&
                    h.div
                      .attr("title", when(measuredAt))
                      .class(muted)
                      .children("Measured ", dateOnly.format(DateTime.toDate(measuredAt))),
                ),
              h.div
                .class("text-end tabular-nums max-md:col-start-2 max-md:row-start-1")
                .children(
                  h.div.class("font-semibold").children(size(copy)),
                  use &&
                    use.rebuildableBytes > 0 &&
                    h.div.class(muted).children(fileSize(use.rebuildableBytes), " rebuildable"),
                ),
            ),
          );
      }),
    ),
    last > 0 &&
      h.nav
        .attr("aria-label", "Folder pages")
        .class("flex items-center justify-center gap-4 text-sm")
        .children(
          page > 0 &&
            h.a
              .attr("href", to(page - 1))
              .class(link)
              .children("Previous"),
          `Page ${page + 1} of ${last + 1}`,
          page < last &&
            h.a
              .attr("href", to(page + 1))
              .class(link)
              .children("Next"),
        ),
  );
}

function total(copies: readonly Copy[]) {
  const bytes = copies.reduce((sum, copy) => sum + (copy.use?.bytes ?? 0), 0);

  if (copies.every((copy) => !copy.use)) {
    return "Not measured";
  }

  return (
    (copies.some((copy) => !copy.use || copy.use.incomplete) ? "At least " : "") + fileSize(bytes)
  );
}

function folderDetail<M>(h: Html.H<M>, fleet: Fleet, copy: Copy) {
  const { machine, checkout, repository, branch, git, use, measuredAt } = copy;

  const fact = (name: string, value: string) =>
    h.div
      .key(name)
      .class("grid grid-cols-[minmax(7rem,0.5fr)_1fr] gap-2 py-2")
      .children(
        h.dt.class("text-ink-muted").children(name),
        h.dd.class("wrap-anywhere").children(value),
      );

  return h.section.class("min-w-0 rounded-xl border border-line bg-surface p-4 sm:p-5").children(
    h.div
      .class("flex flex-wrap items-baseline justify-between gap-x-4")
      .children(
        h.h2
          .attrs({ tabindex: "-1", autofocus: "" })
          .class("text-lg font-semibold wrap-anywhere")
          .children(branch),
        h.span.class("font-semibold tabular-nums").children(size(copy)),
      ),
    h.p.class("mt-1 mb-4 text-ink-muted wrap-anywhere").children(checkout.path),
    use &&
      use.bytes > 0 &&
      Gauge(h, {
        share: Math.min(1, use.rebuildableBytes / use.bytes),
        problem: false,
        fill: "fill-accent",
        ticks: false,
      }),
    h.dl
      .class("my-2 divide-y divide-line")
      .children(
        fact(
          "Machine",
          machineLabel(machine) + (machine.connection._tag === "Offline" ? " (offline)" : ""),
        ),
        fact("Folder", kind(copy)),
        checkout.worktree._tag === "Linked" && fact("Main copy", checkout.worktree.mainPath),
        fact("Git", git),
        fact("Last changed", use?.changedAt ? when(use.changedAt) : "Unknown"),
        fact("Measured", measuredAt ? when(measuredAt) : "Not measured"),
        use &&
          fact("Rebuildable", (use.incomplete ? "At least " : "") + fileSize(use.rebuildableBytes)),
        use?.privateBytes !== undefined && fact("Private estimate", fileSize(use.privateBytes)),
        use?.privateRebuildableBytes !== undefined &&
          fact("Private rebuildable", fileSize(use.privateRebuildableBytes)),
      ),
    use &&
      h.p
        .class(muted)
        .children(
          "Rebuildable files include dependencies and build output. ",
          use.privateBytes !== undefined &&
            "Private estimates exclude shared files. Snapshots can keep space in use.",
        ),
    h.div.class("mt-3 flex flex-wrap gap-x-5").children(
      h.a
        .class(link)
        .attr(
          "href",
          AppRoute.RepositoryGrid.href({
            search: { repo: repository.key, machine: machine.id, path: checkout.path },
          }),
        )
        .children("View Git details"),
      h.a
        .class(link)
        .attr("href", AppRoute.CleanUp.href({ search: { machine: machine.id } }))
        .children("Clean up ", machineLabel(machine)),
    ),
    h.div.class("mt-2").children(measurement(h, fleet, machine)),
  );
}

export function repoFolders<M>(
  h: Html.H<M>,
  fleet: Fleet,
  search: Search,
  copies: readonly Copy[],
) {
  const { repo, on, path, ...list } = search;
  const groups = Map.groupBy(copies, (copy) => copy.machine);

  const selected =
    on === undefined
      ? copies[0]
      : copies.find((copy) => copy.machine.id === on && copy.checkout.path === path);

  const repository = fleet.repositories.find((item) => item.key === repo);

  return h.div.class("mx-auto w-full max-w-6xl space-y-3 px-4 py-3 text-sm sm:px-6").children(
    h.a
      .class(link)
      .attr("href", AppRoute.CleanUp.href({ search: list }))
      .children("Back to Clean up"),
    h.div
      .class("flex flex-wrap items-baseline justify-between gap-x-3")
      .children(
        h.h1
          .class("text-xl font-semibold wrap-anywhere")
          .children(repository?.label ?? "Repository unavailable"),
        copies.length > 0 &&
          h.span
            .class("text-ink-muted")
            .children(plural(copies.length, "folder"), " · ", total(copies)),
      ),
    h.div.class("grid items-start gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]").children(
      h.div
        .class("min-w-0 md:col-start-2 md:row-start-1")
        .children(
          selected
            ? folderDetail(h, fleet, selected)
            : h.p.attr("role", "status").children("This folder is no longer listed."),
        ),
      copies.length > 0 &&
        h.nav
          .attr("aria-label", "Repository folders")
          .onMount(
            revealCurrent({
              current: selected ? address(search, selected) : null,
              loaded: true,
              listed: true,
              searching: false,
            }),
          )
          .class(
            "min-w-0 divide-y divide-line rounded-xl border border-line bg-surface md:col-start-1 md:row-start-1 md:max-h-[70dvh] md:overflow-auto",
          )
          .children(
            Array.from(groups, ([machine, group]) =>
              h.section.key(machine.id).children(
                h.h2
                  .class(
                    "flex items-baseline justify-between gap-2 bg-fill-hover px-3 py-2 font-medium wrap-anywhere",
                  )
                  .children(machineLabel(machine), h.span.class(muted).children(total(group))),
                group.map((copy) =>
                  h.a
                    .key(copy.checkout.path)
                    .attrs({
                      href: address(search, copy),
                      "aria-current": copy === selected ? "page" : undefined,
                    })
                    .class(
                      "block px-3 py-2.5 hover:bg-fill-hover aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-text",
                    )
                    .children(
                      h.div
                        .class("flex items-baseline justify-between gap-3")
                        .children(
                          h.span.class("font-medium wrap-anywhere").children(copy.branch),
                          h.span.class("shrink-0 tabular-nums").children(size(copy)),
                        ),
                      h.div
                        .class(muted, "truncate")
                        .attr("title", copy.checkout.path)
                        .children(copy.checkout.path),
                    ),
                ),
              ),
            ),
          ),
    ),
  );
}
