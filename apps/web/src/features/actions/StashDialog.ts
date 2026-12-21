import { plural } from "#/ui/plural.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { CheckoutActionProps } from "./ActionForm.ts";
import { confirmation } from "./confirmation.ts";
import { StashPopInstructions } from "./StashPopInstructions.ts";

export const StashDialog = confirmation(
  "StashDialog",
  CheckoutActionProps,
  (h, { repository, machine, checkout, git }) => {
    const files = git.changed.total + git.untracked.total;

    return {
      title: `Stash changes in ${repository.label}?`,
      body: [
        h.p(
          `${plural(files, "changed file")} on ${machineLabel(machine)}, including untracked files, move into a new stash and the working tree goes back to its last commit. Ignored files stay where they are.`,
        ),
        h.p.class("text-ink-muted").children(
          StashPopInstructions(h, {
            path: checkout.path,
            branch: git.head._tag === "Detached" ? null : git.head.name,
          }),
        ),
      ],
      action: {
        label: `Stash ${plural(files, "file")}`,
        request: {
          _tag: "Targeted",
          runs: [{ machineId: machine.id, request: { _tag: "Stash", path: checkout.path } }],
        },
      },
    };
  },
);
