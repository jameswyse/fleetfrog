import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { CopyIconButton } from "#/ui/CopyIconButton.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { isDiskPast, nearlyFullDisk } from "@fleetfrog/protocol/domain/disk";
import {
  copiesBytes,
  diskUseBreakdown,
  measuredCopies,
  unchangedCopies,
} from "@fleetfrog/protocol/domain/diskUseSummary";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import { describeDiskPlace } from "./diskNames.ts";
import { ChangeMeasuring, LiveDiskUse } from "./diskUse.ts";
import { diskUseLabels } from "./diskUseLabels.ts";
import { formatDiskSize } from "./systemFormat.ts";

import type {
  DiskMeasurement,
  DiskUse,
  DiskUseGroup,
  DiskUseKind,
  LargeItem,
} from "@fleetfrog/protocol/domain/diskUse";
import type { MeasuredCopy } from "@fleetfrog/protocol/domain/diskUseSummary";

const fewestCopies = 10;

const CopyFilter = Schema.Literals(["all", "unchanged"]);
type CopyFilter = typeof CopyFilter.Type;

const Message = UiSchema.TaggedEnum({
  RequestedMeasurement: {},
  RequestedStop: {},
  Answered: { problem: Schema.NullOr(Schema.String) },
  ChoseCopies: { filter: CopyFilter },
  ToggledAll: {},
});
type Message = typeof Message.Type;

const measuringNotice = notice("measure-disk");

const changeMeasuring = (
  { id: machineId }: Machine,
  change: "MeasureDiskUse" | "StopMeasuringDiskUse",
) =>
  Command.map(ChangeMeasuring.make({ machineId, change }), ({ problem }) =>
    Message.Answered({ problem }),
  );

const describeSize = ({ bytes, incomplete }: Pick<DiskUseGroup, "bytes" | "incomplete">) =>
  incomplete ? `At least ${formatDiskSize(bytes)}` : formatDiskSize(bytes);

function groupHref(kind: DiskUseKind, { id: machineId, features }: Machine) {
  switch (kind) {
    case "repositories":
      return features.repositories
        ? AppRoute.Machine.href({ params: { machineId }, search: { tab: "repos" } })
        : null;
    case "trash":
      return AppRoute.Trash.href();
    case "archive":
      return AppRoute.Archive.href();
    case "rebuildable":
    case "sessions":
    case "containers":
    case "package-caches":
      return null;

    default: {
      const _exhaustive: never = kind;

      return _exhaustive;
    }
  }
}

function describeParts({ kind, bytes, parts }: DiskUseGroup) {
  if (bytes === 0) {
    return "Couldn't be read";
  }

  return kind === "trash" || kind === "archive"
    ? null
    : parts.map((part) => `${part.name} ${formatDiskSize(part.bytes)}`).join(", ");
}

function useRow(
  h: Html.H<Message>,
  {
    key,
    label,
    href,
    detail,
    size,
    share,
  }: {
    readonly key: string;
    readonly label: string;
    readonly href: string | null;
    readonly detail: string | null;
    readonly size: string;
    readonly share: number;
  },
) {
  return h.li
    .key(key)
    .class("space-y-1.5 px-4 py-3")
    .children(
      h.div
        .class("flex flex-wrap items-baseline justify-between gap-x-4")
        .children(
          href === null
            ? h.span.class("font-medium").children(label)
            : h.a
                .attr("href", href)
                .class("font-medium text-accent-text hover:underline")
                .children(label),
          h.span.class("font-semibold tabular-nums").children(size),
        ),
      Gauge(h, { share, problem: false, ticks: false }),
      detail !== null &&
        h.p.class("text-[0.8125rem] wrap-anywhere text-ink-muted tabular-nums").children(detail),
    );
}

