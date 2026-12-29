import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import {
  CleanupItem,
  cleanupCandidates,
  cleanupKey,
  validCleanup,
} from "@fleetfrog/protocol/domain/containerCleanup";
import { Inventory } from "@fleetfrog/protocol/domain/containers";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

export const Source = Schema.Struct({
  machine: MachineId,
  name: Schema.String,
  inventory: Schema.NullOr(Inventory),
  unavailable: Schema.NullOr(Schema.String),
});

export const Plan = Schema.Array(
  Schema.Struct({
    machine: MachineId,
    name: Schema.String,
    imageBytes: Inventory.fields.imageBytes,
    imageIds: Schema.Array(Schema.String),
    items: Schema.Array(CleanupItem),
  }),
);

export const Results = Schema.Array(
  Schema.Struct({
    machine: MachineId,
    name: Schema.String,
    outcomes: Schema.Array(
      Schema.Struct({ item: CleanupItem, problem: Schema.NullOr(Schema.String) }),
    ),
  }),
);

export const keyOf = (machine: MachineId, item: CleanupItem) => machine + "/" + cleanupKey(item);

export function plan(sources: readonly (typeof Source.Type)[]) {
  return sources.flatMap(({ machine, name, inventory }) =>
    inventory
      ? [
          {
            machine,
            name,
            imageIds: inventory.images.map(({ id }) => id),
            ...(inventory.imageBytes !== undefined && { imageBytes: inventory.imageBytes }),
            items: cleanupCandidates(inventory),
          },
        ]
      : [],
  );
}

export class Clean extends Command.Service<Clean>()("web/CleanContainers", {
  args: { selected: Plan, current: Plan },
  success: Results,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ selected, current }) =>
          Effect.forEach(
            selected,
            ({ machine, name, items }) => {
              const available = new Map(
                current
                  .find((host) => host.machine === machine)
                  ?.items.map((item) => [cleanupKey(item), item]),
              );

              return Effect.forEach(items, (item) => {
                const latest = available.get(cleanupKey(item));

                if (!latest || !validCleanup([item], [latest])) {
                  return Effect.succeed({
                    item,
                    problem: "The item changed or the machine is unavailable.",
                  });
                }

                return hub
                  .write(
                    (client) =>
                      Effect.gen(function* () {
                        const result = yield* client.CleanContainers({ machine, items: [item] });

                        if (!result.changed.includes(item.name)) {
                          return yield* new HubRequestFailed({
                            message: result.problem ?? "Docker didn't confirm the deletion.",
                          });
                        }

                        return result;
                      }),
                    { task: "finish cleaning up Docker" },
                  )
                  .pipe(
                    Effect.match({
                      onSuccess: () => ({ item, problem: null }),
                      onFailure: (error) => ({ item, problem: error.message }),
                    }),
                  );
              }).pipe(Effect.map((outcomes) => ({ machine, name, outcomes })));
            },
            { concurrency: 4 },
          ),
    ),
  );
}

export function selection(review: typeof Plan.Type, keys: readonly string[]) {
  const selected = new Set(keys);

  return review
    .map((host) => ({
      ...host,
      items: host.items.filter((item) => selected.has(keyOf(host.machine, item))),
    }))
    .filter((host) => host.items.length);
}

export function freedSpace(
  review: typeof Plan.Type,
  results: typeof Results.Type,
  sources: readonly (typeof Source.Type)[],
) {
  let bytes = 0;
  let estimate = false;
  let measured = false;

  for (const { machine, outcomes } of results) {
    const deleted = outcomes.filter(({ problem }) => !problem).map(({ item }) => item);
    const images = deleted.filter(({ kind }) => kind === "images");

    const data = deleted.filter(({ kind }) => kind === "containers" || kind === "volumes");
    measured ||= data.length > 0 || images.length > 0;
    bytes += data.reduce((sum, item) => sum + (item.size ?? 0), 0);

    if (!images.length) {
      continue;
    }

    const before = review.find((host) => host.machine === machine);
    const after = sources.find((host) => host.machine === machine)?.inventory;
    const remaining = new Set(before?.imageIds);

    for (const { id } of images) {
      remaining.delete(id);
    }

    if (
      before?.imageBytes !== undefined &&
      after?.imageBytes !== undefined &&
      before.imageBytes >= after.imageBytes &&
      remaining.size === after.images.length &&
      after.images.every((row) => remaining.has(row.id))
    ) {
      bytes += before.imageBytes - after.imageBytes;
    } else {
      estimate = true;
      bytes += images.reduce((sum, image) => sum + (image.size ?? 0), 0);
    }
  }

  return measured ? (estimate ? "Up to " : "About ") + formatBytes(bytes) + " freed" : null;
}
