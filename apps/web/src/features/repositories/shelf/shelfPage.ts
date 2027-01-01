import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { PathBar } from "#/ui/PathBar.ts";
import { plural } from "#/ui/plural.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";

import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter, type PageFilter } from "../../overview/filters/pageFilters.ts";
import { toolbarSearch } from "../../overview/overviewSearch.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { keepListFocus } from "./keepListFocus.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export function matchesSearch(query: string | undefined, fields: ReadonlyArray<string>) {
  const text = fields.join("\n").toLowerCase();

  return (query ?? "")
    .toLowerCase()
    .split(/\s+/u)
    .every((word) => text.includes(word));
}

export function kindFilter<M, Kind extends string>(options: {
  readonly names: Readonly<Record<Kind, string>>;
  readonly kinds: ReadonlyArray<Kind>;
  readonly present: ReadonlyArray<Kind>;
  readonly active: Kind | undefined;
  readonly onChange: (kind: Kind | null) => M;
}) {
  const { names, kinds, present, active, onChange } = options;

  return singleFilter({
    id: "kind",
    active,
    label: (kind) => names[kind],
    options: kinds.map((kind) => ({
      value: kind,
      label: names[kind],
      count: present.filter((value) => value === kind).length,
    })),
    onChange: (kind) => onChange(kind ?? null),
  });
}

export function machineFilter<M>(options: {
  readonly machines: ReadonlyArray<Machine>;
  readonly present: ReadonlyArray<MachineId>;
  readonly active: MachineId | undefined;
  readonly onChange: (machine: MachineId | null) => M;
}) {
  const { machines, present, active, onChange } = options;
  const byId = new Map(machines.map((machine) => [machine.id, machine]));

  return singleFilter({
    id: "machine",
    picture: (id) => byId.get(id),
    active,
    label: (id) => {
      const machine = byId.get(id);

      return machine ? machineLabel(machine) : "Removed machine";
    },
    options: machines
      .filter(({ id }) => present.includes(id))
      .map((machine) => ({
        value: machine.id,
        label: machineLabel(machine),
        count: present.filter((id) => id === machine.id).length,
      })),
    onChange: (id) => onChange(id ?? null),
  });
}

export function shelfPage<M, Listed, Opened>(
  h: Html.H<M>,
  options: {
    readonly name: "Archive" | "Trash";
    readonly query: string | undefined;
    readonly total: number;
    readonly shown: number;
    readonly filters: ReadonlyArray<PageFilter<M>>;
    readonly empty: string | null;
    readonly onSearch: (query: string) => M;
    readonly onClearFilters: M;
    readonly onShowAll: M;
    readonly actions: View.Children<M, never> | null;
    readonly notice: View.Content<M> | null;
    readonly list: View.Children<M, Listed>;
    readonly dialog: View.Content<M, Opened> | null;
  },
) {
  const { name, query, total, shown, filters, empty, onSearch } = options;

  return h.div
    .onMount(keepListFocus({}))
    .class("flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4 sm:px-6")
    .children(
      repositoryViews(h, "grid", { admin: true }),
      PathBar(h, {
        name,
        levels: [{ name: "Grid", href: AppRoute.RepositoryGrid.href() }],
        label: "Repos path",
        backLabel: "Back to Grid",
        opensPage: true,
      }),
      FilterBar(h, {
        toolbar: true,
        key: "filters",
        shown: true,
        status: {
          text: empty === null ? null : plural(shown, "item"),
          hint: null,
          note: null,
          searching: false,
        },
        search: toolbarSearch(h, {
          shown: true,
          label: `Search ${name}`,
          value: query ?? "",
          onSearch,
          onClear: onSearch(""),
        }),
        filters,
        onClear: options.onClearFilters,
        actions: options.actions,
      }),
      options.notice,
      shown > 0
        ? options.list
        : empty !== null &&
            h.div
              .class(
                "flex flex-wrap items-center justify-center gap-2 rounded-xl border border-line bg-surface p-5 text-sm text-ink-muted",
              )
              .children(
                total === 0
                  ? empty
                  : [
                      "No matches.",
                      Button(h, { tone: "quiet", onPress: options.onShowAll }).children("Show all"),
                    ],
              ),
      options.dialog,
    );
}