function breakdown(h: Html.H<Message>, use: DiskUse, machine: Machine) {
  const { groups, used } = diskUseBreakdown(use);
  const shareOf = (bytes: number) => (used === 0 ? 0 : Math.min(1, bytes / used));

  return h.ul.class(sectionBody).children(
    groups.map((group) =>
      useRow(h, {
        key: group.kind,
        label: diskUseLabels[group.kind],
        href: groupHref(group.kind, machine),
        detail: describeParts(group),
        size: group.bytes === 0 ? "Unknown" : describeSize(group),
        share: shareOf(group.bytes),
      }),
    ),
  );
}

const largeItemLabels = {
  folder: null,
  rebuildable: "Can be rebuilt",
  temporary: "Temporary files",
} satisfies Record<LargeItem["kind"], string | null>;

function largeItemRow(h: Html.H<Message>, item: LargeItem) {
  const label = largeItemLabels[item.kind];

  return h.li
    .key(item.path)
    .class("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2.5")
    .children(
      h.div.class("flex min-w-0 items-center gap-x-1.5").children(
        h.div
          .class("min-w-0")
          .children(
            h.span
              .attrs({ dir: "ltr", translate: "no" })
              .class("block font-mono text-[0.8125rem] wrap-anywhere")
              .children(item.path),
            label !== null &&
              h.span.class("mt-0.5 block text-[0.8125rem] text-ink-muted").children(label),
          ),
        CopyIconButton(h, {
          key: `copy ${item.path}`,
          props: { label: `Copy path ${item.path}`, text: item.path },
        }),
      ),
      h.span.class("text-end font-semibold tabular-nums").children(describeSize(item)),
    );
}

function largeItems(h: Html.H<Message>, { disk, largeItems: found, localSnapshots = 0 }: DiskUse) {
  const items = found?.items ?? [];
  const showsSnapshots = localSnapshots > 0 && isDiskPast(nearlyFullDisk.starts, disk);

  return (
    (items.length > 0 || showsSnapshots) &&
    h.section.attr("aria-labelledby", "large-items-title").children(
      h.div
        .class(titleHeading)
        .children(
          h.h3
            .attr("id", "large-items-title")
            .class("text-base font-semibold")
            .children("Other large files and folders"),
        ),
      h.ul.class(sectionBody).children(
        items.map((item) => largeItemRow(h, item)),
        showsSnapshots &&
          h.li
            .key("snapshots")
            .class("px-4 py-2.5")
            .children(
              h.p
                .class("font-medium")
                .children(
                  plural(localSnapshots, "Time Machine snapshot", "Time Machine snapshots"),
                ),
              h.p
                .class("mt-0.5 text-[0.8125rem] text-ink-muted")
                .children(
                  "Deleted files stay on the disk until their snapshots go. To delete snapshots, open Disk Utility and choose View › Show APFS Snapshots.",
                ),
            ),
      ),
    )
  );
}

function copyRow(h: Html.H<Message>, { use, repository }: MeasuredCopy, machine: Machine) {
  return h.li.key(use.path).children(
    h.a
      .attr(
        "href",
        AppRoute.Repositories.href({
          search: { repo: repository.key, machine: machine.id, path: use.path },
        }),
      )
      .class(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2.5 focus-visible:-outline-offset-2 " +
          rowHighlight,
      )
      .children(
        h.span.class("min-w-0").children(
          h.span.class("block truncate font-semibold").children(repository.label),
          h.span.class("block font-mono text-xs wrap-anywhere text-ink-muted").children(use.path),
          h.span
            .class("mt-0.5 flex flex-wrap gap-x-4 text-[0.8125rem] text-ink-muted tabular-nums")
            .children(
              use.changedAt !== null &&
                h.span.children(
                  "Changed ",
                  RelativeTime(h, {
                    key: `changed ${use.path}`,
                    props: { at: use.changedAt, format: "phrase" },
                  }),
                ),
              use.rebuildableBytes > 0 &&
                h.span.children(
                  `${formatDiskSize(use.rebuildableBytes)} is dependencies and build output`,
                ),
            ),
        ),
        h.span.class("text-end font-semibold tabular-nums").children(describeSize(use)),
      ),
  );
}

