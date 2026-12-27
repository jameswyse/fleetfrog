import { Schema, Struct } from "effect";

import { plural } from "#/ui/plural.ts";
import { ActionScope } from "@fleetfrog/protocol/domain/activity";
import { Fleet, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { pullTargets } from "./actionAvailability.ts";
import { confirmation } from "./confirmation.ts";

const PullScope = Schema.Union([
  ActionScope.cases.All,
  ActionScope.cases.Repository,
  ActionScope.cases.Repositories,
  ActionScope.cases.Machine,
]);

export const PullDialog = confirmation(
  "PullDialog",
  Schema.Struct({
    fleet: Fleet.mapFields(Struct.pick(["machines", "repositories"])),
    scope: PullScope,
    checkedOnly: Schema.optionalKey(Schema.Literal(true)),
  }),
  (h, { fleet, scope, checkedOnly }) => {
    const targets = pullTargets(fleet, scope).map((target) =>
      checkedOnly && target.skip === null && target.checkout.status._tag === "Failed"
        ? { ...target, skip: "Git status unavailable" }
        : target,
    );

    const runnable = targets.filter(({ skip }) => skip === null);

    const [first, ...rest] = runnable.map(({ machine, repository, checkout }) => ({
      machineId: machine.id,
      repositoryKey: repository.key,
      path: checkout.path,
    }));

    const skipped = targets.filter(({ skip }) => skip !== null);
    const machineCount = new Set(runnable.map(({ machine }) => machine.id)).size;

    return {
      title:
        runnable.length === 0
          ? "Nothing to pull"
          : `Pull ${plural(runnable.length, "checkout")} on ${plural(machineCount, "machine")}?`,
      body: [
        h.p(
          "Fetches and fast-forwards each checkout. Skips those with changes or commits to push.",
        ),
        skipped.length > 0 &&
          h.div(
            h.p
              .class("font-medium")
              .children(
                runnable.length === 0
                  ? `All ${plural(skipped.length, "checkout")} would be skipped, as of the last scan:`
                  : `${plural(skipped.length, "checkout")} will be skipped, as of the last scan:`,
              ),
            h.ul
              .class(
                "mt-2 max-h-64 space-y-1 overflow-auto overscroll-contain rounded-md border border-line bg-canvas px-3 py-2",
              )
              .children(
                skipped.map(({ repository, machine, checkout, skip }) =>
                  h.li(
                    h.span
                      .class("font-medium wrap-anywhere")
                      .children(checkedOnly ? checkout.path : repository.label),
                    ` on ${machineLabel(machine)}`,
                    h.span.class("text-ink-muted").children(`: ${skip}`),
                  ),
                ),
              ),
          ),
      ],
      action:
        first === undefined
          ? null
          : {
              label: `Pull ${plural(runnable.length, "checkout")}`,
              request: { _tag: "Pull", scope, targets: [first, ...rest] },
            },
    };
  },
);
