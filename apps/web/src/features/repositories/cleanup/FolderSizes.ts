import { DateTime, Predicate } from "effect";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { dateOnly } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { fileSize, folderSize } from "../folderSize.ts";

import type { Copy, Search } from "./copies.ts";
import type { Choice } from "./selection.ts";

const checkbox = Html.ref("Cleanup folder", "input");

export const folderRef = (machineId: string, path: string) =>
  checkbox.at(JSON.stringify([machineId, path]));

export const repoRef = Html.ref("Cleanup repository", "button");

const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

function changedDate(changed: DateTime.Utc, measured?: DateTime.Utc) {
  const date = DateTime.toDate(changed);

  return measured && date.getFullYear() === DateTime.toDate(measured).getFullYear()
    ? dayMonth.format(date)
    : dateOnly.format(date);
}

export function folderGroups(copies: readonly Copy[], sort: Search["sort"]) {
  const groups = Map.groupBy(copies, ({ machine, checkout }) =>
    JSON.stringify([machine.id, clonePath(checkout)]),
  );

  const rows = Array.from(groups, ([key, members]) => ({
    key,
    bytes: members.reduce((sum, copy) => sum + (copy.use?.bytes ?? 0), 0),
    builds: members.reduce((sum, copy) => sum + (copy.use?.rebuildableBytes ?? 0), 0),
    members: members.toSorted(
      (a, b) =>
        Number(a.checkout.worktree._tag === "Linked") -
        Number(b.checkout.worktree._tag === "Linked"),
    ),
  }));

  if (sort === "repo" || sort === "oldest") {
    return rows;
  }

  return rows.toSorted((a, b) =>
    sort === "rebuildable" ? b.builds - a.builds : b.bytes - a.bytes,
  );
}

export function repoGroups(
  copies: readonly Copy[],
  search: Search,
  { builds }: { builds: boolean },
) {
  const groups = Map.groupBy(copies, (copy) => copy.repository.key);

  const rows = Array.from(groups, ([key, members]) => {
    const counted = builds ? members.filter((copy) => copy.use?.rebuildableBytes) : members;
    const machines = new Map(counted.map(({ machine }) => [machine.id, machine]));

    const bytes = members.reduce(
      (sum, { use }) => sum + (builds ? (use?.rebuildableBytes ?? 0) : (use?.bytes ?? 0)),
      0,
    );

    const buildBytes = members.reduce((sum, { use }) => sum + (use?.rebuildableBytes ?? 0), 0);

    return {
      key,
      count: counted.length,
      name: members[0]?.repository.label ?? key,
      members,
      machines:
        machines.size > 2 ? plural(machines.size, "machine") : Array.from(machines.values()),
      bytes,
      buildBytes,
    };
  });

  if (search.sort === "repo" || search.sort === "oldest") {
    return rows;
  }

  return rows.toSorted((a, b) =>
    search.sort === "rebuildable" ? b.buildBytes - a.buildBytes : b.bytes - a.bytes,
  );
}

type Group = ReturnType<typeof repoGroups>[number];

export function initialOpen(groups: readonly Group[], search: Search) {
  const query = search.q?.trim().toLowerCase();

  return groups.flatMap(({ name, key }) =>
    groups.length === 1 ||
    search.show ||
    search.age ||
    (query && !name.toLowerCase().includes(query))
      ? [key]
      : [],
  );
}

interface Options<M> {
  choices: ReadonlyMap<Copy, Choice | string>;
  selected: ReadonlySet<string>;
  toggle: (id: string) => M;
  builds: boolean;
  open: ReadonlySet<string>;
  expand: (key: string) => M;
  selectedPerRepo: ReadonlyMap<string, number>;
}