function copies(
  h: Html.H<Message>,
  {
    use,
    all,
    machine,
    filter,
    expanded,
  }: {
    readonly use: DiskUse;
    readonly all: ReadonlyArray<MeasuredCopy>;
    readonly machine: Machine;
    readonly filter: CopyFilter;
    readonly expanded: boolean;
  },
) {
  const unchanged = unchangedCopies(all, use);
  const chosen = filter === "all" ? all : unchanged;
  const shown = expanded ? chosen : chosen.slice(0, fewestCopies);

  const filters = [
    { value: "all", label: "All" },
    { value: "unchanged", label: "Unchanged for a month" },
  ] as const;

  return h.section.attr("aria-labelledby", "copies-title").children(
    h.div.class(`${titleHeading} flex-wrap justify-between *:my-1`).children(
      h.h3
        .attr("id", "copies-title")
        .class("text-base font-semibold")
        .children("Largest working copies"),
      h.div
        .attrs({ role: "group", "aria-label": "Working copies" })
        .class("flex rounded-md bg-fill p-0.5 max-xs:flex-wrap")
        .children(
          filters.map(({ value, label }) =>
            h.button
              .key(value)
              .attrs({ type: "button", "aria-pressed": value === filter ? "true" : "false" })
              .on("click", Message.ChoseCopies({ filter: value }))
              .class(
                "min-h-7 rounded border border-transparent px-2.5 text-[0.8125rem] font-medium text-ink-muted hover:text-ink aria-pressed:border-line aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-xs pointer-coarse:min-h-9",
              )
              .children(label),
          ),
        ),
    ),
    h.div.class(sectionBody).children(
      h.ul.children(shown.map((copy) => copyRow(h, copy, machine))),
      h.div
        .class(
          "flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[0.8125rem] text-ink-muted not-first:border-t not-first:border-line",
        )
        .children(
          chosen.length > fewestCopies &&
            h.button
              .attr("type", "button")
              .on("click", Message.ToggledAll())
              .class("min-h-6 font-medium text-accent-text hover:underline")
              .children(expanded ? "Show fewer" : `Show all ${chosen.length}`),
          h.p
            .attr("role", "status")
            .class("tabular-nums")
            .children(
              chosen.length === 0
                ? "No working copies unchanged for a month."
                : `${plural(chosen.length, "working copy", "working copies")}, ${formatDiskSize(copiesBytes(chosen))}`,
            ),
        ),
    ),
  );
}

function measureButton(
  h: Html.H<Message>,
  {
    measuring,
    measured,
    online,
  }: { readonly measuring: boolean; readonly measured: boolean; readonly online: boolean },
) {
  return Button(h, {
    tone: measured || measuring ? "secondary" : "primary",
    size: measured ? "compact" : "regular",
    disabled: !online && !measuring,
    focusableWhenDisabled: true,
    onPress: measuring ? Message.RequestedStop() : Message.RequestedMeasurement(),
  }).children(measuring ? "Stop" : measured ? "Measure again" : "Measure disk");
}

function measuringStatus(
  h: Html.H<Message>,
  measurement: DiskMeasurement,
  { latest, online }: { readonly latest: DiskUse | null; readonly online: boolean },
) {
  return h.div
    .attr("role", "status")
    .class("flex min-h-5 min-w-0 flex-wrap gap-x-3 text-[0.8125rem] text-ink-muted")
    .children(
      measurement._tag === "Measuring" &&
        !online &&
        h.span.key("waiting").children("Measurement will restart when the machine reconnects."),
      measurement._tag === "Measuring" &&
        online &&
        h.span
          .key("measuring")
          .class("flex items-center gap-2")
          .children(
            Spinner(h),
            h.span.children(
              "Measuring, started ",
              RelativeTime(h, {
                key: "started",
                props: { at: measurement.startedAt, format: "phrase" },
              }),
            ),
          ),
      measurement._tag === "Failed" &&
        h.span.key("failed").class("text-danger").children(measurement.message),
      latest !== null &&
        h.span.key("measured").children(
          "Measured ",
          RelativeTime(h, {
            key: "measured-at",
            props: { at: latest.measuredAt, format: "phrase" },
          }),
          !online && measurement._tag === "Idle" && ". The machine is offline.",
        ),
      measurement._tag === "Idle" &&
        latest === null &&
        !online &&
        h.span.key("offline").children("You can measure it when the machine is online."),
    );
}

