import { Mount } from "effect/ui";
import { Dismissal } from "effect/ui/kit";

import { Message } from "./filterMessages.ts";

export const leavesPanel = Dismissal.TrackDismissal({
  insideSelector: "[data-filter-part]",
  reasons: ["focus-out", "outside-press"],
}).pipe(Mount.map(() => Message.LeftPanel()));
