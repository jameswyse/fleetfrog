import { choice, control } from "./accessStyles.ts";

import type { Html } from "effect/ui/html";

export function settingsChoice<M>(
  h: Html.H<M>,
  { settingsWrite }: { readonly settingsWrite: boolean },
  change: (input: { checked: boolean }) => M,
) {
  return h.div.children(
    h.label.class(choice + " font-medium").children(
      h.input
        .class(control)
        .attrs({ type: "checkbox", name: "settings", "aria-describedby": "settings-help" })
        .checked(settingsWrite)
        .on("change", ({ checked }) => change({ checked })),
      "Allow changing settings",
    ),
    h.p
      .attr("id", "settings-help")
      .class("-mt-1.5 ps-8 text-ink-muted")
      .children(
        "Can organise your Repos page. If you’re an admin, it can also change settings for everyone, including prices, scanning and automatic agent updates.",
      ),
  );
}
