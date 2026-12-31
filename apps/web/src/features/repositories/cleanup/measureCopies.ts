import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { CopyScan } from "@fleetfrog/protocol/domain/diskUse";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machineBlocker } from "../../actions/actionAvailability.ts";
import { fileSize } from "../folderSize.ts";
import { Completed } from "./selection.ts";
import { stepLabel } from "./stepCount.ts";

import type { Html } from "effect/ui/html";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

export class MeasureCopies extends Command.Service<MeasureCopies>()("web/MeasureCopies", {
  args: { machineId: MachineId },
  success: CopyScan,
  group: ["machineId"],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .request((client) => client.MeasureCopies(input))
          .pipe(
            Effect.orElseSucceed(() =>
              CopyScan.cases.Failed.make({ message: "Couldn't reach the machine. Try again." }),
            ),
          ),
    ),
  );
}

export const Scan = Schema.Struct({
  machineId: MachineId,
  elapsed: Schema.Int,
  result: Schema.NullOr(CopyScan),
  skipped: Schema.Array(Schema.String),
  cleared: Schema.optionalKey(Schema.Array(Completed)),
});
export type Scan = typeof Scan.Type;

function applyCleanup(
  result: Extract<CopyScan, { _tag: "Measured" }>,
  completed: readonly Completed[],
) {
  const paths = new Map(completed.map((item) => [item.path, item]));

  const checkouts = result.checkouts.flatMap((use) => {
    const done = paths.get(use.path);

    if (!done || done.target.folderId !== use.cleanup?.folderId) {
      return [use];
    }

    if (done.folders.length === 0) {
      return [];
    }

    const stamps = new Map(done.folders.map((folder) => [folder.path, folder.stamp]));

    if (
      !use.rebuildableFolders?.length ||
      use.rebuildableFolders.some((folder) => stamps.get(folder.path) !== folder.stamp)
    ) {
      return [use];
    }

    const cleared = {
      ...use,
      bytes: Math.max(0, use.bytes - use.rebuildableBytes),
      privateBytes: Math.max(
        0,
        (use.privateBytes ?? use.bytes) - (use.privateRebuildableBytes ?? use.rebuildableBytes),
      ),
      rebuildableBytes: 0,
      privateRebuildableBytes: 0,
      rebuildableFolders: [],
    };

    if (use.cleanup.buildStamp) {
      delete cleared.cleanup;
    }

    return [cleared];
  });

  return { ...result, checkouts };
}

export function finishedScan(scan: Scan, result: CopyScan, fleet: Fleet | null): Scan {
  if (result._tag === "Failed") {
    return { ...scan, result };
  }

  const paths = new Set(result.checkouts.map((use) => use.path));
  const skipped: string[] = [];

  for (const { checkouts } of fleet?.repositories ?? []) {
    for (const { machineId, checkout } of checkouts) {
      if (
        machineId === result.machineId &&
        checkout.placement._tag === "Repositories" &&
        !paths.has(checkout.path)
      ) {
        skipped.push(
          checkout.path + (checkout.unavailable ? " · Unavailable" : " · Outside this scan"),
        );
      }
    }
  }

  return {
    machineId: scan.machineId,
    elapsed: scan.elapsed,
    result: scan.cleared ? applyCleanup(result, scan.cleared) : result,
    skipped,
  };
}

export function afterCleanup(scans: readonly Scan[], completed: readonly Completed[]) {
  const byMachine = Map.groupBy(completed, (item) => item.machineId);

  return scans.map((scan) => {
    const removed = byMachine.get(scan.machineId);

    if (!removed || scan.result?._tag === "Failed") {
      return scan;
    }

    if (!scan.result) {
      const paths = new Map([...(scan.cleared ?? []), ...removed].map((item) => [item.path, item]));

      return { ...scan, cleared: Array.from(paths.values()) };
    }

    return { ...scan, result: applyCleanup(scan.result, removed) };
  });
}

function blocker(machine: Machine) {
  if (machine.connection._tag !== "Online") {
    return "Offline";
  }

  const { capabilities } = machine.connection;

  if (
    !capabilities.measuresDiskUse ||
    !capabilities.checksCleanup ||
    !capabilities.clearsRebuildable
  ) {
    return "Update the agent";
  }

  return machineBlocker(machine, "Trash");
}

