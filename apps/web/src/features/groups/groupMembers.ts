import { Schema } from "effect";

import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Html } from "effect/ui/html";

export const MemberKind = Schema.Literals(["machine", "project"]);
export type MemberKind = typeof MemberKind.Type;

export const GroupMember = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  groupId: Schema.NullOr(Schema.String),
  art: Schema.Union([
    Schema.TaggedStruct("Machine", { machine: Machine }),
    Schema.TaggedStruct("Project", { icon: DirectoryIcon }),
  ]),
});
export type GroupMember = typeof GroupMember.Type;

export const memberWords = {
  machine: {
    title: "Machines",
    exampleGroup: "Homelab",
    empty: "Add a machine first, then choose it here.",
    noGroups: "No groups yet. Groups sort your machines into sections.",
    oneGroup: "A machine belongs to one group, so choosing one from another group moves it here.",
    kept: "will stay in your fleet without a group.",
    others: "Other machines",
    emptyGroup: "No machines in this group.",
    choose: "Choose machines",
    noMatch: "No machines match.",
    showAll: "Show all machines",
    search: "Search machines",
    all: "All machines",
    list: "Machine list",
  },
  project: {
    title: "Projects",
    exampleGroup: "Work",
    empty: "Create a project first, then choose it here.",
    noGroups: "No groups yet. Groups sort your projects into sections.",
    oneGroup: "A project belongs to one group, so choosing one from another group moves it here.",
    kept: "will stay in Projects without a group.",
    others: "Other projects",
    emptyGroup: "No projects in this group.",
    choose: "Choose projects",
    noMatch: "No projects match.",
    showAll: "Show all projects",
    search: "Search projects",
    all: "All projects",
    list: "Project list",
  },
} satisfies Record<MemberKind, Record<string, string>>;

export function memberArt<M>(h: Html.H<M>, { art }: GroupMember) {
  return art._tag === "Machine"
    ? MachineArt(h, { key: "art", machine: art.machine, className: "w-8" })
    : h.span
        .class("grid size-8 shrink-0 place-items-center rounded-lg bg-fill text-ink-muted")
        .children(PickedIcon(h, { icon: art.icon, fallback: "project", className: "size-4.5" }));
}
