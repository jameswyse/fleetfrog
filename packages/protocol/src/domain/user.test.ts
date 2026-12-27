import { assert, test } from "ubqtest";

import { ActionKind, actionTiers } from "./action.ts";
import { batchTier } from "./activity.ts";
import { MachineId } from "./machine.ts";
import { mayRun } from "./user.ts";

test("lets users run only git-tier actions, and admins run everything", () => {
  const forUsers = ActionKind.literals.filter((kind) => mayRun("user", actionTiers[kind]));

  assert.deepEqual(forUsers, ["Fetch", "Pull", "FastForward", "Clone", "Switch", "Stash"]);
  assert.equal(
    ActionKind.literals.every((kind) => mayRun("admin", actionTiers[kind])),
    true,
  );
});

test("treats a branch switch that discards changes as a cleanup action", () => {
  const machineId = MachineId.make("5b0c7a1e-7a0e-4f3e-9d63-2f8f7a8d0a01");

  const switching = (discardChanges: boolean) =>
    batchTier({
      _tag: "Targeted",
      runs: [
        {
          machineId,
          request: {
            _tag: "Switch",
            path: "/p",
            branch: "main",
            stashChanges: true,
            discardChanges,
          },
        },
      ],
    });

  assert.equal(mayRun("user", switching(false)), true);
  assert.equal(mayRun("user", switching(true)), false);
});