export function pickMachines<M>(
  h: Html.H<M>,
  machines: readonly Machine[],
  selected: readonly MachineId[],
  toggle: (id: MachineId) => M,
  measure: (ids: MachineId[]) => M,
) {
  const ids = machines.flatMap((machine) =>
    selected.includes(machine.id) && !blocker(machine) ? [machine.id] : [],
  );

  return h.div.class("w-full space-y-4").children(
    h.div
      .class("space-y-1")
      .children(
        h.h2
          .class(
            "text-xl font-semibold max-md:flex max-md:flex-wrap max-md:items-center max-md:justify-between max-md:gap-x-2",
          )
          .children("Measure repo folders", stepLabel(h, 1)),
        h.p
          .class("text-sm text-ink-muted")
          .children(
            "Choose the machines to scan. Each machine's folders appear as soon as its scan finishes.",
          ),
      ),
    h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
      h.div
        .attr("aria-hidden", "true")
        .class(
          "hidden grid-cols-[minmax(0,1fr)_10rem_10rem] lg:grid-cols-[minmax(0,1fr)_10rem_10rem_minmax(0,1fr)] border-b border-line bg-fill-hover ps-19 pe-4 py-2 text-end text-sm font-medium text-ink-muted md:grid",
        )
        .children(
          h.span.class("text-start").children("Machine"),
          h.span.children("Free space"),
          h.span.children("Disk size"),
        ),
      machines.map((machine) => {
        const reason = blocker(machine);
        const disk = machine.usage?.disks.find((entry) => entry.holdsHome);

        return h.label
          .key(machine.id)
          .class(
            "flex items-center gap-3 px-4 py-4 text-sm max-xs:gap-1 max-xs:px-1.5 max-xs:wrap-anywhere",
            !reason && "cursor-pointer " + rowHighlight,
          )
          .children(
            h.input
              .attr("type", "checkbox")
              .class("size-4 shrink-0 accent-accent enabled:cursor-pointer")
              .checked(ids.includes(machine.id))
              .disabled(Boolean(reason))
              .on("change", () => toggle(machine.id)),
            MachineGlyph(h, { key: machine.id, machine, className: "size-5 shrink-0" }),
            h.span
              .class(
                "grid min-w-0 grow gap-y-1 md:grid-cols-[minmax(0,1fr)_10rem_10rem] lg:grid-cols-[minmax(0,1fr)_10rem_10rem_minmax(0,1fr)]",
              )
              .children(
                h.span.class("font-medium wrap-anywhere").children(machineLabel(machine)),
                reason
                  ? h.span.class("text-ink-muted md:col-span-2 md:text-end").children(reason)
                  : disk && [
                      h.span
                        .class("tabular-nums md:text-end")
                        .children(
                          fileSize(disk.freeBytes),
                          h.span
                            .class("text-ink-muted md:sr-only")
                            .children(" free of " + fileSize(disk.totalBytes)),
                        ),
                      h.span
                        .attr("aria-hidden", "true")
                        .class("hidden text-end tabular-nums text-ink-muted md:block")
                        .children(fileSize(disk.totalBytes)),
                    ],
              ),
          );
      }),
      !machines.length &&
        h.p.class("p-4 text-sm").children("No machines have repositories turned on."),
    ),
    h.div
      .class("flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-sm")
      .children(
        h.span.attr("role", "status").children(plural(ids.length, "machine") + " selected"),
        Button(h, { tone: "primary", disabled: !ids.length, onPress: measure(ids) }).children(
          ids.length ? "Measure " + plural(ids.length, "machine") : "Measure folders",
        ),
      ),
  );
}

export function scanStatus<M>(
  h: Html.H<M>,
  scans: readonly Scan[],
  machines: readonly Machine[],
  retry: (id: MachineId) => M,
  stop: (id: MachineId) => M,
) {
  return scans.map(({ machineId, elapsed, result, skipped }) => {
    const machine = machines.find(({ id }) => id === machineId);
    const name = machine ? machineLabel(machine) : "Removed machine";
    const problem = result?._tag === "Failed" ? result.message : null;
    const count = result?._tag === "Measured" ? result.checkouts.length : 0;

    const incomplete =
      result?._tag === "Measured" &&
      (result.incomplete || result.checkouts.some((use) => use.incomplete));

    const status = incomplete
      ? "Scan incomplete"
      : count || !skipped.length
        ? plural(count, "folder")
        : null;

    return h.div
      .key(machineId)
      .class("flex flex-wrap items-center gap-x-3 text-sm")
      .children(
        h.span
          .class("font-medium")
          .children(machine ? MachineLabel(h, { key: machineId, machine }) : name),
        !result && Spinner(h),
        h.span
          .class("tabular-nums", problem || incomplete ? "text-changes" : "text-ink-muted")
          .children(result ? (problem ?? status) : "Measuring · " + String(elapsed) + "s"),
        incomplete && count > 0 && h.span.class("text-ink-muted").children(plural(count, "folder")),
        skipped.length > 0 &&
          h.details
            .class("min-w-0 wrap-anywhere")
            .children(
              h.summary
                .class("cursor-pointer text-ink-muted underline underline-offset-4")
                .children(String(skipped.length) + " skipped"),
              h.ul
                .class("space-y-1 py-2 font-mono text-xs")
                .children(skipped.map((path) => h.li.key(path).children(path))),
            ),
        result
          ? machine &&
              Button(h, {
                tone: "quiet",
                size: "compact",
                className: "pointer-coarse:min-h-11",
                onPress: retry(machineId),
                disabled: Boolean(blocker(machine)),
              }).children(problem || incomplete ? "Try again" : "Rescan")
          : Button(h, {
              size: "compact",
              className: "pointer-coarse:min-h-11",
              onPress: stop(machineId),
            }).children("Stop"),
      );
  });
}
