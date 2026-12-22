import { CloudOff } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { unavailableReasons } from "./libraryFailure.ts";

import type { Html } from "effect/ui/html";

import type { FilesUnavailable } from "@fleetfrog/protocol/library/libraryItem";

export function unavailableNotice<M>(h: Html.H<M>, reason: FilesUnavailable) {
  return h.p
    .key("unavailable")
    .attr("role", "alert")
    .class("flex items-start gap-2 rounded-lg bg-danger-soft px-4 py-2.5 text-sm text-danger")
    .children(
      Icon(h, CloudOff, "mt-0.5 size-4"),
      h.span.children(
        h.strong.class("font-semibold").children("Library files are unavailable."),
        ` ${unavailableReasons[reason]} to preview, download or save files. You can still browse item details.`,
      ),
    );
}
