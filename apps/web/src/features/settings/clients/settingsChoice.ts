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
    "Can organise Repos, change display preferences, see linked accounts and client permissions, and ask you to approve changes to your account or client access. If you’re an admin, it can also change settings for everyone, including prices, scanning and automatic agent updates.",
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
    "Can see activity and machine stats, rescan, fetch, pull, clone, switch branches, stash and cancel runs. For admins, it also covers cleanup, machine management and transfers between allowed folders. Replacing files, discarding changes and permanent deletion need your approval each time.",
    fleetActions,
    change,
  );
}

export function skillsChoice<M>(
  h: Html.H<M>,
  { skillsEdit }: { readonly skillsEdit: boolean },
  change: (input: { checked: boolean }) => M,
) {
  return accessChoice(
    h,
    "skills",
    "Allow editing the skills draft",
    "Can edit the draft of your skills and instruction files, and ask you to publish it. It can’t publish, so nothing reaches your machines until you do. The client can read your skills, instruction files and draft even if this is off.",
    skillsEdit,
    change,
  );
}
