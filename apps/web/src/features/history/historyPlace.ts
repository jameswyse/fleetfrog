import { Equal } from "effect";
import { Command, Router } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";

import type { Request } from "./historyModel.ts";

export const HistoryRoute = AppRoute.subset(["History", "Projects"]);
export type HistoryRoute = typeof HistoryRoute.Type;

const everyProject = "all";

export interface HistoryPlace {
  readonly sources: boolean;
  readonly listed: string | null;
  readonly request: Request | null;
}

export function eventPage(session: Request["session"], from: number) {
  return { session, from, window: { ordinal: from, offset: 0 } };
}

export function historyPlace({
  search: { view, list, session, from, event, offset },
}: HistoryRoute): HistoryPlace {
  const sources = view === "sources";

  return {
    sources,
    listed: list === undefined ? null : list === everyProject ? "" : list,
    request:
      sources || session === undefined
        ? null
        : from === undefined
          ? { session, window: "latest" }
          : { session, from, window: { ordinal: event ?? from, offset: offset ?? 0 } },
  };
}

export function startingPlace(route: HistoryRoute): HistoryPlace {
  return {
    sources: false,
    listed: route._tag === "Projects" ? (route.search.project ?? null) : null,
    request: null,
  };
}

function requestSearch(request: Request | null) {
  const page = request !== null && "from" in request ? request : null;

  return {
    session: request?.session,
    from: page?.from,
    event: page?.window.ordinal === page?.from ? undefined : page?.window.ordinal,
    offset: page?.window.offset || undefined,
  };
}

export function showHistory(route: HistoryRoute, place: HistoryPlace, history: "push" | "replace") {
  if (Equal.equals(place, historyPlace(route))) {
    return [];
  }

  const { sources, listed, request } = place;

  const search = {
    ...requestSearch(request),
    list: listed === null ? undefined : listed || everyProject,
  };

  return [
    (route._tag === "Projects"
      ? Router.patchSearch(
          AppRoute,
          route,
          { ...search, view: sources ? "sources" : "sessions" },
          { history },
        )
      : Router.patchSearch(
          AppRoute,
          route,
          { ...search, view: sources ? "sources" : undefined },
          { history },
        )
    ).pipe(Command.asNoop),
  ];
}
