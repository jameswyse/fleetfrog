import { plural } from "#/ui/plural.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { discardReviewProblem } from "./actionAvailability.ts";
import { CheckoutActionProps } from "./ActionForm.ts";
import { discardGuard, DiscardWarning } from "./ChangesChoice.ts";
import { confirmation } from "./confirmation.ts";

export const DiscardDialog = confirmation(
  "DiscardDialog",
  CheckoutActionProps,
  (h, { repository, machine, checkout, git }) => {
    const files = git.changed.total + git.untracked.total;
    const problem = discardReviewProblem(checkout);

    if (files === 0 || problem) {
      return {
        title: `Discard changes in ${repository.label}?`,
        body: [h.p(problem ?? "There are no changes left to discard.")],
        action: null,
      };
    }

    const paths = [
      ...git.changed.items.map(({ path }) => path),
      ...git.untracked.items.map((path) => `${path} (untracked)`),
    ].slice(0, 8);

    const parts = [
      git.changed.total > 0 && plural(git.changed.total, "changed file"),
      git.untracked.total > 0 && plural(git.untracked.total, "untracked file"),
    ].filter(Boolean);

    return {
      title: `Discard changes in ${repository.label}?`,
      tone: "danger",
      focusCancel: true,
      body: [
        h.p(
          `${parts.join(" and ")} on ${machineLabel(machine)} ${files === 1 ? "is" : "are"} discarded, and the working tree goes back to its last commit. Ignored files stay where they are.`,
        ),
        h.ul
          .class(
            "max-h-48 overflow-auto overscroll-contain rounded-md border border-line px-3 py-2",
          )
          .children(
            paths.map((path) => h.li.class("font-mono text-[0.8125rem] break-all").children(path)),
            files > paths.length &&
              h.li.class("text-ink-muted").children(`and ${files - paths.length} more`),
          ),
        DiscardWarning(h),
      ],
      action: {
        label: `Discard ${plural(files, "file")}`,
        request: {
          _tag: "Targeted",
          runs: [
            {
              machineId: machine.id,
              request: { _tag: "Discard", path: checkout.path },
              guard: discardGuard(checkout, git),
            },
          ],
        },
      },
    };
  },
);
