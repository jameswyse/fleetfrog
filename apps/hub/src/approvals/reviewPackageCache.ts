import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import {
  cacheName,
  CacheSelection,
  type CacheChoice,
} from "@fleetfrog/protocol/domain/packageCaches";

import { revisionOf } from "../client/settingActions.ts";
import { PackageCacheActions } from "../machines/packageCacheActions.ts";
import { askForApproval, lockRequests, type Grant, type RequestRow } from "./approvalRequests.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";

export const requestPackageCacheCleanup = Effect.fn("Approvals.requestPackageCacheCleanup")(
  function* (caller: Grant, choice: CacheChoice) {
    const caches = yield* PackageCacheActions;
    const sql = yield* SqlClient.SqlClient;

    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* lockRequests(caller.owner);
        yield* caller.fleetActions;
        const current = yield* caches.select(choice, caller.owner, caller.id);

        if (current.problem !== null) {
          return yield* new InvalidAction({ reason: current.problem });
        }

        return yield* askForApproval(caller, {
          action: "CleanPackageCache",
          target: choice.machine + "/" + choice.tool,
          name: cacheName(choice.tool),
          machine: current.machineName,
          input: current.selection,
          revision: revisionOf("CleanPackageCache", current.selection),
          seen: [],
        });
      }),
    );
  },
);

export const reviewPackageCache = Effect.fnUntraced(function* (
  request: RequestRow,
  caches: PackageCacheActions["Service"],
) {
  const selection = yield* Schema.decodeUnknownEffect(CacheSelection)(request.input_json);

  const current = request.permitted
    ? yield* caches.check(selection)
    : { problem: "This client no longer has access to package caches." };

  const machine = current.problem === null ? current.machineName : undefined;
  const { cache } = selection;

  return {
    title: undefined,
    machine,
    facts: [machine, current.problem],
    problem: current.problem,
    describe: (): ApprovalFindings | null =>
      request.permitted
        ? {
            _tag: "CleanPackageCache",
            cache: {
              ...cache,
              path: showUnseen(cache.path),
              otherPaths: cache.otherPaths.map(showUnseen),
              version: showUnseen(cache.version),
            },
          }
        : null,
  };
});
