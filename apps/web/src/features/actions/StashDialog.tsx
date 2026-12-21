import { Button } from "#/ui/Button.tsx";
import { Dialog } from "#/ui/Dialog.tsx";
import { plural } from "#/ui/plural.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { StashPopInstructions } from "./StashPopInstructions.tsx";
import { useStartBatch } from "./useStartBatch.ts";

import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

export function StashDialog({
  repository,
  machine,
  checkout,
  git,
  onClose,
}: {
  readonly repository: Repository;
  readonly machine: Machine;
  readonly checkout: Checkout;
  readonly git: GitStatus;
  readonly onClose: () => void;
}) {
  const { start, pending, failure } = useStartBatch();
  const files = git.changed.total + git.untracked.total;

  return (
    <Dialog title={`Stash changes in ${repository.label}?`} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p>
          {plural(files, "changed file")} on {machineLabel(machine)}, including untracked files,
          move into a new stash and the working tree goes back to its last commit. Ignored files
          stay where they are.
        </p>
        <p className="text-ink-muted">
          <StashPopInstructions
            path={checkout.path}
            branch={git.head._tag === "Detached" ? null : git.head.name}
          />
        </p>
        <p role="status" className="text-danger">
          {failure}
        </p>
        <div className="flex justify-end gap-3">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            tone="primary"
            disabled={pending}
            onClick={() =>
              start(
                {
                  _tag: "Targeted",
                  runs: [
                    { machineId: machine.id, request: { _tag: "Stash", path: checkout.path } },
                  ],
                },
                onClose,
              )
            }
          >
            {pending ? "Starting…" : `Stash ${plural(files, "file")}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
