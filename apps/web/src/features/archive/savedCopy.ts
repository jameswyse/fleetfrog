import { DateTime } from "effect";

import { dateAndTime } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";

import type { Html } from "effect/ui/html";

export function savedCopy<M>(
  h: Html.H<M>,
  copy: {
    readonly archivedAt: DateTime.Utc;
    readonly storedBytes: number;
    readonly matchingCopy: boolean;
    readonly checkoutMachines: readonly string[];
  },
) {
  return h.div
    .class("space-y-0.5 text-xs text-ink-muted")
    .children(
      h.p(
        `${dateAndTime.format(DateTime.toDate(copy.archivedAt))} · ${formatBytes(copy.storedBytes)}`,
      ),
      h.p
        .class(copy.matchingCopy ? "" : "font-medium text-ink")
        .children(
          copy.matchingCopy
            ? "Another saved copy had the same files when saved"
            : "No identical saved copy found",
        ),
      copy.checkoutMachines.length > 0 && h.p(`Checked out on ${copy.checkoutMachines.join(", ")}`),
    );
}
