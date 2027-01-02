import { Schema } from "effect";

import {
  DraftChange,
  isInstructionFile,
  skillEntryFile,
  SkillItem,
  SkillVersion,
} from "@fleetfrog/protocol/skills/skillSet";
import { SkillSourceCheck } from "@fleetfrog/protocol/skills/skillUpdate";

import { SkillGroup, type SkillFilter, type SkillSort } from "./skillFilters.ts";

import type { SkillInsight } from "@fleetfrog/protocol/domain/insights";
import type { ItemName, SkillSet } from "@fleetfrog/protocol/skills/skillSet";

export const ListedSkill = Schema.Struct({
  name: SkillItem.fields.name,
  group: SkillGroup,
  item: SkillItem,
  published: Schema.NullOr(SkillItem),
  change: Schema.NullOr(DraftChange),
  lastVersion: Schema.NullOr(SkillVersion),
  loads: Schema.NullOr(Schema.Int),
  check: Schema.NullOr(SkillSourceCheck),
});
export type ListedSkill = typeof ListedSkill.Type;

export const mainFileOf = (name: ItemName) => (isInstructionFile(name) ? name : skillEntryFile);

export const editingPlace = (name: ItemName, path: string = mainFileOf(name)) => ({
  params: { name, "*": path === mainFileOf(name) ? "" : path },
});

export const mainFileIn = ({ name, files }: SkillItem) =>
  files.find(({ path }) => path === mainFileOf(name)) ?? files[0];

export const sizeOf = ({ files }: SkillItem) => files.reduce((total, { size }) => total + size, 0);

export const isRemoved = ({ change }: ListedSkill) => change?.item === null;

export const hasUpdate = ({ check }: ListedSkill) => (check?.update ?? null) !== null;

const groupOf = ({ name, source }: SkillItem): SkillGroup =>
  isInstructionFile(name) ? "instructions" : source ? "imported" : "yours";

export function listSkills(
  { published, draft, versions }: SkillSet,
  insights: readonly SkillInsight[] | null,
  sources: readonly SkillSourceCheck[] | null = null,
): readonly ListedSkill[] {
  const before = new Map(published?.items.map((item) => [item.name, item]));
  const changes = new Map(draft.map((change) => [change.name, change]));
  const loads = new Map(insights?.map((insight) => [insight.skill, insight.loads]));

  return [...new Set([...before.keys(), ...changes.keys()])].flatMap((name) => {
    const change = changes.get(name) ?? null;
    const item = change?.item ?? before.get(name);

    return item
      ? [
          {
            name,
            item,
            change,
            group: groupOf(item),
            published: before.get(name) ?? null,
            lastVersion: versions.find(({ changed }) => changed.includes(name)) ?? null,
            loads: insights && !isInstructionFile(name) ? (loads.get(name) ?? 0) : null,
            check: sources?.find((each) => each.name === name) ?? null,
          },
        ]
      : [];
  });
}

export const passesFilter = (skill: ListedSkill, filter: SkillFilter | undefined) => {
  switch (filter) {
    case "yours":
    case "imported":
      return skill.group === filter;
    case "updates":
      return hasUpdate(skill);
    case "unused":
      return skill.loads === 0;
    case "draft":
      return skill.change !== null;
    case undefined:
      return true;

    default: {
      const _exhaustive: never = filter;

      return _exhaustive;
    }
  }
};

export function matchesSearch({ name, item }: ListedSkill, search: string) {
  const words = search.trim().toLowerCase().split(/\s+/u);

  const text = [
    name,
    item.description,
    item.source?.repository,
    ...item.files.map(({ path }) => path),
  ]
    .join(" ")
    .toLowerCase();

  return words.every((word) => text.includes(word));
}

const byName = (a: ListedSkill, b: ListedSkill) => a.name.localeCompare(b.name);

const comparisons = {
  most: (a, b) => (b.loads ?? 0) - (a.loads ?? 0) || byName(a, b),
  fewest: (a, b) => (a.loads ?? 0) - (b.loads ?? 0) || byName(a, b),
  name: byName,
  source: (a, b) =>
    (a.item.source?.repository ?? "").localeCompare(b.item.source?.repository ?? "") ||
    byName(a, b),
} satisfies Record<"most" | SkillSort, (a: ListedSkill, b: ListedSkill) => number>;

export const groupSkills = (skills: readonly ListedSkill[], sort: SkillSort | undefined) =>
  SkillGroup.literals.flatMap((group) => {
    const items = skills
      .filter((skill) => skill.group === group)
      .toSorted(group === "instructions" ? byName : comparisons[sort ?? "most"]);

    return items.length > 0 ? [{ group, items }] : [];
  });
