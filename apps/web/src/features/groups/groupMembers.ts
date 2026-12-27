import { Schema } from "effect";
import { FolderGit2 } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Html } from "effect/ui/html";

export const MemberKind = Schema.Literals(["machine", "project", "repository"]);
export type MemberKind = typeof MemberKind.Type;

export const GroupMember = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  groupId: Schema.NullOr(Schema.String),
  art: Schema.Union([
    Schema.TaggedStruct("Repository", { pinned: Schema.Boolean, path: Schema.String }),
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
    others: "Other machines",
    emptyGroup: "No machines in this group.",
    choose: "Choose machines",
    noMatch: "No machines match.",
    search: "Search machines",
    all: "All machines",
    list: "Machine list",
  },
  repository: {
    title: "Repositories",
    exampleGroup: "Work",
    empty: "Add a repository first, then choose it here.",
    others: "Other repositories",
    emptyGroup: "No repositories in this group.",
    choose: "Choose repositories",
    noMatch: "No repositories match.",
    search: "Search repositories",
    all: "All repositories",
    list: "Repository list",
  },
  project: {
    title: "Projects",
    exampleGroup: "Work",
    empty: "Create a project first, then choose it here.",
    others: "Other projects",
    emptyGroup: "No projects in this group.",
    choose: "Choose projects",
    noMatch: "No projects match.",
    search: "Search projects",
    all: "All projects",
    list: "Project list",
  },
} satisfies Record<MemberKind, Record<string, string>>;

export function memberArt<M>(h: Html.H<M>, { id, art }: GroupMember) {
  if (art._tag === "Repository") {
    return Icon(h, FolderGit2, "size-4 text-ink-muted");
  }

  return art._tag === "Machine"
    ? MachineArt(h, { key: id, machine: art.machine, className: "w-8" })
    : h.span
        .class("grid size-8 shrink-0 place-items-center rounded-lg bg-fill text-ink-muted")
        .children(
          PickedIcon(h, { key: id, icon: art.icon, fallback: "project", className: "size-4.5" }),
        );
}
