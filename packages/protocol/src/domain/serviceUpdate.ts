import { Schema } from "effect";

import { MachineId } from "./machine.ts";

import type { Container } from "./containers.ts";

const names = Schema.Array(Schema.String);

export const ServiceReview = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  tag: Schema.NonEmptyString,
  previous: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
  settings: Schema.NonEmptyString,
  files: Schema.optionalKey(
    Schema.Struct({
      count: Schema.Int,
      paths: names,
      fingerprint: Schema.String,
      runtime: Schema.optionalKey(Schema.Struct({ count: Schema.Int, paths: names })),
    }),
  ),
  volumes: names,
  changes: names,
  shared: names,
});
export type ServiceReview = typeof ServiceReview.Type;

export const ServiceChange = Schema.Struct({
  action: Schema.Literals(["update", "restore"]),
  review: ServiceReview,
});

export const ServiceCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["inspect", "review"]), id: Schema.NonEmptyString }),
  ServiceChange,
]);

export const ServiceUpdate = Schema.Struct({ machine: MachineId, request: ServiceCommand });
export type ServiceUpdate = typeof ServiceUpdate.Type;

export const ServiceSelection = Schema.Struct({ machine: MachineId, request: ServiceChange });
export type ServiceSelection = typeof ServiceSelection.Type;

export const ServiceQuery = Schema.Struct({
  machine: MachineId,
  container: Schema.NonEmptyString,
  restore: Schema.optionalKey(Schema.Boolean),
});
export type ServiceQuery = typeof ServiceQuery.Type;

export function serviceProblem(c: Container, all: readonly Container[]) {
  if (c.replacement === "previous") {
    return null;
  }

  if (c.replacement) {
    return "Finish the service update before changing this container.";
  }

  if (c.update?.managedBy) {
    return "Use " + c.update.managedBy + " to update this service.";
  }

  if (
    !c.project ||
    !c.service ||
    c.oneOff ||
    c.state !== "running" ||
    all.some(
      (other) => other.id !== c.id && other.project === c.project && other.service === c.service,
    )
  ) {
    return "Only a Compose service with one running container can be updated.";
  }

  if (c.update?.status !== "available") {
    return "Check for an image update first.";
  }

  return null;
}
