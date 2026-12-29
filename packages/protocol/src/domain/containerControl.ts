import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";
import { ServiceReview } from "./serviceUpdate.ts";

import type { Container } from "./containers.ts";

export const ContainerAction = Schema.Literals(["start", "stop", "restart"]);
export type ContainerAction = typeof ContainerAction.Type;

export const ContainerControl = Schema.Struct({
  machine: MachineId,
  action: ContainerAction,
  container: Schema.optionalKey(Schema.NonEmptyString),
  composeProject: Schema.optionalKey(Schema.NonEmptyString),
});
export type ContainerControl = typeof ContainerControl.Type;

export const ContainerMember = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  state: Schema.NonEmptyString,
});
export type ContainerMember = typeof ContainerMember.Type;

export const ContainerChange = Schema.Struct({
  action: ContainerAction,
  project: Schema.NullOr(Schema.NonEmptyString),
  members: Schema.NonEmptyArray(ContainerMember),
});
export type ContainerChange = typeof ContainerChange.Type;

export const ContainerOutcome = Schema.Struct({
  review: Schema.optionalKey(ServiceReview),
  changed: Schema.Array(Schema.String),
  unconfirmed: Schema.optionalKey(Count),
  problem: Schema.NullOr(Schema.String),
});
export type ContainerOutcome = typeof ContainerOutcome.Type;

export function affected(action: ContainerAction, member: ContainerMember) {
  return action === "start"
    ? member.state === "exited" || member.state === "created"
    : member.state === "running" || (action === "stop" && member.state === "restarting");
}

export function protectedContainers(
  containers: readonly Container[],
  hostname?: string,
  databaseHost?: string,
) {
  const hub =
    hostname && /^[0-9a-f]{12,64}$/.test(hostname)
      ? containers.find((c) => c.id.startsWith(hostname))
      : undefined;

  const protectedIds = new Set<string>();
  const projects = new Set<string>();

  for (const c of containers) {
    if (
      c.protected ||
      (hub && (c.id === hub.id || c.name === databaseHost)) ||
      [c.name, c.image, c.project, c.service].some((value) =>
        value?.toLowerCase().includes("fleetfrog"),
      )
    ) {
      protectedIds.add(c.id);

      if (c.project) {
        projects.add(c.project);
      }
    }
  }

  for (const c of containers) {
    if (c.project && projects.has(c.project)) {
      protectedIds.add(c.id);
    }
  }

  return protectedIds;
}
