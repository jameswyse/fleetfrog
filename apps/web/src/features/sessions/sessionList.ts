import { Redacted } from "effect";
import { AsyncResult } from "effect/reactivity";

import { defaultSessionsView } from "@fleetfrog/protocol/domain/preferences";

import { isSearchable } from "./sessionQueries.ts";
import { activeOn, sessionFilter, sessionPlaces, type SessionPlaces } from "./sessionsView.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

import type { Snapshot } from "../projects/directoryModel.ts";
import type { Day, SearchText } from "./sessionQueries.ts";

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

export const settled = (listing: SessionListing, typed: TypedResult): SessionListing => ({
  ...listing,
  text: settledText(typed),
});

export function countArgs(
  { owner, route, shown, text, purges }: SessionListing,
  day: AsyncResult.AsyncResult<Day, unknown>,
) {
  return !shown || purges === null || !AsyncResult.isSuccess(day)
    ? undefined
    : {
        owner,
        purges,
        text,
        ...activeOn(route.search, day.value),
      };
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
) {
  const { order, nested } = savedView(queries.preferences);
  const places = loadedPlaces(queries.projects);

  if (purges === null || places === null || !AsyncResult.isSuccess(queries.day)) {
    return undefined;
  }

  const filter = sessionFilter(inProject(route.search, project), places, queries.day.value);

  return filter === null
    ? undefined
    : {
        owner,
        purges,
        text,
        filter: isSearchable(text) || !nested ? filter : { ...filter, startedBy: null },
        order,
      };
}