function folderTrees<M>(
  h: Html.H<M>,
  copies: readonly Copy[],
  search: Search,
  options: Options<M>,
) {
  const muted = "text-[0.8125rem] text-ink-muted";

  return folderGroups(copies, search.sort ?? (options.builds ? "rebuildable" : undefined)).map(
    ({ key, members }) => {
      const hasMain = members[0]?.checkout.worktree._tag === "Main";

      return h.div
        .key(key)
        .class("ms-1 me-1 sm:ms-7")
        .children(
          members.map((copy, index) => {
            const { checkout, machine, use, branch } = copy;
            const option = options.choices.get(copy);
            const id = option && !Predicate.isString(option) ? option.id : null;
            const checked = id !== null && options.selected.has(id);
            const main = checkout.worktree._tag === "Main";
            const nested = !main && hasMain;
            const status = Predicate.isString(option) ? option : copy.git;

            return h.label
              .key(checkout.path)
              .class(
                "relative grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-3 sm:px-4 md:grid-cols-[1rem_minmax(0,1fr)_12rem_8rem]",
                "max-xs:block max-xs:px-2 max-xs:wrap-anywhere max-xs:[&>.absolute]:hidden",
                nested && "ps-10 sm:ps-12",
                checked && "bg-accent-soft",
                id && "cursor-pointer",
                id && !checked && "hover:bg-fill-hover",
              )
              .children(
                main &&
                  members.length > 1 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "absolute start-5 top-[calc(50%+0.75rem)] bottom-0 border-s-2 border-ink-muted sm:start-6",
                    ),
                nested &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "absolute start-5 top-0 h-1/2 w-3 rounded-es-md border-s-2 border-b-2 border-ink-muted sm:start-6 sm:w-4",
                    ),
                nested &&
                  index < members.length - 1 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("absolute start-5 top-0 h-full border-s-2 border-ink-muted sm:start-6"),
                h.input
                  .ref(folderRef(machine.id, checkout.path))
                  .attrs({
                    type: "checkbox",
                    "aria-label": "Select " + checkout.path + " on " + machineLabel(machine),
                  })
                  .class(
                    "size-4 cursor-pointer scroll-mb-40 accent-accent disabled:invisible max-md:row-span-2 max-xs:me-2 max-xs:align-middle max-xs:disabled:hidden",
                  )
                  .disabled(!id)
                  .checked(checked)
                  .on("change", () => options.toggle(id ?? "")),
                h.span
                  .class("min-w-0 wrap-anywhere")
                  .children(
                    h.span
                      .class("font-semibold")
                      .children(
                        main
                          ? MachineLabel(h, { key: machine.id + checkout.path, machine })
                          : branch,
                      ),
                    h.span
                      .class(muted)
                      .children(
                        main ? " · Main copy · " + branch : " · Worktree",
                        !nested &&
                          !main && [
                            " · ",
                            MachineLabel(h, { key: machine.id + checkout.path, machine }),
                          ],
                      ),
                    h.span
                      .class("mt-0.5 block font-mono text-xs whitespace-pre-wrap text-ink-muted")
                      .children(checkout.path),
                  ),
                h.span
                  .class("max-md:col-start-2 max-md:row-start-2 max-xs:block")
                  .children(
                    h.span.class(!id ? "text-ink-muted" : "font-medium").children(status),
                    use?.changedAt &&
                      h.span
                        .class(muted, "md:block")
                        .children(
                          h.span.class("md:hidden").children(" · "),
                          "Changed ",
                          changedDate(use.changedAt, copy.measuredAt),
                        ),
                  ),
                use &&
                  h.span
                    .class(
                      "text-end tabular-nums max-md:col-start-3 max-md:row-span-2 max-md:row-start-1 max-xs:block max-xs:text-start",
                    )
                    .children(
                      h.span
                        .class("block font-semibold")
                        .children(
                          options.builds ? fileSize(use.rebuildableBytes) : folderSize(use),
                        ),
                      !options.builds &&
                        use.rebuildableBytes > 0 &&
                        h.span.class(muted).children(fileSize(use.rebuildableBytes), " build"),
                    ),
              );
          }),
        );
    },
  );
}

export function folderList<M>(
  h: Html.H<M>,
  search: Search,
  groups: readonly Group[],
  options: Options<M>,
) {
  if (!groups.length) {
    return h.p
      .attr("role", "status")
      .class("py-10 text-center text-sm text-ink-muted")
      .children("No folders match these filters.");
  }

  const { builds } = options;

  return h.div
    .class("divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface text-sm")
    .children(
      groups.map(({ key, name, members, machines, bytes, count }) => {
        const open = options.open.has(key);
        const selected = options.selectedPerRepo.get(key) ?? 0;

        const available = members.filter((copy) => {
          const option = options.choices.get(copy);

          return option && !Predicate.isString(option);
        }).length;

        return h.div.key(key).children(
          h.button
            .ref(repoRef.at(key))
            .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
            .class(
              "grid min-h-12 w-full scroll-mb-40 cursor-pointer grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-3 py-2 text-start hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset sm:gap-x-3 sm:px-4 lg:grid-cols-[1rem_minmax(0,1fr)_minmax(0,1.4fr)_9rem_7rem_6rem]",
              "max-xs:block max-xs:px-2 max-xs:wrap-anywhere max-xs:[&>span]:block max-xs:[&>span]:text-start",
              open && "bg-fill-hover",
            )
            .on("click", () => options.expand(key))
            .children(
              Icon(
                h,
                ChevronRight,
                "size-4 text-ink-muted max-xs:float-start max-xs:me-1 max-xs:mt-0.5 " +
                  (open ? "rotate-90" : ""),
              ),
              h.span.attr("title", name).class("min-w-0 truncate font-semibold").children(name),
              h.span
                .class(
                  "truncate text-[0.8125rem] text-ink-muted max-md:wrap-anywhere max-md:whitespace-normal max-lg:col-span-2 max-lg:col-start-2 max-lg:row-start-2",
                )
                .children(
                  plural(count, "folder"),
                  builds && " with build files",
                  machines.length > 0 && " · ",
                  Predicate.isString(machines)
                    ? machines
                    : machines.flatMap((machine, index) => [
                        index > 0 && ", ",
                        MachineLabel(h, { key: key + machine.id, machine }),
                      ]),
                ),
              h.span
                .class(
                  "text-[0.8125rem] tabular-nums text-ink-muted max-lg:col-start-2 max-lg:row-start-3",
                )
                .children(String(available), builds ? " can be cleared" : " can be removed"),
              h.span
                .class(
                  "text-end text-[0.8125rem] font-medium text-accent-text max-lg:col-start-3 max-lg:row-start-3",
                )
                .children(selected > 0 && String(selected) + " selected"),
              h.span
                .class("text-end font-semibold tabular-nums max-lg:col-start-3 max-lg:row-start-1")
                .children(fileSize(bytes)),
            ),
          open && folderTrees(h, members, search, options),
        );
      }),
    );
}
