import { choice, control } from "./accessStyles.ts";

import type { Html } from "effect/ui/html";

function accessChoice<M>(
  h: Html.H<M>,
  name: string,
  label: string,
  help: string,
  selected: boolean,
  change: (input: { checked: boolean }) => M,
) {
  return h.div.children(
    h.label.class(choice + " font-medium").children(
      h.input
        .class(control + " scroll-mb-40")
        .attrs({ type: "checkbox", name, "aria-describedby": name + "-help" })
        .checked(selected)
        .on("change", ({ checked }) => change({ checked })),
      label,
    ),
    h.p
      .attr("id", name + "-help")
      .class("-mt-1.5 ps-8 text-ink-muted")
      .children(help),
  );
}

export function settingsChoice<M>(
  h: Html.H<M>,
  { settingsWrite }: { readonly settingsWrite: boolean },
  change: (input: { checked: boolean }) => M,
) {
  return accessChoice(
    h,
    "settings",
    "Allow changing settings",
    "Can organise your Repos page. If you’re an admin, it can also change settings for everyone, including prices, scanning and automatic agent updates.",
    settingsWrite,
    change,
  );
}

export function fleetChoice<M>(
  h: Html.H<M>,
  { fleetActions }: { readonly fleetActions: boolean },
  change: (input: { checked: boolean }) => M,
) {
  return accessChoice(
    h,
    "fleet-actions",
    "Allow repo and machine actions",
    "Can read activity and machine stats, rescan, fetch and cancel runs. As they become available, this also allows pull, clone, switching branches and stashing, plus cleanup and machine management for admins. Permanent deletion needs your approval.",
    fleetActions,
    change,
  );
}
