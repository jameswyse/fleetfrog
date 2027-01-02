import { Struct } from "effect";

import { plural } from "#/ui/plural.ts";

import { changedSkill, editedByNote } from "../skills/ChangedSkill.ts";
import { compareItem } from "../skills/skillChanges.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { OwnerClient } from "#/rpc/OwnerClient.ts";
import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { ItemName } from "@fleetfrog/protocol/skills/skillSet";

export const summaryId = "publish-summary";

type SkillChanges = Extract<ApprovalFindings, { _tag: "PublishSkills" }>;

export interface SkillChoices<M> {
  readonly owner: string;
  readonly left: readonly ItemName[];
  readonly disabled: boolean;
  readonly include: (name: ItemName, included: boolean) => M;
}

export const includedChanges = ({ changes }: SkillChanges, left: readonly ItemName[]) =>
  changes.filter(({ name }) => !left.includes(name));

export const leftOutOf = (findings: ApprovalFindings | null, left: readonly ItemName[]) =>
  findings?._tag === "PublishSkills"
    ? findings.changes.map(Struct.get("name")).filter((name) => left.includes(name))
    : [];

export const describeChanges = (changes: SkillChanges["changes"]) =>
  changes.length === 1 && changes[0] ? changes[0].name : plural(changes.length, "change");

const staysInDraft = (names: readonly ItemName[]) =>
  `${new Intl.ListFormat("en").format(names)} ${names.length === 1 ? "stays" : "stay"} in the draft.`;

export const skillChanges = <M>(
  h: Html.H<M>,
  findings: SkillChanges,
  { owner, left, disabled, include }: SkillChoices<M>,
): ReadonlyArray<View.Children<M, OwnerClient>[number]> =>
  findings.changes.map(({ name, before, after, editedBy }) =>
    changedSkill(h, {
      owner,
      change: compareItem(name, before, after),
      isFormatted: false,
      opensNewTab: true,
      opensEveryFile: true,
      lead: h.label
        .class("flex min-h-9 items-center gap-2 text-[0.8125rem] font-medium text-ink-muted")
        .children(
          h.input
            .attrs({ type: "checkbox", disabled: disabled ? "" : undefined })
            .checked(!left.includes(name))
            .on("change", ({ checked }) => include(name, checked))
            .class("size-4 cursor-pointer accent-accent"),
          "Include",
          h.span.class("sr-only").children(` ${name}`),
        ),
      actions: editedByNote(h, { editedBy, removed: after === null }),
    }),
  );

export function publishSummary<M>(h: Html.H<M>, findings: SkillChanges, left: readonly ItemName[]) {
  const included = includedChanges(findings, left).length;
  const leftOut = leftOutOf(findings, left);

  return h.div
    .key(summaryId)
    .attrs({ role: "status", id: summaryId })
    .class("space-y-1 border-t border-line pt-4")
    .children(
      h.p
        .class("font-medium")
        .children(
          `${included} of ${plural(findings.changes.length, "change")} included. ${
            included === 0
              ? "Include at least one to publish."
              : `The whole set becomes version ${(findings.after ?? 0) + 1}.`
          }`,
        ),
      leftOut.length > 0 && h.p.class("text-ink-muted").children(staysInDraft(leftOut)),
      included > 0 &&
        h.p
          .class("text-ink-muted")
          .children("Machines that allow skills install it when connected."),
    );
}
