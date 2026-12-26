import { Schema } from "effect";

import { Group } from "../groups/groupCommands.ts";

import type { OverviewView } from "@fleetfrog/protocol/domain/preferences";

export const ungrouped = "ungrouped";
export const ChosenGroup = Schema.Union([Schema.Literal(ungrouped), Group.fields.id]);
export type GroupSelection = typeof ChosenGroup.Type | null;

export interface OverviewChoice<Selection extends string> {
  readonly selection: Selection | null;
  readonly label: string;
  readonly count: number | null;
}

export type GroupChoice = OverviewChoice<NonNullable<GroupSelection>>;

interface Grouped {
  readonly name: string;
  readonly groupId: string | null;
}

export interface OverviewSection<Item> {
  readonly group: Group | null;
  readonly items: ReadonlyArray<Item>;
  readonly onlyTakesDrops?: boolean;
}

type Sort<Column extends string> = NonNullable<OverviewView<Column>["sort"]>;
type SortValue<Item, Column extends string> = (item: Item, column: Column) => number | null;

function groupFinder(groups: ReadonlyArray<Group>) {
  const byId = new Map(groups.map((group) => [group.id, group]));

  return ({ groupId }: Grouped) => (groupId === null ? null : (byId.get(groupId) ?? null));
}

const isChosen = (selection: GroupSelection, group: Group | null) =>
  selection === null || selection === (group?.id ?? ungrouped);

function compareItems<Item extends Grouped, Column extends string>(
  { by, descending }: Sort<Column>,
  value: SortValue<Item, Column>,
) {
  const direction = descending ? -1 : 1;

  if (by === "name") {
    return (left: Item, right: Item) =>
      direction * left.name.localeCompare(right.name, undefined, { numeric: true });
  }

  return (left: Item, right: Item) => {
    const [a, b] = [value(left, by), value(right, by)];

    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }

    return direction * (a - b);
  };
}

export function groupChoices(
  groups: ReadonlyArray<Group>,
  items: ReadonlyArray<Grouped>,
  { hideEmptyGroups, others }: { readonly hideEmptyGroups: boolean; readonly others: string },
): ReadonlyArray<GroupChoice> {
  const groupOf = groupFinder(groups);
  const countIn = (group: Group | null) => items.filter((item) => groupOf(item) === group).length;

  const choices = groups.flatMap((group) => {
    const count = countIn(group);

    return count > 0 || !hideEmptyGroups ? [{ selection: group.id, label: group.name, count }] : [];
  });

  if (choices.length === 0) {
    return [];
  }

  const loose = countIn(null);

  return [
    { selection: null, label: "All", count: items.length },
    ...choices,
    ...(loose > 0 ? [{ selection: ungrouped, label: others, count: loose }] : []),
  ];
}

export function searchedItems<Item extends Grouped>(
  groups: ReadonlyArray<Group>,
  items: ReadonlyArray<Item>,
  options: {
    readonly selection: GroupSelection;
    readonly search: string;
    readonly words: (item: Item) => ReadonlyArray<string | null | undefined>;
  },
): ReadonlyArray<Item> {
  const { selection, words } = options;
  const search = options.search.trim().toLowerCase();
  const groupOf = groupFinder(groups);

  return items.filter((item) => {
    const group = groupOf(item);

    return (
      isChosen(selection, group) &&
      [item.name, group?.name, ...words(item)].some((text) => text?.toLowerCase().includes(search))
    );
  });
}

export function overviewSections<Item extends Grouped, Column extends string>(
  groups: ReadonlyArray<Group>,
  items: ReadonlyArray<Item>,
  options: {
    readonly selection: GroupSelection;
    readonly search: string;
    readonly words: (item: Item) => ReadonlyArray<string | null | undefined>;
    readonly passes: ((item: Item) => boolean) | null;
    readonly view: Pick<OverviewView<Column>, "sort" | "grouped" | "hideEmptyGroups">;
    readonly sortValue: SortValue<Item, Column>;
  },
): ReadonlyArray<OverviewSection<Item>> {
  const { selection, search, passes, sortValue } = options;
  const { sort, grouped, hideEmptyGroups } = options.view;
  const narrowed = search.trim() !== "" || passes !== null;
  const groupOf = groupFinder(groups);
  const searched = searchedItems(groups, items, options);
  const found = passes === null ? searched : searched.filter(passes);

  const sorted = sort === null ? found : found.toSorted(compareItems(sort, sortValue));

  if (!grouped || groups.length === 0) {
    return sorted.length === 0 ? [] : [{ group: null, items: sorted }];
  }

  return [...groups, null].flatMap((group) => {
    if (!isChosen(selection, group)) {
      return [];
    }

    const members = sorted.filter((item) => groupOf(item) === group);
    const shown = members.length > 0 || (group !== null && !narrowed && !hideEmptyGroups);

    return shown ? [{ group, items: members }] : [];
  });
}
