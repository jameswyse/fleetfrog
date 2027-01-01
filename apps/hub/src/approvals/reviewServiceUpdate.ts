import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import {
  ServiceSelection,
  type ServiceQuery,
  type ServiceReview,
} from "@fleetfrog/protocol/domain/serviceUpdate";

import { revisionOf } from "../client/settingActions.ts";
import { ContainerControls } from "../machines/containerControl.ts";
import { askForApproval, lockRequests, type Grant, type RequestRow } from "./approvalRequests.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

export const requestServiceUpdate = Effect.fn("Approvals.requestServiceUpdate")(function* (
  caller: Grant,
  { machine, container, restore = false }: ServiceQuery,
) {
  yield* caller.containerControl;
  const { services } = yield* ContainerControls;
  const sql = yield* SqlClient.SqlClient;
  const query = { machine, request: { action: "review", id: container } } as const;
  const start = yield* services.check(query);

  if (start.problem !== null || start.restore !== restore) {
    return yield* new InvalidAction({
      reason: start.problem ?? "The service changed. Check the containers again.",
    });
  }

  const result = yield* services.run(query, caller.owner, caller.id);

  if (result.problem || !result.review || result.review.id !== container) {
    return yield* new InvalidAction({
      reason: result.problem ?? "Docker couldn't prepare this update.",
    });
  }

  const input: ServiceSelection = {
    machine,
    request: { action: restore ? "restore" : "update", review: result.review },
  };

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockRequests(caller.owner);
      yield* caller.containerControl;
      const current = yield* services.check(input);

      if (current.problem !== null) {
        return yield* new InvalidAction({ reason: current.problem });
      }

      const revision = revisionOf("UpdateService", input);

      return yield* askForApproval(caller, {
        action: "UpdateService",
        target: revision,
        name: input.request.review.name,
        machine: current.machineName,
        input,
        revision,
        seen: [],
      });
    }),
  );
});

const withPaths = <A extends { readonly paths: readonly string[] }>(files: A) => ({
  ...files,
  paths: files.paths.map(showUnseen),
});

const shownReview = ({ files, ...review }: ServiceReview): ServiceReview => ({
  ...review,
  name: showUnseen(review.name),
  tag: showUnseen(review.tag),
  previous: showUnseen(review.previous),
  target: showUnseen(review.target),
  volumes: review.volumes.map(showUnseen),
  changes: review.changes.map(showUnseen),
  shared: review.shared.map(showUnseen),
  ...(files && {
    files: {
      ...withPaths(files),
      ...(files.runtime && { runtime: withPaths(files.runtime) }),
    },
  }),
});

export const reviewServiceUpdate = Effect.fnUntraced(function* (
  request: RequestRow,
  services: ContainerControls["Service"]["services"],
) {
  const input = yield* Schema.decodeUnknownEffect(ServiceSelection)(request.input_json);

  const current = request.permitted
    ? yield* services.check(input)
    : { problem: "This client no longer has container control." };

  const machine = current.problem === null ? current.machineName : undefined;

  return {
    title: undefined,
    machine,
    facts: [machine, current.problem, input],
    problem: current.problem,
    describe: (): ApprovalFindings | null =>
      request.permitted
        ? {
            _tag: "UpdateService",
            action: input.request.action,
            review: shownReview(input.request.review),
          }
        : null,
  };
});
