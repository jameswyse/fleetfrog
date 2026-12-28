import { Redacted, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";

import { defaultSessionsView } from "@fleetfrog/protocol/domain/preferences";

import { isSearchable } from "./sessionQueries.ts";
import { worked, sessionFilter, sessionPlaces, type SessionPlaces } from "./sessionsView.ts";

import type { Query } from "effect/ui";

import type { AppRoute } from "#/app/routes.ts";
import type { ListedSession, ProjectId } from "@fleetfrog/protocol/domain/history";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

import type { Snapshot } from "../projects/directoryModel.ts";
import type { CountSessions, Day, ListedPage, SearchText } from "./sessionQueries.ts";

type SessionsRoute = Extract<AppRoute, { _tag: "Sessions" }>;

interface SessionListing {
  readonly owner: string;
  readonly route: SessionsRoute;
  readonly shown: boolean;
  readonly text: typeof SearchText.Type;
  readonly purges: number | null;
  readonly project: typeof ProjectId.Type | null;
}

export const inProject = <Search extends object>(
  search: Search,
  project: SessionListing["project"],
) => (project === null ? search : { ...search, projects: [project] });

export const noPlaces: SessionPlaces = {
  groups: [],
  projects: new Map(),
  machines: new Map(),
  collecting: [],
};

export function loadedPlaces(result: AsyncResult.AsyncResult<Snapshot | null, unknown>) {
  return AsyncResult.isSuccess(result)
    ? result.value === null
      ? noPlaces
      : sessionPlaces(result.value)
    : null;
}

export const noText = Redacted.make("");

export const typedArgs = ({ text }: Pick<SessionListing, "text">) =>
  isSearchable(text) ? { text } : undefined;

type TypedResult = AsyncResult.AsyncResult<typeof SearchText.Type, unknown>;

export const settledText = (typed: TypedResult) =>
  AsyncResult.isSuccess(typed) ? typed.value : noText;

export const settled = <Listing extends Pick<SessionListing, "text">>(
  listing: Listing,
  typed: TypedResult,
) => ({
  ...listing,
  text: settledText(typed),
});

type CountArgs = Query.Args<typeof CountSessions>;

interface LoadedList {
  readonly pages: ReadonlyArray<ListedPage>;
  readonly items: ReadonlyArray<ListedSession>;
}

function countSearched(
  { pages, items }: LoadedList,
  project: SessionListing["project"],
): CountArgs | undefined {
  const last = pages.at(-1);

  if (last === undefined) {
    return undefined;
  }

  const { owner, purges, text, filter } = last.listing;
  const { projects, machines, tools } = filter;

  const counting = {
    owner,
    purges,
    text,
    ...Struct.pick(filter, ["activeFrom", "activeTo", "edited", "folder", "repository"]),
  };

  const narrowed =
    (project === null && projects !== undefined) || machines !== undefined || tools !== undefined;

  if (isSearchable(text)) {
    if (last.before === null && !narrowed) {
      const fromList = items.map((item) => ({
        ...Struct.pick(item, ["project", "machine", "tool", "startedAt", "activeAt"]),
        sessions: 1,
      }));

      return { ...counting, fromList };
    }

    if (
      (last.words && (narrowed || project !== null)) ||
      pages.some(({ searchedTo }) => searchedTo !== undefined)
    ) {
      return undefined;
    }
  }

  return { ...counting, fromList: null };
}

export function countArgs(
  { owner, route, shown, text, purges, project }: SessionListing,
  queries: {
    readonly day: AsyncResult.AsyncResult<Day, unknown>;
    readonly sessions: AsyncResult.AsyncResult<LoadedList, unknown>;
  },
): CountArgs | undefined {
  const { day, sessions } = queries;

  if (!shown || purges === null || !AsyncResult.isSuccess(day)) {
    return undefined;
  }

  const unlisted = AsyncResult.isInitial(sessions) && !sessions.waiting;

  if (!isSearchable(text) || unlisted) {
    return { owner, purges, text, ...worked(route.search, day.value), fromList: null };
  }

  return AsyncResult.isSuccess(sessions) ? countSearched(sessions.value, project) : undefined;
}

export function savedView(preferences: AsyncResult.AsyncResult<Preferences, unknown>) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.sessions : defaultSessionsView;
}

export function listArgs(
  { owner, route, text, purges, project }: Omit<SessionListing, "shown">,
  queries: {
    readonly projects: AsyncResult.AsyncResult<Snapshot | null, unknown>;
    readonly day: AsyncResult.AsyncResult<Day, unknown>;
    readonly preferences: AsyncResult.AsyncResult<Preferences, unknown>;
  },
  view = savedView(queries.preferences),
) {
  const { order, nested } = view;
  const places = loadedPlaces(queries.projects);

  if (purges === null || places === null || !AsyncResult.isSuccess(queries.day)) {
    return undefined;
  }

  const filter = sessionFilter(inProject(route.search, project), places, queries.day.value);

  return filter === null
    ? undefined
    : {
        owner,
        purges: isSearchable(text) ? purges : 0,
        text,
        filter: isSearchable(text) || !nested ? filter : { ...filter, startedBy: null },
        order,
      };
}
