import { Effect, Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  type CacheChoice,
  CacheCleanupResult,
  PackageCache,
  PackageCacheResult,
  cacheName,
} from "@fleetfrog/protocol/domain/packageCaches";

import { fileSize } from "../folderSize.ts";
import { cacheAction, cacheEffect } from "./cacheCopy.ts";
import { stepLabel } from "./stepCount.ts";

const Host = Schema.Struct({ machine: MachineId, name: Schema.String });
const Scan = Schema.Struct({ ...Host.fields, result: Schema.NullOr(PackageCacheResult) });
const Item = Schema.Struct({ ...Host.fields, cache: PackageCache });
const Items = Schema.Array(Item);
const Outcome = Schema.Struct({ item: Item, result: CacheCleanupResult });
const Results = Schema.Array(Outcome);
const id = ({ machine, cache }: typeof Item.Type) => machine + "/" + cache.tool;

const choice = ({ machine, cache: { tool, stamp } }: typeof Item.Type): CacheChoice => ({
  machine,
  tool,
  stamp,
});

export class MeasureCaches extends Command.Service<MeasureCaches>()("web/MeasureCaches", {
  args: { machine: MachineId },
  success: PackageCacheResult,
  group: ["machine"],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .request((client) => client.MeasurePackageCaches(input))
          .pipe(
            Effect.orElseSucceed(() =>
              PackageCacheResult.cases.Failed.make({
                message: "Couldn't reach the machine. Try again.",
              }),
            ),
          ),
    ),
  );
}

export class CleanCaches extends Command.Service<CleanCaches>()("web/CleanCaches", {
  args: { items: Items },
  success: Results,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ items }) =>
          Effect.forEach(
            Map.groupBy(items, (item) => item.machine).values(),
            (group) =>
              Effect.forEach(group, (item) =>
                hub
                  .write((client) => client.CleanPackageCache(choice(item)), {
                    task: "clean up the cache",
                  })
                  .pipe(
                    Effect.match({
                      onSuccess: (result) => ({ item, result }),
                      onFailure: (error) => ({
                        item,
                        result: { _tag: "Unknown" as const, message: error.message },
                      }),
                    }),
                  ),
              ),
            { concurrency: 4 },
          ).pipe(Effect.map((groups) => groups.flat())),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  HostsChanged: {},
  Measured: { machine: MachineId, result: PackageCacheResult },
  Retry: { machine: MachineId },
  Stop: { machine: MachineId },
  Toggle: { key: Schema.String },
  Clear: {},
  Review: {},
  Back: {},
  Clean: {},
  Finished: { results: Results },
  Done: {},
});

const Events = UiSchema.TaggedEnum({ Reviewing: { open: Schema.Boolean }, Done: {} });
const title = Html.ref("Package cache review", "h2");
export const focusCacheReview = HtmlCommand.focus(title, () => Component.noop);

const measure = (machine: MachineId) =>
  MeasureCaches.make({ machine }).pipe(
    Command.map((result) => Message.Measured({ machine, result })),
  );

function available(scans: readonly (typeof Scan.Type)[], selected: readonly string[]) {
  return scans.flatMap(({ machine, name, result }) =>
    result?._tag === "Measured"
      ? result.caches.flatMap((cache) => {
          const item = { machine, name, cache };

          return !cache.blocked && selected.includes(id(item)) ? [item] : [];
        })
      : [],
  );
}

const cacheSize = (bytes: number) => (bytes === 0 ? "0 bytes" : fileSize(bytes));

function cleanupResult(cache: PackageCache, result: CacheCleanupResult) {
  if (result._tag === "Cleaned") {
    return cache.tool === "go" ? "Build results cleared" : "Unused packages removed";
  }

  if (result._tag === "Skipped") {
    return "Skipped. " + result.message;
  }

  return result._tag === "Unknown" ? result.message : "Failed. " + result.message;
}

