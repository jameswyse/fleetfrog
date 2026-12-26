import { addDays } from "@fleetfrog/protocol/domain/calendarDay";

import { dayOf } from "../../sessions/sessionsView.ts";

import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryCounts, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { Day } from "../../sessions/sessionQueries.ts";
import type { SessionPlaces } from "../../sessions/sessionsView.ts";

type Row = (typeof LibraryCounts.Type)[number];

interface FolderCount {
  readonly folder: string | null;
  readonly items: number;
}

export interface ProjectGroup {
  readonly key: string;
  readonly project: string | null;
  readonly items: number;
  readonly latest: string | null;
  readonly folders: ReadonlyArray<FolderCount>;
}

export interface ItemSection {
  readonly key: string;
  readonly title: string | null;
  readonly folder?: string | null;
  readonly items: ReadonlyArray<LibraryListing>;
}

export const outsideFolders = "No folder";

export const hasNamedFolder = (counted: ReadonlyArray<{ readonly folder: string | null }>) =>
  counted.some(({ folder }) => folder !== null);

const alwaysShown = 5;
const recentDays = 30;

const newerOf = (left: string | null, right: string | null) =>
  (left ?? "") > (right ?? "") ? left : right;

export const countItems = (rows: ReadonlyArray<Row>) =>
  rows.reduce((sum, { items }) => sum + items, 0);

export const groupKey = (project: string | null) => project ?? "none";

export function projectGroups(rows: ReadonlyArray<Row>): ReadonlyArray<ProjectGroup> {
  const groups = [...Map.groupBy(rows, ({ project }) => groupKey(project))].map(
    ([key, members]) => ({
      key,
      project: members[0]?.project ?? null,
      items: countItems(members),
      latest: members.reduce<string | null>(
        (newest, { latest = null }) => newerOf(newest, latest),
        null,
      ),
      folders: [...Map.groupBy(members, ({ folder }) => folder)].map(([folder, filed]) => ({
        folder,
        items: countItems(filed),
      })),
    }),
  );

  return groups.toSorted((left, right) => {
    const [a, b] = [left.latest ?? "", right.latest ?? ""];

    return a === b ? 0 : a > b ? -1 : 1;
  });
}

export const unlistedProjects = (
  listed: ReadonlyArray<string | null>,
  { projects }: SessionPlaces,
): ReadonlyArray<string | null> =>
  [...projects.keys(), null].filter((project) => !listed.includes(project));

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

const periods = {
  latest: { key: "latest", title: "Today and yesterday" },
  week: { key: "week", title: "This week" },
  older: { key: "older", title: "Older" },
};

function savedDuring(savedAt: string, { today, zone }: Day) {
  const day = dayOf(savedAt, zone) ?? "";

  if (day >= addDays(today, -1)) {
    return periods.latest;
  }

  return day >= addDays(today, -6) ? periods.week : periods.older;
}

const pinned = { key: "pinned", title: "Pinned" };

const inFolder = (folder: string | null) =>
  folder === null
    ? { key: "loose", title: outsideFolders, folder }
    : { key: `folder:${folder}`, title: folder, folder };

export function sectionItems(
  items: ReadonlyArray<LibraryListing>,
  {
    view,
    day,
    hasFolders,
    offersNoFolder,
  }: {
    readonly view: Pick<LibraryView, "sections" | "sort">;
    readonly day: Day;
    readonly hasFolders: boolean;
    readonly offersNoFolder: boolean;
  },
): ReadonlyArray<ItemSection> {
  const by = shownSections(view, hasFolders || hasNamedFolder(items));

  if (by === "none") {
    return [{ key: "items", title: null, items }];
  }

  const sections = new Map<
    string,
    Omit<ItemSection, "key" | "items"> & { readonly items: Array<LibraryListing> }
  >();

  for (const item of items) {
    const { key, ...heading } = item.pinned
      ? pinned
      : by === "folder"
        ? inFolder(item.folder)
        : savedDuring(item.savedAt, day);

    const section = sections.get(key) ?? { ...heading, items: [] };
    section.items.push(item);
    sections.set(key, section);
  }

  const { key: outside, ...unfiled } = inFolder(null);

  if (offersNoFolder && by === "folder" && !sections.has(outside)) {
    sections.set(outside, { ...unfiled, items: [] });
  }

  return [...sections].map(([key, section]) => ({ key, ...section }));
}

export function expectedSections(
  { folders, items }: Pick<ProjectGroup, "folders" | "items">,
  view: Pick<LibraryView, "sections" | "sort">,
  most: number,
) {
  const by = shownSections(view, hasNamedFolder(folders));

  if (by !== "folder") {
    return [
      {
        key: "items",
        title: by === "date" ? periods.latest.title : null,
        count: Math.min(items, most),
      },
    ];
  }

  let room = most;

  const inOrder = folders.toSorted((a, b) =>
    a.folder === null || b.folder === null
      ? Number(a.folder === null) - Number(b.folder === null)
      : a.folder.toLowerCase() < b.folder.toLowerCase()
        ? -1
        : 1,
  );

  return inOrder.flatMap(({ folder, items: filed }) => {
    const count = Math.min(filed, room);
    room -= count;

    return count === 0 ? [] : [{ ...inFolder(folder), count }];
  });
}
