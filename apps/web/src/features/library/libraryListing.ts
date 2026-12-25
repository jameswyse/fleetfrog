import { AsyncResult } from "effect/reactivity";

import { chosenDays } from "../sessions/sessionDates.ts";
import { inProject, noText } from "../sessions/sessionList.ts";
import { typedText } from "./libraryQueries.ts";
import { libraryFilter } from "./libraryView.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

import type { Day, SearchText } from "../sessions/sessionQueries.ts";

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

export function listArgs(
  { owner, overview, text, project }: LibraryListingProps,
  { day, preferences }: Loaded,
) {
  return AsyncResult.isSuccess(day) && AsyncResult.isSuccess(preferences)
    ? {
        owner,
        text,
        filter: libraryFilter(inProject(overview.search, project), day.value),
        sort: typedText(text) === "" ? preferences.value.library.sort : newestFirst,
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
