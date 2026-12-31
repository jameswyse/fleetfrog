import { AsyncResult } from "effect/reactivity";

import { inProject } from "../sessions/sessionList.ts";
import { typedText } from "./libraryQueries.ts";
import { libraryFilter, onlyProject } from "./libraryView.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView, Preferences } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryFilter } from "@fleetfrog/protocol/library/libraryItem";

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
