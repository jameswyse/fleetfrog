import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { chosenDays } from "../sessions/sessionDates.ts";
import { machineName } from "../sessions/sessionsView.ts";
import { kinds } from "./libraryTypes.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryFilter } from "@fleetfrog/protocol/library/libraryItem";

import type { Day } from "../sessions/sessionQueries.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";
import type { Shelf } from "./browse/builtInFolders.ts";
import type { LibraryType } from "./libraryTypes.ts";

export type LibrarySearch = Extract<AppRoute, { _tag: "Library" }>["search"];

export function shelfOf({ browse, directory, archived }: LibrarySearch): Shelf | null {
  if (directory) {
    return null;
  }

  return browse === "trash" ? "trash" : archived ? "archive" : null;
}

export const addedByHand = "Saved manually";
const unknownMachine = "Unknown";

export function madeOn(places: SessionPlaces, machine: string | null) {
  return machine === null ? unknownMachine : machineName(places, machine);
}

const kindsOf = (type: LibraryType) =>
  LibraryKind.literals.filter((kind) => kinds[kind].type === type);

const hasItems = <Item>(
  items: ReadonlyArray<Item> | undefined,
): items is readonly [Item, ...Item[]] => items !== undefined && items.length > 0;

export function chosenKinds(type: LibraryType | undefined): LibraryFilter["kinds"] {
  const wanted = type && kindsOf(type);

  return hasItems(wanted) ? wanted : undefined;
}

export function libraryFilter(search: LibrarySearch, day: Day): LibraryFilter {
  const { type, projects, folders, machines, archived } = search;
  const wanted = chosenKinds(type);

  return {
    ...(wanted && { kinds: wanted }),
    ...(hasItems(projects) && { projects }),
    ...(hasItems(folders) && { folders }),
    ...(hasItems(machines) && { machines }),
    ...chosenDays(search, day),
    ...(archived && { archived }),
  };
}

export const onlyProject = (
  { projects }: Pick<LibrarySearch, "projects">,
  within: typeof ProjectId.Type | null,
) => within ?? (projects?.length === 1 ? projects[0] : undefined);
