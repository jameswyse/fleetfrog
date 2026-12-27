import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { AppRoute, CopyAge, CopySort, CopyState } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { CopySizes } from "@fleetfrog/protocol/domain/diskUse";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { listedCopies, workingCopies } from "./copies.ts";
import { folderList, measurement, repoFolders } from "./FolderSizes.ts";

export class LiveCopySizes extends Query.StreamService<LiveCopySizes>()("web/LiveCopySizes", {
  args: {},
  success: watchResult(Schema.Array(CopySizes)),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchCopySizes())),
  );
}

const Message = UiSchema.TaggedEnum({
  Searched: { query: Schema.String },
  FocusedSearch: {},
  Cleared: {},
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  Filtered: { show: Schema.NullOr(CopyState) },
  ChangedAge: { age: Schema.NullOr(CopyAge) },
  Sorted: { sort: Schema.NullOr(CopySort) },
  ClearedFilters: {},
});

const searchRef = Html.ref("Folder search", "input");

const states = {
  finished: "Finished",
  edits: "With edits",
  main: "Main copies",
  worktrees: "Worktrees",
  merged: "Merged",
  rebuildable: "With rebuildable files",
};

const by = { oldest: "Oldest first", rebuildable: "Most rebuildable", repo: "Repo name" };
const period = (days: string) => "Unchanged for " + days + "+ days";

export const CleanUpPage = Html.component({
  name: "CleanUpPage",
  props: Schema.Struct({ route: AppRoute.subset(["CleanUp"]) }),
  model: Schema.Null,
  message: Message,
  queries: { hub: repositoryQuery, sizes: { query: LiveCopySizes, args: () => ({}) } },
})
  .make({
    init: () => null,
    subscriptions: ({ props, queries }) => [
      queries.sizes.waiting && Router.unsettled,
      !props.route.search.repo &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.FocusedSearch() }]),
    ],
    update: {
      Searched: ($, { query }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            q: query || undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      FocusedSearch: ($) =>
        $.run(
          HtmlCommand.focus(searchRef, () => Component.noop),
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      Cleared: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: undefined, page: undefined }).pipe(
            Command.asNoop,
          ),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      ChoseMachine: ($, { machine }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machine: machine ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      Filtered: ($, { show }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            show: show ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedAge: ($, { age }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            age: age ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      Sorted: ($, { sort }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            sort: sort ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      ClearedFilters: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            show: undefined,
            machine: undefined,
            age: undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
    },
    view: (h) => {
      const { hub, sizes } = h.queries;
      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page", "Repositories");
      }

      if (!AsyncResult.isSuccess(sizes)) {
        return pageLoadingMark(h, "Hub");
      }

      if (sizes.value._tag === "Failed") {
        return h.p.attr("role", "alert").class("py-16 text-center").children(sizes.value.message);
      }

      const { search } = h.props.route;
      const copies = workingCopies(fleet, sizes.value.value, search.repo);

      if (search.repo !== undefined) {
        return repoFolders(h, fleet, search, copies);
      }

      const listed = listedCopies(copies, search);
      const machines = fleet.machines.filter((machine) => machine.features.repositories);
      const selected = machines.find((machine) => machine.id === search.machine);

      return h.div.class("flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6").children(
        h.h1
          .attrs({ tabindex: "-1", autofocus: search.from ? undefined : "" })
          .class("sr-only")
          .children("Clean up"),
        FilterBar(h, {
          key: "filters",
          shown: true,
          navigation: repositoryViews(h, "clean-up", { admin: true }),
          status: {
            text: plural(listed.length, "folder"),
            hint: null,
            note: null,
            searching: false,
          },
          search: overviewSearch(h, {
            inputRef: searchRef,
            label: "Search repos and folders",
            value: search.q ?? "",
            shortcut: true,
            onSearch: (query) => Message.Searched({ query }),
            onClear: Message.Cleared(),
          }),
          filters: [
            singleFilter({
              id: "machine",
              active: search.machine,
              label: (id) => {
                const machine = machines.find((item) => item.id === id);

                return machine ? machineLabel(machine) : "Unknown machine";
              },
              options: machines.map((machine) => ({
                value: machine.id,
                label: machineLabel(machine),
                count: null,
              })),
              onChange: (value) => Message.ChoseMachine({ machine: value ?? null }),
            }),
            singleFilter({
              id: "state",
              active: search.show,
              label: (value) => states[value],
              options: CopyState.literals.map((value) => ({
                value,
                label: states[value],
                count: null,
              })),
              onChange: (value) => Message.Filtered({ show: value ?? null }),
            }),
            singleFilter({
              id: "period",
              active: search.age,
              label: period,
              options: CopyAge.literals.map((value) => ({
                value,
                label: period(value),
                count: null,
              })),
              onChange: (value) => Message.ChangedAge({ age: value ?? null }),
            }),
          ],
          onClear: Message.ClearedFilters(),
          actions: [
            Select(h, {
              tone: "soft",
              className: "text-sm max-md:[&_select]:min-h-11",
              element: h.select
                .attr("aria-label", "Sort folders")
                .value(search.sort ?? "largest")
                .on("change", ({ value }) =>
                  Message.Sorted({
                    sort: CopySort.literals.find((item) => item === value) ?? null,
                  }),
                ),
              children: [
                h.option.key("largest").attr("value", "largest").children("Largest first"),
                ...CopySort.literals.map((value) =>
                  h.option.key(value).attr("value", value).children(by[value]),
                ),
              ],
            }),
          ],
        }),
        h.div
          .class("flex flex-wrap items-center justify-between gap-2 text-sm")
          .children(
            h.h2
              .class("font-semibold wrap-anywhere")
              .children(
                selected
                  ? machineLabel(selected)
                  : search.machine
                    ? "Machine unavailable"
                    : "All machines",
              ),
            selected
              ? measurement(h, fleet, selected)
              : h.p
                  .class("text-[0.8125rem] text-ink-muted")
                  .children("Sizes update daily. Choose a machine to measure again."),
          ),
        search.show === "finished" &&
          h.p
            .class("text-sm text-ink-muted")
            .children(
              "Finished folders have no edits and were unchanged for at least seven days, or one day for merged branches.",
            ),
        folderList(h, search, listed),
      );
    },
  })
  .pipe(Component.provide([LiveCopySizes.layer]));
