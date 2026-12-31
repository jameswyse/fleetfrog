import { Predicate, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ArrowLeft, Check } from "lucide";

import { AppRoute, CopyAge, CopySort, CopyState } from "#/app/routes.ts";
import { currentSnapshot, currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { allowsPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { cleanupMachineName } from "@fleetfrog/protocol/domain/containerCleanup";
import { CopyScan } from "@fleetfrog/protocol/domain/diskUse";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { ArchiveDialog } from "../../archive/ArchiveDialog.ts";
import { usesSharedArchive } from "../../archive/SharedArchive.ts";
import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { fileSize } from "../folderSize.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { listedCopies, workingCopies } from "./copies.ts";
import { folderList, folderRef, initialOpen, repoGroups, repoRef } from "./FolderSizes.ts";
import {
  afterCleanup,
  finishedScan,
  MeasureCopies,
  pickMachines,
  Scan,
  scanStatus,
} from "./measureCopies.ts";
import { PackageCaches } from "./PackageCaches.ts";
import { FollowCleanup, ReviewRemoval, reviewClosed } from "./ReviewRemoval.ts";
import { Choice, Completed, choice } from "./selection.ts";
import { stepCount, stepLabel } from "./stepCount.ts";

const Message = UiSchema.TaggedEnum({
  Archiving: { open: Schema.Boolean },
  Archived: {},
  Picked: { machineId: MachineId },
  Measured: { machineId: MachineId, result: CopyScan },
  Started: { ids: Schema.Array(MachineId) },
  Retried: { machineId: MachineId },
  Stopped: { machineId: MachineId },
  Tick: {},
  Back: {},
  ChoseCaches: {},
  ReviewingCaches: { open: Schema.Boolean },
  ChangedMode: { builds: Schema.Boolean },
  Expanded: { keys: Schema.Array(Schema.String) },
  Toggled: { id: Schema.String, open: Schema.Array(Schema.String) },
  Selected: { ids: Schema.Array(Schema.String), open: Schema.Array(Schema.String) },
  ClearedSelection: {
    repo: Schema.NullOr(Schema.String),
    folder: Schema.NullOr(Schema.Struct({ machineId: MachineId, path: Schema.String })),
  },
  Reviewed: { items: Schema.Array(Choice), open: Schema.Array(Schema.String) },
  ClosedReview: reviewClosed,
  ClearedFolders: {
    completed: Schema.Array(Completed),
  },
  Searched: { query: Schema.String },
  FocusedSearch: {},
  Cleared: {},
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  Filtered: { show: Schema.NullOr(CopyState) },
  ChangedAge: { age: Schema.NullOr(CopyAge) },
  Sorted: { sort: Schema.NullOr(CopySort) },
  ClearedFilters: {},
});

const measure = (machineId: MachineId) =>
  MeasureCopies.make({ machineId }).pipe(
    Command.map((result) => Message.Measured({ machineId, result })),
  );

const pending = (machineId: MachineId): Scan => ({
  machineId,
  elapsed: 0,
  result: null,
  skipped: [],
});

const headingRef = Html.ref("Clean up step", "h1");
export const focusStep = HtmlCommand.focus(headingRef, () => Component.noop);
const searchRef = Html.ref("Folder search", "input");

const states = {
  finished: "Finished",
  edits: "With edits",
  main: "Main copies",
  worktrees: "Worktrees",
  merged: "Merged",
  rebuildable: "With build files",
};

const by = { oldest: "Oldest first", rebuildable: "Most build files", repo: "Repo name" };
const period = (days: string) => "Unchanged for " + days + "+ days";

export const CleanUpPage = Html.component({
  name: "CleanUpPage",
  props: Schema.Struct({ route: AppRoute.subset(["CleanUp"]) }),
  model: Schema.Struct({
    open: Schema.NullOr(Schema.Array(Schema.String)),
    archiving: Schema.Boolean,
    caches: Schema.Boolean,
    reviewingCaches: Schema.Boolean,
    builds: Schema.Boolean,
    ids: Schema.Array(Schema.String),
    picked: Schema.Array(MachineId),
    scans: Schema.Array(Scan),
    review: Schema.NullOr(Schema.Array(Choice)),
  }),
  message: Message,
  queries: { hub: repositoryQuery },
})
  .make({
    init: ({ props }) => {
      const machine = props.route.search.machine;

      return {
        open: null,
        archiving: false,
        caches: false,
        reviewingCaches: false,
        builds: false,
        ids: [],
        picked: machine ? [machine] : [],
        scans: [],
        review: null,
      };
    },
    subscriptions: ({ model }) => [
      model.scans.some(({ result }) => !result) &&
        Subscription.make(
          "elapsed",
          Stream.tick("1 second").pipe(
            Stream.drop(1),
            Stream.map(() => Message.Tick()),
          ),
        ),
      model.scans.length > 0 &&
        !model.caches &&
        !model.review &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.FocusedSearch() }]),
    ],
    update: {
      Archiving: ($, { open }) => $.evolve({ archiving: open }),
      Archived: ($) => $.evolve({ archiving: false, ids: [] }),
      Picked: ($, { machineId }) =>
        $.evolve({
          picked: $.model.picked.includes(machineId)
            ? $.model.picked.filter((id) => id !== machineId)
            : [...$.model.picked, machineId],
        }),
      Started: ($, { ids }) =>
        $.evolve({ scans: ids.map(pending), picked: ids }).run(
          focusStep,
          ...ids.map(measure),
          Router.patchSearch(AppRoute, $.props.route, { machine: undefined }).pipe(Command.asNoop),
        ),
      Retried: ($, { machineId }) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.machineId === machineId ? pending(machineId) : scan,
          ),
        }).run(measure(machineId)),
      Stopped: ($, { machineId }) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.machineId === machineId
              ? { ...scan, result: CopyScan.cases.Failed.make({ message: "Stopped" }) }
              : scan,
          ),
        }).run(Command.interrupt(MeasureCopies, { machineId })),
      Tick: ($) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.result ? scan : { ...scan, elapsed: scan.elapsed + 1 },
          ),
        }),
      Measured: ($, { machineId, result }) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.machineId === machineId && !scan.result
              ? finishedScan(scan, result, currentFleet($.queries.hub))
              : scan,
          ),
        }),
      Back: ($) =>
        $.evolve({ scans: [], ids: [], open: null, caches: false, reviewingCaches: false }).run(
          focusStep,
          Command.interrupt(MeasureCopies),
          Command.interrupt(FollowCleanup),
        ),
      ChoseCaches: ($) => $.evolve({ caches: true, ids: [] }),
      ReviewingCaches: ($, { open }) => {
        const next = $.evolve({ reviewingCaches: open });

        return open ? next : next.run(focusStep);
      },
      ChangedMode: ($, { builds }) =>
        !$.model.caches && builds === $.model.builds
          ? $.model
          : $.evolve({ builds, ids: [], caches: false }),
      Expanded: ($, { keys }) => $.evolve({ open: keys }),
      Toggled: ($, { id, open }) =>
        $.evolve({
          open,
          ids: $.model.ids.includes(id)
            ? $.model.ids.filter((key) => key !== id)
            : [...$.model.ids, id],
        }),
      Selected: ($, { ids, open }) => $.evolve({ ids, open }),
      ClearedSelection: ($, { repo, folder }) => {
        const focus =
          repo && !folder
            ? HtmlCommand.focus(repoRef.at(repo), () => Component.noop)
            : HtmlCommand.focus(
                folder ? folderRef(folder.machineId, folder.path) : searchRef,
                () => Component.noop,
              );

        return $.evolve({ ids: [] }).run(focus);
      },
      Reviewed: ($, { items, open }) => $.evolve({ review: items, open }).run(focusStep),
      ClosedReview: ($, { submitted, completed, watch }) => {
        const next = $.evolve({
          review: null,
          ids: submitted ? [] : $.model.ids,
          scans: afterCleanup($.model.scans, completed),
        });

        return watch
          ? next.run(
              focusStep,
              FollowCleanup.make({ batchId: watch, items: $.model.review ?? [] }).pipe(
                Command.map((items) => Message.ClearedFolders({ completed: items })),
              ),
            )
          : next.run(focusStep);
      },
      ClearedFolders: ($, { completed }) =>
        $.evolve({ scans: afterCleanup($.model.scans, completed) }),
      Searched: ($, { query }) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            q: query || undefined,
          }).pipe(Command.asNoop),
        ),
      FocusedSearch: ($) =>
        $.run(
          HtmlCommand.focus(searchRef, () => Component.noop),
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      Cleared: ($) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, { q: undefined }).pipe(Command.asNoop),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      ChoseMachine: ($, { machine }) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            machine: machine ?? undefined,
          }).pipe(Command.asNoop),
        ),
      Filtered: ($, { show }) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            show: show ?? undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedAge: ($, { age }) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            age: age ?? undefined,
          }).pipe(Command.asNoop),
        ),
      Sorted: ($, { sort }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            sort: sort ?? undefined,
          }).pipe(Command.asNoop),
        ),
      ClearedFilters: ($) =>
        $.evolve({ open: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            show: undefined,
            machine: undefined,
            age: undefined,
          }).pipe(Command.asNoop),
        ),
    },
    view: (h, model) => {
      const { hub } = h.queries;
      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page", "Repositories");
      }

      const { scans, picked, builds, ids, review } = model;
      const machines = fleet.machines.filter((machine) => machine.features.repositories);
      const step = review || model.reviewingCaches ? 3 : scans.length ? 2 : 1;

      const names = ["Measure", "Choose", "Review"];

      const backToMeasure = () =>
        h.button
          .attrs({ type: "button", "aria-label": "Back to Measure" })
          .class("inline-flex min-h-11 items-center gap-1.5 text-accent-text hover:text-ink")
          .on("click", Message.Back());

      const steps = h.ol
        .attr("aria-label", "Clean up")
        .class("flex items-center gap-4 py-2 text-sm max-md:hidden", model.caches && "md:min-h-15")
        .children(
          names.map((name, index) => {
            const active = step === index + 1;

            const done = step > index + 1;

            const number = h.span
              .class(
                "grid size-6 place-items-center rounded-full text-xs",
                active
                  ? "bg-accent text-accent-ink"
                  : done
                    ? "bg-fill-hover text-clean"
                    : "bg-fill-hover",
              )
              .children(done ? Icon(h, Check, "size-4") : String(index + 1));

            return h.li
              .key(name)
              .attr("aria-current", active ? "step" : undefined)
              .class(
                "flex items-center gap-1.5 font-medium",
                index < 2 &&
                  "grow after:ms-1 after:grow after:border-t after:border-line sm:after:ms-3",
                active ? "text-accent-text" : "text-ink-muted",
              )
              .children(
                step === 2 && index === 0
                  ? backToMeasure().children(
                      number,
                      h.span.class("underline underline-offset-4").children(name),
                    )
                  : [number, name],
              );
          }),
        );

      const page = h.div.class(
        "group/cleanup flex min-w-0 flex-col gap-3 px-4 pt-3 pb-6 sm:px-6 max-md:[&_button]:min-h-11 max-md:[&_summary]:min-h-11 max-md:[&_input[type=search]]:scroll-mb-40",
      );

      const heading = h.h1
        .ref(headingRef)
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("sr-only scroll-mt-24")
        .children("Clean up · ", names[step - 1], " ", stepCount(step));

      const navigation = repositoryViews(h, "clean-up", { admin: true }).class(
        "max-md:w-full max-md:[&_a]:min-h-[44px] max-md:[&_a]:min-w-[44px] max-md:[&_a]:flex-auto max-md:[&_a]:justify-center max-md:[&_a]:px-0.5",
        "max-xs:grid max-xs:grid-cols-2 max-xs:text-center max-xs:wrap-anywhere max-xs:[&_a]:whitespace-normal",
      );

      if (!scans.length) {
        return page.children(
          heading,
          navigation,
          steps,
          pickMachines(
            h,
            machines,
            picked,
            (machineId) => Message.Picked({ machineId }),
            (selected) => Message.Started({ ids: selected }),
          ),
        );
      }

      const statuses = scanStatus(
        h,
        scans.filter((scan) => !review || !scan.result),
        machines,
        (machineId) => Message.Retried({ machineId }),
        (machineId) => Message.Stopped({ machineId }),
      );

      if (review) {
        return page.children(
          heading,
          navigation,
          steps,
          ...statuses,
          ReviewRemoval(h, {
            key: "review",
            props: { items: review, builds, machines },
            onEmit: { Closed: Message.ClosedReview },
          }),
        );
      }

      const mode = (value: boolean, label: string) =>
        Button(h, {
          tone: !model.caches && builds === value ? "secondary" : "quiet",
          size: "compact",
          className: "max-md:min-h-11",
          onPress: Message.ChangedMode({ builds: value }),
        })
          .attr("aria-pressed", !model.caches && builds === value ? "true" : "false")
          .children(label);

      const hosts = machines.flatMap((machine) =>
        scans.some((scan) => scan.machineId === machine.id) &&
        machine.connection._tag === "Online" &&
        machine.connection.capabilities.cleansPackageCaches &&
        allowsPermission(machine.connection.capabilities, "repositories")
          ? [{ machine: machine.id, name: cleanupMachineName(machine, fleet.machines) }]
          : [],
      );

      const modes = h.div
        .attrs({ role: "group", "aria-label": "What to clear" })
        .class(
          "flex items-center rounded-lg bg-fill-hover p-1 max-md:w-full max-md:*:flex-1 max-md:*:whitespace-normal max-md:*:px-1 max-xs:flex-col max-xs:*:w-full max-xs:*:flex-auto max-xs:*:wrap-anywhere",
        )
        .children(
          mode(false, "Remove folders"),
          mode(true, "Clear build files"),
          (model.caches || hosts.length > 0) &&
            Button(h, {
              tone: model.caches ? "secondary" : "quiet",
              size: "compact",
              className: "max-md:min-h-11",
              onPress: Message.ChoseCaches(),
            })
              .attr("aria-pressed", model.caches ? "true" : "false")
              .children("Package caches"),
        );

      if (model.caches) {
        return page.children(
          heading,
          navigation,
          steps,
          !model.reviewingCaches &&
            h.div.class("flex flex-wrap items-center justify-between gap-3").children(
              h.h2
                .class(
                  "flex flex-wrap items-center justify-between gap-2 text-xl font-semibold max-md:w-full",
                )
                .children("Choose caches", stepLabel(h, 2)),
              backToMeasure()
                .class("md:hidden")
                .children(Icon(h, ArrowLeft, "size-4"), "Measure"),
              modes,
            ),
          PackageCaches(h, {
            key: "caches",
            props: { hosts },
            onEmit: { Reviewing: Message.ReviewingCaches, Done: () => Message.Back() },
          }),
        );
      }

      const { search } = h.props.route;
      const readings = scans.flatMap(({ result }) => (result?._tag === "Measured" ? [result] : []));
      const copies = workingCopies(fleet, readings).filter((copy) => copy.use);
      const listed = listedCopies(copies, search);
      const groups = repoGroups(listed, search, { builds });
      const openKeys = model.open ?? initialOpen(groups, search);
      const open = new Set<string>(openKeys);
      const allOpen = groups.every(({ key }) => open.has(key));
      const selectedPerRepo = new Map<string, number>();
      const visible = new Set(listed);
      const choices = new Map(copies.map((copy) => [copy, choice(copy, { builds })] as const));

      const selectedIds = new Set(ids);
      const selectedItems: Choice[] = [];
      const suggested: string[] = [];
      let hidden = 0;
      const visibleSelections = new Map<string, Choice>();

      for (const [copy, item] of choices) {
        if (Predicate.isString(item)) {
          continue;
        }

        if (selectedIds.has(item.id)) {
          selectedItems.push(item);

          if (visible.has(copy)) {
            visibleSelections.set(item.id, item);
            const key = copy.repository.key;
            selectedPerRepo.set(key, (selectedPerRepo.get(key) ?? 0) + 1);
          } else {
            hidden++;
          }
        }

        if (
          visible.has(copy) &&
          (builds || (copy.finished && copy.checkout.worktree._tag === "Linked"))
        ) {
          suggested.push(item.id);
        }
      }

      const lastVisible = ids.findLast((id) => visibleSelections.has(id));
      const visibleSelection = lastVisible ? visibleSelections.get(lastVisible) : undefined;

      const summariseMachines =
        scans.length > 1 &&
        scans.every(
          ({ result, skipped }) =>
            result?._tag === "Measured" &&
            !result.incomplete &&
            !skipped.length &&
            !result.checkouts.some((use) => use.incomplete),
        );

      const count = selectedItems.length;

      const archive =
        !builds && count === 1
          ? copies.find(
              (copy) =>
                copy.checkout.worktree._tag === "Main" &&
                usesSharedArchive(copy.machine) &&
                copy.machine.id === selectedItems[0]?.machineId &&
                copy.checkout.path === selectedItems[0].path,
            )
          : undefined;

      const snapshot = currentSnapshot(hub);
      const suggestedCount = Math.min(suggested.length, maximumBatchRuns);
      const saving = selectedItems.reduce((sum, item) => sum + item.saving, 0);

      return page.children(
        heading,
        navigation,
        steps,
        h.div.class("flex flex-wrap items-center justify-between gap-3").children(
          h.div
            .class(
              "flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm max-md:w-full max-md:items-start max-md:justify-between max-md:gap-x-2 max-md:gap-y-0",
            )
            .children(
              h.h2
                .class(
                  "text-xl font-semibold max-md:flex max-md:w-full max-md:flex-wrap max-md:items-center max-md:justify-between max-md:gap-x-2",
                )
                .children("Choose folders", stepLabel(h, 2)),
              summariseMachines &&
                h.details
                  .class("max-md:min-w-0 max-md:flex-1 max-xs:basis-full")
                  .children(
                    h.summary
                      .class(
                        "cursor-pointer py-2 text-ink-muted underline underline-offset-4 max-md:py-3",
                      )
                      .children(
                        plural(copies.length, "folder"),
                        " on ",
                        plural(scans.length, "machine"),
                      ),
                    statuses,
                  ),
              backToMeasure()
                .class("ms-auto md:hidden")
                .children(
                  Icon(h, ArrowLeft, "size-4"),
                  h.span.class("underline underline-offset-4").children("Measure"),
                ),
              !summariseMachines &&
                h.div.class("flex flex-wrap items-center gap-x-4").children(statuses),
            ),
          modes,
        ),
        FilterBar(h, {
          key: "filters",
          shown: true,
          status: {
            text: copies.length ? plural(listed.length, "folder") : "",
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
            scans.length > 1 &&
              singleFilter({
                id: "machine",
                picture: (id) => machines.find((machine) => machine.id === id),
                active: search.machine,
                label: (id) => {
                  const machine = machines.find((item) => item.id === id);

                  return machine ? machineLabel(machine) : "Removed machine";
                },
                options: machines
                  .filter((machine) => picked.includes(machine.id))
                  .map((machine) => ({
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
          .class(
            "contents max-md:flex max-md:flex-wrap max-md:items-center max-md:justify-between max-md:gap-x-1",
          )
          .children(
            groups.length > 1 &&
              Button(h, {
                tone: "quiet",
                size: "compact",
                className: "self-end max-md:px-1",
                onPress: Message.Expanded({
                  keys: allOpen ? [] : groups.map((group) => group.key),
                }),
              }).children(allOpen ? "Collapse all" : "Expand all"),
            search.show === "finished" &&
              h.p
                .class("text-sm text-ink-muted")
                .children(
                  "Finished folders have no edits and are merged or unchanged for at least seven days.",
                ),
            h.div.class("flex flex-wrap items-center gap-x-5 gap-y-2 text-sm").children(
              !count &&
                suggestedCount > 0 &&
                Button(h, {
                  tone: "quiet",
                  size: "compact",
                  className: "max-md:px-1 md:ms-auto",
                  onPress: Message.Selected({
                    ids: suggested.slice(0, maximumBatchRuns),
                    open: openKeys,
                  }),
                }).children(
                  builds
                    ? "Select " + String(suggestedCount) + " with files"
                    : "Select " + plural(suggestedCount, "finished worktree"),
                ),
            ),
          ),
        copies.length > 0 &&
          folderList(h, search, groups, {
            builds,
            open,
            selectedPerRepo,
            expand: (key) =>
              Message.Expanded({
                keys: open.has(key) ? Array.from(open).filter((id) => id !== key) : [...open, key],
              }),
            choices,
            selected: selectedIds,
            toggle: (id) => Message.Toggled({ id, open: openKeys }),
          }),
        count > 0 &&
          h.div
            .class(
              "sticky bottom-2 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded-xl border border-line bg-surface-raised p-3 text-sm shadow-lg max-md:group-has-[:focus-visible:not([type=search])]/cleanup:static max-xs:contents",
            )
            .children(
              h.p
                .attr("role", "status")
                .class("me-auto font-medium tabular-nums max-sm:w-full")
                .children(
                  String(count) + " selected",
                  hidden > 0 &&
                    h.span.children(" · ", h.span.children(String(hidden) + " hidden by filters")),
                  saving > 0 ? " · Frees about " + fileSize(saving) : " · No space freed now",
                ),
              Button(h, {
                tone: "quiet",
                onPress: Message.ClearedSelection({
                  repo: visibleSelection?.target.repositoryKey ?? null,
                  folder:
                    visibleSelection && open.has(visibleSelection.target.repositoryKey)
                      ? { machineId: visibleSelection.machineId, path: visibleSelection.path }
                      : null,
                }),
              }).children("Clear"),
              archive &&
                Button(h, { onPress: Message.Archiving({ open: true }) }).children("Archive…"),
              model.archiving &&
                archive &&
                snapshot &&
                ArchiveDialog(h, {
                  key: archive.checkout.path,
                  props: {
                    machine: archive.machine,
                    checkout: archive.checkout,
                    repository: archive.repository,
                    fromWorktree: null,
                    receivedAt: snapshot.receivedAt,
                  },
                  onEmit: {
                    Closed: () => Message.Archiving({ open: false }),
                    Started: () => Message.Archived(),
                  },
                }),
              Button(h, {
                tone: "primary",
                className:
                  "max-xs:sticky max-xs:bottom-2 max-xs:shadow-lg max-xs:group-has-[:focus-visible:not([type=search])]/cleanup:static",
                disabled: count > maximumBatchRuns,
                onPress: Message.Reviewed({ items: selectedItems, open: openKeys }),
              }).children("Review " + plural(count, "folder")),
              count > maximumBatchRuns &&
                h.p
                  .attr("role", "alert")
                  .class("w-full text-danger")
                  .children("Select up to " + String(maximumBatchRuns) + " folders at a time."),
            ),
      );
    },
  })
  .pipe(Component.provide([MeasureCopies.layer, FollowCleanup.layer]));
