import { Equal } from "effect";
import { AsyncResult } from "effect/reactivity";

import { chosenDays } from "../sessions/sessionDates.ts";
import { inProject, noText } from "../sessions/sessionList.ts";
import { typedText } from "./libraryQueries.ts";
import { chosenKinds, libraryFilter, onlyProject } from "./libraryView.ts";

import type { Query } from "effect/ui";

import type { AppRoute } from "#/app/routes.ts";
import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView, Preferences } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryFilter, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { Day, SearchText } from "../sessions/sessionQueries.ts";
import type { LibrarySearch } from "./libraryView.ts";

export const newestFirst = { by: "saved", descending: true } as const;

interface LibraryListingProps {
  readonly owner: string;
  readonly overview: Extract<AppRoute, { _tag: "Library" }>;
  readonly text: typeof SearchText.Type;
  readonly project: typeof ProjectId.Type | null;
}

interface Loaded {
  readonly day: AsyncResult.AsyncResult<Day, unknown>;
  readonly preferences: AsyncResult.AsyncResult<Preferences, unknown>;
}

export const typedArgs = ({ text }: Pick<LibraryListingProps, "text">) =>
  typedText(text) === "" ? undefined : { text };

export const settled = (
  listing: LibraryListingProps,
  typed: AsyncResult.AsyncResult<typeof SearchText.Type, unknown>,
) => ({ ...listing, text: AsyncResult.isSuccess(typed) ? typed.value : noText });

interface LoadedItems {
  readonly items: ReadonlyArray<LibraryListing>;
  readonly pages: ReadonlyArray<Pick<LibraryFilter, "kinds">>;
  readonly more: Query.More<ClientError>;
}

export function itemsToShow(
  { items, pages, more }: LoadedItems,
  { type }: LibrarySearch,
  expected: number,
): Pick<LoadedItems, "items" | "more"> | null {
  const wanted = chosenKinds(type);

  if (Equal.equals(pages[0]?.kinds, wanted)) {
    return { items, more };
  }

  const matching = items.filter(({ kind }) => wanted?.includes(kind));

  return matching.length < expected
    ? null
    : { items: matching.slice(0, expected), more: { _tag: "End" } };
}

const arrangement = ({ sort, sections }: LibraryView) => ({
  sort,
  sections: sections === "folder" ? ("folder" as const) : ("pinned" as const),
});

export const isGrouped = ({
  overview,
  text,
  project,
}: Pick<LibraryListingProps, "overview" | "text" | "project">) =>
  typedText(text) === "" && onlyProject(overview.search, project) === undefined;

export const withinProject = <Listing extends { readonly filter: LibraryFilter }>(
  listing: Listing,
  project: string | null,
) => ({ ...listing, filter: { ...listing.filter, projects: [project] as const } });

export function listArgs(
  { owner, overview, text, project }: LibraryListingProps,
  { day, preferences }: Loaded,
  preview?: LibraryView,
) {
  return AsyncResult.isSuccess(day) && AsyncResult.isSuccess(preferences)
    ? {
        owner,
        text,
        filter: libraryFilter(inProject(overview.search, project), day.value),
        ...(typedText(text) === ""
          ? arrangement(preview ?? preferences.value.library)
          : { sort: newestFirst }),
      }
    : undefined;
}

export function countArgs(
  { owner, overview, text }: LibraryListingProps,
  { day }: Pick<Loaded, "day">,
) {
  return AsyncResult.isSuccess(day)
    ? {
        owner,
        text,
        ...chosenDays(overview.search, day.value),
        ...(overview.search.archived && { archived: true }),
      }
    : undefined;
}
