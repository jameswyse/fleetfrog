import { AsyncResult } from "effect/reactivity";

import { startedBetween } from "../sessions/sessionDates.ts";
import { noText } from "../sessions/sessionList.ts";
import { typedText } from "./libraryQueries.ts";
import { libraryFilter } from "./libraryView.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";
import type { LibrarySort } from "@fleetfrog/protocol/library/libraryItem";

import type { Day, SearchText } from "../sessions/sessionQueries.ts";

export const newestFirst = { by: "saved", descending: true } as const;

export interface LibraryListingProps {
  readonly owner: string;
  readonly overview: Extract<AppRoute, { _tag: "Library" }>;
  readonly text: typeof SearchText.Type;
}

interface Loaded {
  readonly day: AsyncResult.AsyncResult<Day, unknown>;
  readonly preferences: AsyncResult.AsyncResult<Preferences, unknown>;
}

export const typedArgs = ({ text }: LibraryListingProps) =>
  typedText(text) === "" ? undefined : { text };

export const settled = (
  listing: LibraryListingProps,
  typed: AsyncResult.AsyncResult<typeof SearchText.Type, unknown>,
) => ({ ...listing, text: AsyncResult.isSuccess(typed) ? typed.value : noText });

export function listArgs(
  { owner, overview, text, sort }: LibraryListingProps & { readonly sort?: LibrarySort | null },
  { day, preferences }: Loaded,
) {
  return AsyncResult.isSuccess(day) && AsyncResult.isSuccess(preferences)
    ? {
        owner,
        text,
        filter: libraryFilter(overview.search, day.value),
        sort: sort ?? preferences.value.library.sort,
      }
    : undefined;
}

export function countArgs(
  { owner, overview, text }: LibraryListingProps,
  { day }: Pick<Loaded, "day">,
) {
  return AsyncResult.isSuccess(day)
    ? { owner, text, ...startedBetween(overview.search, day.value) }
    : undefined;
}
