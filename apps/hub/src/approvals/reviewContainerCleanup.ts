import { Array as Arr, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { CleanupSelection, type CleanupQuery } from "@fleetfrog/protocol/domain/containerCleanup";

import { revisionOf } from "../client/settingActions.ts";
import { ContainerControls } from "../machines/containerControl.ts";
import { askForApproval, lockRequests, type Grant, type RequestRow } from "./approvalRequests.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

const decode = Schema.decodeUnknownEffect(CleanupSelection);

export const requestCleanup = Effect.fn("Approvals.requestCleanup")(function* (
  caller: Grant,
  { machine, kind, ids }: CleanupQuery,
) {
  const { cleanup } = yield* ContainerControls;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockRequests(caller.owner);
      yield* caller.containerCleanup;
      const current = yield* cleanup.load(machine);

      if (current.problem !== null) {
        return yield* new InvalidAction({ reason: current.problem });
      }

      if (kind === "volumes" && ids.length !== 1) {
        return yield* new InvalidAction({ reason: "Request one volume at a time." });
      }

      const wanted = new Set(ids);

      const [first, ...rest] = current.items.filter(
        (item) => item.kind === kind && wanted.has(item.id),
      );

      if (!first || rest.length + 1 !== ids.length) {
        return yield* new InvalidAction({
          reason: "Choose stopped containers or unused items from the current list.",
        });
      }

      const input: CleanupSelection = { machine, items: [first, ...rest] };

      const revision = revisionOf("CleanContainers", input);

      return yield* askForApproval(caller, {
        action: "CleanContainers",
        target: revision,
        name: rest.length ? String(ids.length) + " " + kind : first.name,
        machine: current.machineName,
        input,
        revision,
        seen: [],
      });
    }),
  );
});

export const reviewContainerCleanup = Effect.fnUntraced(function* (
  request: RequestRow,
  cleanup: ContainerControls["Service"]["cleanup"],
) {
  const selection = yield* decode(request.input_json);

  const current = request.permitted
    ? yield* cleanup.check(selection)
    : { problem: "This client no longer has access to Docker clean-up." };

  const machine = current.problem === null ? current.machineName : undefined;

  return {
    title: undefined,
    machine,
    facts: [machine, current.problem],
    problem: current.problem,
    describe: (): ApprovalFindings | null =>
      request.permitted
        ? {
            _tag: "CleanContainers",
            items: Arr.map(selection.items, (item) => ({
              ...item,
              name: showUnseen(item.name),
              detail: showUnseen(item.detail),
            })),
          }
        : null,
  };
});
