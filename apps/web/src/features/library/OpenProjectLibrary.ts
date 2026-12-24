import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";

import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";

import type { LibrarySearch } from "./libraryView.ts";

const Listed = Schema.Struct({
  project: ProjectId,
  overview: AppRoute.subset(["Library"]),
  text: SearchText,
});
type Listed = typeof Listed.Type;

const Message = UiSchema.TaggedEnum({ Searched: { text: SearchText }, Moved: {}, Forgot: {} });

export const { Searched } = Message;

export function projectOverview({ search }: Extract<AppRoute, { _tag: "Project" }>) {
  const { type, machines, period, from, to } = search;

  return AppRoute.Library({
    search: {
      ...(type && { type }),
      ...(machines && { machines }),
      ...(period && { period }),
      ...(from && { from }),
      ...(to && { to }),
    },
  });
}

export function projectLibrary(
  projectId: typeof ProjectId.Type,
  { projects: _, ...search }: LibrarySearch,
) {
  return AppRoute.Project({ params: { projectId }, search: { tab: "library", ...search } });
}

export const listedIn = (project: typeof ProjectId.Type, open: Listed | null): Listed =>
  open?.project === project ? open : { project, overview: AppRoute.Library(), text: noText };

function listedAt(route: AppRoute, open: Listed | null): Listed | null {
  if (route._tag === "LibraryItem" || route._tag === "LibraryVersion") {
    return open?.project === route.search.project ? open : null;
  }

  if (route._tag !== "Project" || route.search.tab !== "library") {
    return null;
  }

  return { ...listedIn(route.params.projectId, open), overview: projectOverview(route) };
}

export const OpenProjectLibrary = Component.define({
  name: "OpenProjectLibrary",
  props: Schema.Struct({ owner: Schema.NullOr(Schema.String), route: AppRoute }),
  model: Schema.NullOr(Listed),
  message: Message,
  shares: { value: ({ model }) => model, receives: ["Searched"] },
}).make({
  init: ({ props }) => listedAt(props.route, null),
  onPropsChange: ({ owner, route }, previous) => {
    if (owner !== previous.owner) {
      return Message.Forgot();
    }

    return route === previous.route ? undefined : Message.Moved();
  },
  update: {
    Searched: ($, { text }) => $.set($.model && { ...$.model, text }),
    Moved: ($) => $.set(listedAt($.props.route, $.model)),
    Forgot: ($) => $.set(listedAt($.props.route, null)),
  },
});
