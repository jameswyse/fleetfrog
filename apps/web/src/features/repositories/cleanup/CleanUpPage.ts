import { Effect, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { AppRoute, CopyAge, CopySort, CopyState } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { CopySizes } from "@fleetfrog/protocol/domain/diskUse";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { fileSize } from "../folderSize.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { listedCopies, workingCopies } from "./copies.ts";
import { folderList, measurement, repoFolders } from "./FolderSizes.ts";
import { ReviewRemoval, reviewClosed } from "./ReviewRemoval.ts";
import { Choice, choice } from "./selection.ts";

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
  ChangedMode: { builds: Schema.Boolean },
  Toggled: { id: Schema.String },
  Selected: { ids: Schema.Array(Schema.String) },
  Reviewed: { items: Schema.Array(Choice) },
  ClosedReview: reviewClosed,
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
  model: Schema.Struct({
    builds: Schema.Boolean,
    ids: Schema.Array(Schema.String),
    cleared: Schema.Array(Schema.String),
    review: Schema.NullOr(Schema.Array(Choice)),
  }),
  message: Message,
  queries: { hub: repositoryQuery, sizes: { query: LiveCopySizes, args: () => ({}) } },
})
  .make({
    init: () => ({ builds: false, ids: [], cleared: [], review: null }),
    subscriptions: ({ props, queries }) => [
      queries.sizes.waiting && Router.unsettled,
      !props.route.search.repo &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.FocusedSearch() }]),
    ],
    update: {
      ChangedMode: ($, { builds }) =>
        builds === $.model.builds ? $.model : $.evolve({ builds, ids: [] }),
      Toggled: ($, { id }) =>
        $.evolve({
          ids: $.model.ids.includes(id)
            ? $.model.ids.filter((key) => key !== id)
            : [...$.model.ids, id],
        }),
      Selected: ($, { ids }) => $.evolve({ ids }),
      Reviewed: ($, { items }) => $.evolve({ review: items }),
      ClosedReview: ($, { submitted, cleared }) =>
        $.evolve({
          review: null,
          ids: submitted ? [] : $.model.ids,
          cleared: [...$.model.cleared, ...cleared],
        }),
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
    view: (h, model) => {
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
      const { builds, ids, review } = model;
      const clearedIds = new Set(model.cleared);

      const choices = new Map(
        listed.map((copy) => {
          const item = choice(copy, { builds });

          return [
            copy,
            !Predicate.isString(item) && clearedIds.has(item.id) ? "Cleared · measure again" : item,
          ] as const;
        }),
      );

      const selectedIds = new Set(ids);
      const selectedItems: Choice[] = [];
      const suggested: string[] = [];

      for (const [copy, item] of choices) {
        if (Predicate.isString(item)) {
          continue;
        }

        if (selectedIds.has(item.id)) {
          selectedItems.push(item);
        }

        if (builds || (copy.finished && copy.checkout.worktree._tag === "Linked")) {
          suggested.push(item.id);
        }
      }

      const count = selectedItems.length;
      const suggestedCount = Math.min(suggested.length, maximumBatchRuns);
      const saving = selectedItems.reduce((sum, item) => sum + item.saving, 0);

      const mode = (value: boolean, label: string) =>
        Button(h, {
          tone: builds === value ? "secondary" : "quiet",
          size: "compact",
          className: "max-md:min-h-11",
          onPress: Message.ChangedMode({ builds: value }),
        })
          .attr("aria-pressed", builds === value ? "true" : "false")
          .children(label);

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
              "Finished folders have no edits and are merged or unchanged for at least seven days.",
            ),
        h.div.class("flex flex-wrap items-center justify-between gap-2 text-sm").children(
          h.div
            .attrs({ role: "group", "aria-label": "What to clear" })
            .class("flex items-center rounded-lg bg-fill-hover p-1 max-md:w-full max-md:*:grow")
            .children(mode(false, "Remove folders"), mode(true, "Clear rebuildable files")),
          h.div
            .class(
              "grid w-full grid-cols-2 items-center gap-1 md:flex md:flex-auto md:justify-between md:gap-2 lg:w-auto",
            )
            .children(
              Button(h, {
                tone: "quiet",
                size: "compact",
                className: "max-md:min-h-11 max-md:whitespace-normal",
                disabled: !count && !suggested.length,
                onPress: Message.Selected({
                  ids: count ? [] : suggested.slice(0, maximumBatchRuns),
                }),
              }).children(
                count
                  ? "Clear selection"
                  : builds
                    ? "Select " + String(suggestedCount) + " with files"
                    : "Select " + plural(suggestedCount, "finished worktree"),
              ),
              h.p
                .attr("role", "status")
                .class(
                  "text-[0.8125rem] text-ink-muted tabular-nums max-md:order-last max-md:col-span-2 max-md:text-center",
                )
                .children(
                  count
                    ? String(count) + " selected · frees ≈ " + fileSize(saving)
                    : builds
                      ? "Keep folders and code"
                      : "Keep branches",
                ),
              Button(h, {
                tone: "primary",
                disabled: !count || count > maximumBatchRuns,
                className: "max-md:min-h-11",
                onPress: Message.Reviewed({ items: selectedItems }),
              }).children(builds ? "Review files" : "Review removal"),
            ),
        ),
        count > maximumBatchRuns &&
          h.p
            .attr("role", "alert")
            .children("Select up to " + String(maximumBatchRuns) + " folders at a time."),
        folderList(h, search, listed, {
          choices,
          selected: selectedIds,
          toggle: (id) => Message.Toggled({ id }),
        }),
        review &&
          ReviewRemoval(h, {
            key: "review",
            props: { items: review, builds },
            onEmit: {
              Closed: ({ submitted, cleared }) => Message.ClosedReview({ submitted, cleared }),
            },
          }),
      );
    },
  })
  .pipe(Component.provide([LiveCopySizes.layer]));