function scanProblem(result: Exclude<PackageCacheResult, { _tag: "Measured" }>) {
  return result._tag === "Cleaned" ? "Scan again." : result.message;
}

export const PackageCaches = Html.component({
  name: "PackageCaches",
  props: Schema.Struct({ hosts: Schema.Array(Host) }),
  model: Schema.Struct({
    scans: Schema.Array(Scan),
    selected: Schema.Array(Schema.String),
    review: Schema.NullOr(Items),
    running: Schema.Boolean,
    results: Schema.NullOr(Results),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: ($) =>
      $.set({
        scans: $.props.hosts.map((host) => ({ ...host, result: null })),
        selected: [],
        review: null,
        running: false,
        results: null,
      }).run(...$.props.hosts.map(({ machine }) => measure(machine))),
    onPropsChange: ({ hosts }, previous) =>
      Equal.equals(hosts, previous.hosts) ? undefined : Message.HostsChanged(),
    update: {
      HostsChanged: ($) => {
        const { running, results, review, selected } = $.model;
        const { hosts } = $.props;

        if (running || results) {
          return $.model;
        }

        if (!hosts.length) {
          return $.emit(Events.Done());
        }

        const previous = new Map($.model.scans.map((scan) => [scan.machine, scan]));

        const scans = hosts.map((host) => ({
          ...host,
          result: previous.get(host.machine)?.result ?? null,
        }));

        const kept = available(scans, selected).map(id);
        const lost = review?.some((item) => !kept.includes(id(item)));

        const removed = $.model.scans.filter(
          (scan) => !hosts.some((host) => host.machine === scan.machine),
        );

        const next = $.evolve({ scans, selected: kept, review: lost ? null : review }).run(
          ...removed.map(({ machine }) => Command.interrupt(MeasureCaches, { machine })),
          ...hosts
            .filter(({ machine }) => !previous.has(machine))
            .map(({ machine }) => measure(machine)),
        );

        return lost ? next.emit(Events.Reviewing({ open: false })) : next;
      },
      Measured: ($, { machine, result }) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.machine === machine && !scan.result ? { ...scan, result } : scan,
          ),
        }),
      Stop: ($, { machine }) =>
        $.evolve({
          scans: $.model.scans.map((scan) =>
            scan.machine === machine
              ? { ...scan, result: PackageCacheResult.cases.Skipped.make({ message: "Stopped" }) }
              : scan,
          ),
        }).run(Command.interrupt(MeasureCaches, { machine })),
      Retry: ($, { machine }) =>
        $.evolve({
          selected: $.model.selected.filter((key) => !key.startsWith(machine + "/")),
          scans: $.model.scans.map((scan) =>
            scan.machine === machine ? { ...scan, result: null } : scan,
          ),
        }).run(measure(machine)),
      Toggle: ($, { key }) =>
        $.evolve({
          selected: $.model.selected.includes(key)
            ? $.model.selected.filter((value) => value !== key)
            : [...$.model.selected, key],
        }),
      Clear: ($) => $.evolve({ selected: [] }),
      Review: ($) => {
        const review = available($.model.scans, $.model.selected);

        return review.length
          ? $.evolve({ review })
              .emit(Events.Reviewing({ open: true }))
              .run(focusCacheReview)
          : $.model;
      },
      Back: ($) =>
        $.model.running || $.model.results
          ? $.model
          : $.evolve({ review: null }).emit(Events.Reviewing({ open: false })),
      Clean: ($) =>
        $.model.review && !$.model.running && !$.model.results
          ? $.evolve({ running: true }).run(
              CleanCaches.make({ items: $.model.review }).pipe(
                Command.map((results) => Message.Finished({ results })),
              ),
            )
          : $.model,
      Finished: ($, { results }) => $.evolve({ results, running: false }).run(focusCacheReview),
      Done: ($) => $.emit(Events.Done()),
    },
    view: (h, { scans, selected, review, running, results }) => {
      const grid =
        "md:grid-cols-[clamp(10rem,14vw,16rem)_5rem_5rem_minmax(0,1fr)_minmax(0,1.25fr)]";

      const row =
        "grid min-w-0 items-start gap-x-4 gap-y-1 px-4 py-3 text-sm wrap-anywhere " + grid;

      const footer = h.div.class(
        "bottom-actions mt-auto flex flex-wrap items-center justify-end gap-2 rounded-xl border border-line bg-surface-raised p-3 text-sm max-xs:*:max-w-full max-xs:*:wrap-anywhere",
      );

      const heading = h.div
        .attr("aria-hidden", "true")
        .class(
          "hidden gap-x-4 bg-fill-hover px-4 py-2 text-sm font-medium text-ink-muted md:grid " +
            grid,
        )
        .children(
          h.span.children("Cache"),
          h.span.class("text-end").children(results ? "Before" : "Size"),
          results && h.span.class("text-end").children("Now"),
          h.span.class("ps-2 md:col-start-4").children("Location"),
          h.span.children(results ? "Result" : review ? "What happens" : "Action"),
        );

      const location = (cache: PackageCache) =>
        h.div.class("min-w-0 md:ps-2").children(
          h.code.class("block text-xs/5 text-ink-muted").children(cache.path),
          review &&
            !results &&
            cache.otherPaths.length > 0 &&
            h.details.children(
              h.summary
                .class("cursor-pointer content-center text-accent-text md:py-1")
                .children("Download and tool cache locations"),
              cache.otherPaths.map((path) =>
                h.code.class("block text-xs/5 text-ink-muted").children(path),
              ),
            ),
        );

      const name = (item: typeof Item.Type) =>
        h.span
          .class("font-medium")
          .children(
            cacheName(item.cache.tool),
            h.span.class("block font-normal text-ink-muted").children(item.name),
          );

      const panel = h.div.class(
        "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
      );

      const size = (cache: PackageCache) =>
        h.span.class("text-end font-medium tabular-nums").children(cacheSize(cache.bytes));

      if (review) {
        const first = review[0]?.cache.tool;

        const verb =
          first && review.every(({ cache }) => cache.tool === first)
            ? cacheAction(first)
            : "Clean up " + plural(review.length, "cache");

        return h.div.class("flex flex-1 flex-col gap-3").children(
          h.h2
            .ref(title)
            .attrs({ tabindex: "-1" })
            .class(
              "flex flex-wrap items-center justify-between gap-2 text-xl font-semibold md:min-h-10",
            )
            .children(
              results
                ? "Cleanup results"
                : running
                  ? "Cleaning up…"
                  : "Review " + plural(review.length, "cache"),
              !running && !results && stepLabel(h, 3),
            ),
          panel.children(
            heading,
            review.map((item) => {
              const { cache } = item;
              const result = results?.find((outcome) => id(item) === id(outcome.item))?.result;

              const now =
                result?._tag === "Cleaned" || result?._tag === "Skipped"
                  ? result.nowBytes
                  : undefined;

              return h.div
                .key(id(item))
                .class(row, "max-md:grid-cols-[1fr_auto]")
                .children(
                  name(item),
                  results
                    ? h.div
                        .class("text-end tabular-nums md:contents")
                        .children(
                          h.span
                            .class("block")
                            .children(
                              (now !== undefined || result?._tag === "Skipped") && [
                                cacheSize(cache.bytes),
                                h.span.class("md:sr-only").children(" before"),
                              ],
                            ),
                          h.span
                            .class("block font-medium")
                            .children(
                              now !== undefined && [
                                cacheSize(now),
                                h.span.class("md:sr-only").children(" now"),
                              ],
                            ),
                        )
                    : size(cache),
                  h.div.class("max-md:col-span-full md:col-start-4").children(location(cache)),
                  h.div
                    .class("max-md:col-span-full")
                    .children(
                      result
                        ? h.p
                            .class(result._tag === "Cleaned" ? "text-clean" : "text-changes")
                            .children(cleanupResult(cache, result))
                        : [
                            h.p.children(cacheEffect(cache.tool)),
                            h.code
                              .class("mt-1 block text-xs text-ink-muted")
                              .children(
                                cache.tool === "go" ? "go clean -cache" : "pnpm store prune",
                              ),
                          ],
                    ),
                );
            }),
          ),
          footer.children(
            results
              ? Button(h, { tone: "primary", onPress: Message.Done() }).children("Done")
              : running
                ? h.span.attr("role", "status").children(Spinner(h), " Cleaning up…")
                : [
                    Button(h, { tone: "quiet", onPress: Message.Back() })
                      .class("-ms-3 me-auto")
                      .children("Back"),
                    Button(h, { tone: "danger", onPress: Message.Clean() }).children(verb),
                  ],
          ),
        );
      }

      const count = available(scans, selected).length;

      return h.div.class("flex flex-1 flex-col gap-3").children(
        panel.children(
          heading,
          scans.map(({ machine, name: machineName, result }) => {
            if (result?._tag === "Measured" && result.caches.length) {
              return h.div
                .key(machine)
                .class("divide-y divide-line")
                .children(
                  result.caches.map((cache) => {
                    const item = { machine, name: machineName, cache };
                    const key = id(item);

                    return h.label
                      .key(key)
                      .class(
                        row,
                        "max-md:grid-cols-[1fr_auto]",
                        !cache.blocked && "cursor-pointer " + rowHighlight,
                      )
                      .children(
                        h.span.class("flex items-start gap-3").children(
                          h.input
                            .attr("type", "checkbox")
                            .attr("aria-label", machineName + ", " + cacheName(cache.tool))
                            .class("mt-0.5 size-4 shrink-0 accent-accent enabled:cursor-pointer")
                            .disabled(Boolean(cache.blocked))
                            .checked(selected.includes(key))
                            .on("change", () => Message.Toggle({ key })),
                          name(item),
                        ),
                        size(cache),
                        h.span
                          .class("max-md:col-span-full max-md:ps-7 md:col-start-4")
                          .children(
                            h.code
                              .class("block text-xs/5 text-ink-muted md:ps-2")
                              .children(cache.path),
                          ),
                        h.span
                          .class(
                            "max-md:col-span-full max-md:ps-7",
                            cache.blocked && "text-changes",
                          )
                          .children(cache.blocked ?? cacheAction(cache.tool)),
                      );
                  }),
                  result.caches.some((cache) => cache.blocked) &&
                    h.div.class("px-4 py-2 text-end").children(
                      Button(h, {
                        tone: "quiet",
                        size: "compact",
                        onPress: Message.Retry({ machine }),
                      }).children("Measure " + machineName + " again"),
                    ),
                );
            }

            return h.div
              .key(machine)
              .class("flex flex-wrap items-center gap-2 px-4 py-3 text-sm")
              .children(
                h.span.class("font-medium").children(machineName),
                h.span
                  .attr("role", "status")
                  .children(
                    !result
                      ? [Spinner(h), " Measuring…"]
                      : result._tag === "Measured"
                        ? "No supported caches found."
                        : scanProblem(result),
                  ),
                result?._tag !== "Measured" &&
                  Button(h, {
                    tone: "quiet",
                    size: "compact",
                    onPress: result ? Message.Retry({ machine }) : Message.Stop({ machine }),
                  }).children(result ? "Try again" : "Stop"),
              );
          }),
        ),
        footer.children(
          h.span
            .attr("role", "status")
            .class("me-auto")
            .children(String(count) + " selected"),
          count > 0 && Button(h, { tone: "quiet", onPress: Message.Clear() }).children("Clear"),
          Button(h, { tone: "primary", disabled: !count, onPress: Message.Review() }).children(
            count ? "Review " + plural(count, "cache") : "Review caches",
          ),
        ),
      );
    },
  })
  .pipe(Component.provide([MeasureCaches.layer, CleanCaches.layer]));