export const MachineDiskUse = Html.component({
  name: "MachineDiskUse",
  props: Schema.Struct({
    fleet: Fleet,
    machine: Machine,
    controlsOnly: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({ filter: CopyFilter, expanded: Schema.Boolean }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    diskUse: {
      query: LiveDiskUse,
      args: ({ props }) => ({ machineId: props.machine.id }),
    },
  },
})
  .make({
    init: () => ({ filter: "all", expanded: false }),
    update: {
      RequestedMeasurement: ($) =>
        $.send(ToastProvider, measuringNotice.cleared).run(
          changeMeasuring($.props.machine, "MeasureDiskUse"),
        ),
      RequestedStop: ($) => $.run(changeMeasuring($.props.machine, "StopMeasuringDiskUse")),
      Answered: ($, { problem }) =>
        problem === null ? $.model : $.send(ToastProvider, measuringNotice.failed(problem)),
      ChoseCopies: ($, { filter }) => $.evolve({ filter, expanded: false }),
      ToggledAll: ($) => $.evolve({ expanded: (expanded) => !expanded }),
    },
    view: (h, { filter, expanded }) => {
      const { fleet, machine } = h.props;
      const watched = AsyncResult.isSuccess(h.queries.diskUse) ? h.queries.diskUse.value : null;

      if (watched === null) {
        return paneLoadingMark(h, "Hub");
      }

      if (watched._tag === "Failed") {
        return h.p
          .attr("role", "alert")
          .class("py-16 text-center text-sm text-danger")
          .children(watched.message);
      }

      const { latest, measurement } = watched.value;
      const online = machine.connection._tag === "Online";
      const measuring = measurement._tag === "Measuring";
      const button = measureButton(h, { measuring, measured: latest !== null, online });
      const status = measuringStatus(h, measurement, { latest, online });

      if (h.props.controlsOnly) {
        return h.div.class("flex flex-wrap items-center gap-x-3 gap-y-1").children(status, button);
      }

      const controls = h.div.class("flex flex-wrap items-center gap-3").children(
        machine.features.repositories &&
          h.a
            .attr("href", AppRoute.CleanUp.href({ search: { machine: machine.id } }))
            .class(
              "inline-flex min-h-9 items-center text-sm font-medium text-accent-text hover:underline pointer-coarse:min-h-11",
            )
            .children("Clean up"),
        button,
      );

      if (latest === null) {
        return h.div
          .class(
            "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-center",
          )
          .children(
            h.h3.class("text-base font-semibold").children("Disk breakdown"),
            controls,
            status,
          );
      }

      const found = measuredCopies(latest, fleet, machine.id);

      return h.div.class("space-y-6").children(
        h.section.attr("aria-labelledby", "disk-use-title").children(
          h.div.class(`${titleHeading} flex-wrap justify-between *:my-1`).children(
            h.div.class("flex min-w-0 flex-wrap items-baseline gap-x-2.5").children(
              h.h3
                .attr("id", "disk-use-title")
                .class("text-base font-semibold")
                .children(`Breakdown for ${describeDiskPlace(latest.disk).label}`),
              status,
            ),
            controls,
          ),
          breakdown(h, latest, machine),
        ),
        largeItems(h, latest),
        found.length > 0 && copies(h, { use: latest, all: found, machine, filter, expanded }),
      );
    },
  })
  .pipe(Component.provide([LiveDiskUse.layer, ChangeMeasuring.layer]));
