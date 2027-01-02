import {
  BookOpen,
  CircleArrowUp,
  GitBranch,
  Pencil,
  Trash2,
  TriangleAlert,
  UserRound,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { isInstructionFile } from "@fleetfrog/protocol/skills/skillSet";

import { hasUpdate, isRemoved } from "./listedSkills.ts";

import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { ItemName, SkillSource } from "@fleetfrog/protocol/skills/skillSet";

import type { ListedSkill } from "./listedSkills.ts";
import type { SkillGroup } from "./skillFilters.ts";

export const groupLabels = {
  instructions: { label: "Instructions", color: "blue", icon: BookOpen },
  yours: { label: "Your skills", color: "teal", icon: UserRound },
  imported: { label: "Imported skills", color: "violet", icon: GitBranch },
} satisfies Record<
  SkillGroup,
  { readonly label: string; readonly color: string; readonly icon: IconNode }
>;

export const versionName = (number: number) => `v${number}`;

export const installedAt = (name: ItemName) =>
  name === "CLAUDE.md"
    ? "~/.claude/CLAUDE.md"
    : isInstructionFile(name)
      ? `~/.agents/${name}`
      : `~/.agents/skills/${name}`;

export const readBy = (name: ItemName) =>
  name === "CLAUDE.md" ? "Claude Code" : "Codex and other agents";

export const editorOf = ({ editedBy }: { readonly editedBy: string | null }) => editedBy ?? "you";

const mark = <M>(h: Html.H<M>, icon: IconNode, tone: string, label: string) =>
  h.span
    .attr("title", label)
    .class("inline-flex", tone)
    .children(Icon(h, icon, "size-3.5"), h.span.class("sr-only").children(label));

export function skillStatus<M>(h: Html.H<M>, skill: ListedSkill) {
  const status = h.span.class("inline-flex items-center gap-1.5 whitespace-nowrap");

  const unchecked =
    (skill.check?.failure ?? null) !== null &&
    mark(h, TriangleAlert, "text-warning-text", "Can’t check for updates");

  if (isRemoved(skill)) {
    return status.class("font-medium text-danger").children(Icon(h, Trash2, "size-3.5"), "Removed");
  }

  if (skill.change) {
    return status
      .class("font-medium text-sync")
      .children(
        Icon(h, Pencil, "size-3.5"),
        "Draft",
        hasUpdate(skill) && mark(h, CircleArrowUp, "text-accent-text", "Update available"),
        unchecked,
      );
  }

  if (hasUpdate(skill)) {
    return status
      .class("font-medium text-accent-text")
      .children(Icon(h, CircleArrowUp, "size-3.5"), "Update", unchecked);
  }

  return status.class("text-ink-muted").children("Published", unchecked);
}

const link =
  "inline-flex min-h-9 items-center justify-center gap-2 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors max-md:min-h-11";

export const secondaryLink = `${link} border border-line bg-surface text-ink hover:bg-surface-raised`;

const primaryLink = `${link} bg-accent text-accent-ink hover:bg-accent-hover`;

export const textLink = "font-medium text-accent-text underline-offset-4 hover:underline";

export const sourceAddress = ({ repository, commit, path }: Omit<SkillSource, "ref">) =>
  `https://github.com/${repository}/tree/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`.replace(
    /\/$/u,
    "",
  );

export const commitAddress = ({ repository, commit }: Pick<SkillSource, "repository" | "commit">) =>
  `https://github.com/${repository}/commit/${commit}`;

export const compareAddress = (repository: string, from: string, to: string) =>
  `https://github.com/${repository}/compare/${from}...${to}`;

export const publishLink = <M>(h: Html.H<M>, changes: number) =>
  changes === 0
    ? h.span
        .key("publish")
        .attrs({ role: "link", "aria-disabled": "true" })
        .class(primaryLink, "pointer-events-none opacity-60")
        .children("Publish…")
    : h.a
        .key("publish")
        .attr("href", AppRoute.SkillsReview.href())
        .class(primaryLink)
        .children("Publish…");

export function card<M>(h: Html.H<M>) {
  return h.section.class("overflow-hidden rounded-xl border border-line bg-surface text-sm");
}
