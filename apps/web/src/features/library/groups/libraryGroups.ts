import { addDays } from "@fleetfrog/protocol/domain/calendarDay";

import { dayOf } from "../../sessions/sessionsView.ts";

import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryCounts, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { Day } from "../../sessions/sessionQueries.ts";

type Row = (typeof LibraryCounts.Type)[number];

export interface ProjectGroup {
  readonly key: string;
  readonly project: string | null;
  readonly items: number;
  readonly latest: string | null;
}

export interface ItemSection {
  readonly title: string | null;
  readonly items: ReadonlyArray<LibraryListing>;
}

const alwaysShown = 5;
const recentDays = 30;

const newerOf = (left: string | null, right: string | null) =>
  (left ?? "") > (right ?? "") ? left : right;

export const groupKey = (project: string | null) => project ?? "none";

export function projectGroups(rows: ReadonlyArray<Row>): ReadonlyArray<ProjectGroup> {
  const groups = new Map<string, ProjectGroup>();

  for (const { project, items, latest = null } of rows) {
    const key = groupKey(project);
    const counted = groups.get(key);

    groups.set(key, {
      key,
      project,
      items: items + (counted?.items ?? 0),
      latest: newerOf(latest, counted?.latest ?? null),
    });
  }

  return [...groups.values()].toSorted((left, right) => {
    const [a, b] = [left.latest ?? "", right.latest ?? ""];

    return a === b ? 0 : a > b ? -1 : 1;
  });
}

export function foldOlder(groups: ReadonlyArray<ProjectGroup>, { today, zone }: Day) {
  const cutoff = addDays(today, -recentDays);
  const isOlder = ({ latest }: ProjectGroup) => (dayOf(latest, zone) ?? "") < cutoff;
  const older = groups.slice(alwaysShown).filter(isOlder);

  return older.length < 2
    ? { recent: groups, older: [] }
    : { recent: groups.filter((group) => !older.includes(group)), older };
}

export function shownSections(
  { sections, sort }: Pick<LibraryView, "sections" | "sort">,
  hasFolders: boolean,
): LibraryView["sections"] {
  if (sections === "none" || (sections === "folder" && hasFolders)) {
    return sections;
  }

  return sort.by === "saved" ? "date" : "none";
}

function savedDuring(savedAt: string, { today, zone }: Day) {
  const day = dayOf(savedAt, zone) ?? "";

  if (day >= addDays(today, -1)) {
    return "Today and yesterday";
  }

  return day >= addDays(today, -6) ? "This week" : "Older";
}

export function sectionItems(
  items: ReadonlyArray<LibraryListing>,
  view: Pick<LibraryView, "sections" | "sort">,
  day: Day,
): ReadonlyArray<ItemSection> {
  const by = shownSections(
    view,
    items.some(({ folder }) => folder !== null),
  );

  if (by === "none") {
    return [{ title: null, items }];
  }

  const titleOf = ({ pinned, folder, savedAt }: LibraryListing) => {
    if (pinned) {
      return "Pinned";
    }

    return by === "folder" ? (folder ?? "No folder") : savedDuring(savedAt, day);
  };

  return [...Map.groupBy(items, titleOf)].map(([title, members]) => ({ title, items: members }));
}
