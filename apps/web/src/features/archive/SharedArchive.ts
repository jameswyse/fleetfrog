import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  SharedArchivePage,
  SharedArchiveEntry,
  type ArchiveReview,
} from "@fleetfrog/protocol/domain/sharedArchive";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export function usesSharedArchive(machine: Machine) {
  return (
    machine.connection._tag === "Online" &&
    machine.connection.capabilities.sharedArchive === true &&
    machine.connection.capabilities.allowedTiers.includes("cleanup") &&
    machine.features.repositories
  );
}

export class ReviewSharedArchive extends Command.Service<ReviewSharedArchive>()(
  "web/ReviewSharedArchive",
  {
    args: { machineId: MachineId, path: Schema.String },
    success: SharedArchivePage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .request((client) => client.ReviewSharedArchive(input))
          .pipe(
            Effect.catch((error) =>
              Effect.succeed(SharedArchivePage.cases.Failed.make({ message: error.message })),
            ),
          ),
    ),
  );
}

export function deletesSharedCopies(machine: Machine) {
  return (
    machine.connection._tag === "Online" && machine.connection.capabilities.deletesArchives === true
  );
}

class SharedArchiveUnreachable extends Schema.TaggedError<
  SharedArchiveUnreachable,
  { readonly brand: unique symbol }
>()("SharedArchiveUnreachable", { message: Schema.String }) {}

export class ReadSharedCopies extends Query.Service<ReadSharedCopies>()("web/ReadSharedCopies", {
  args: {
    machines: Schema.Array(MachineId),
    count: Schema.Int,
    deleting: Schema.Array(Schema.String),
  },
  success: Schema.Array(SharedArchiveEntry),
  error: SharedArchiveUnreachable,
  staleTime: 0,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => {
      const readThrough = (machineId: MachineId) =>
        hub
          .request((client) => client.ReviewSharedArchive({ machineId, path: "" }))
          .pipe(
            Effect.mapError(({ message }) => new SharedArchiveUnreachable({ message })),
            Effect.flatMap((page) =>
              page._tag === "Failed"
                ? Effect.fail(new SharedArchiveUnreachable({ message: page.message }))
                : Effect.succeed(page.entries),
            ),
            Effect.timeoutOrElse({
              duration: "20 seconds",
              orElse: () =>
                Effect.fail(
                  new SharedArchiveUnreachable({ message: "No machine answered in time." }),
                ),
            }),
          );

      return ({ machines }) => Effect.raceAll(machines.map(readThrough));
    }),
  );
}

export function reviewFiles<M>(h: Html.H<M>, review: ArchiveReview, action: "archive" | "restore") {
  const list = (paths: readonly string[]) =>
    h.ul
      .class("space-y-0.5 font-mono text-xs break-all")
      .children(paths.map((path) => h.li.key(path).children(path)));

  const names = (paths: readonly string[]) =>
    h.div.children(
      list(paths.slice(0, 3)),
      paths.length > 3 &&
        h.details.children(
          h.summary
            .class("cursor-pointer py-1 text-ink-muted")
            .children(`${paths.length - 3} more`),
          list(paths.slice(3)),
        ),
    );

  return h.div.class("divide-y divide-line rounded-md border border-line bg-canvas px-3").children(
    h.dl.class("flex flex-wrap justify-between gap-3 py-3").children(
      (
        [
          ["Original", formatBytes(review.beforeBytes)],
          [action === "restore" ? "To restore" : "Files to keep", formatBytes(review.keptBytes)],
          ["Left out", formatBytes(review.beforeBytes - review.keptBytes)],
        ] as const
      ).map(([key, value]) =>
        h.div
          .key(key)
          .children(
            h.dt.class("text-xs text-ink-muted").children(key),
            h.dd.class("font-medium tabular-nums").children(value),
          ),
      ),
    ),
    h.div
      .class("space-y-1.5 py-3")
      .children(
        h.p
          .class("font-medium")
          .children(
            `${action === "restore" ? "Restore" : "Keep"} ${plural(review.files, "file")}, including Git history`,
          ),
        review.kept.length > 0 &&
          h.p.class("text-ink-muted").children("Includes these local files"),
        names(review.kept),
      ),
    review.excluded.length > 0 &&
      h.div
        .class("space-y-1.5 py-3")
        .children(
          h.p
            .class("font-medium")
            .children(action === "restore" ? "Not in this archive" : "Leave out"),
          names(review.excluded),
        ),
  );
}
