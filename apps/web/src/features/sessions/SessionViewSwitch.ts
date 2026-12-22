import { AppRoute } from "#/app/routes.ts";

import { ordinalOf } from "./timeline/timelineRows.ts";

import type { Html } from "effect/ui/html";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionPlace = SessionRoute["search"];

export function showsTimeline({ search }: SessionRoute) {
  return search.view === "timeline";
}

function inConversation({ at, step, subagent }: SessionPlace): SessionPlace {
  const ordinal = step === undefined || subagent !== undefined ? at : ordinalOf(step);

  return ordinal === undefined ? {} : { at: ordinal };
}

export function SessionViewSwitch<M>(h: Html.H<M>, route: SessionRoute) {
  const { params, search } = route;
  const timeline = showsTimeline(route);

  const view = (label: string, current: boolean, place: SessionPlace) =>
    h.a
      .key(label)
      .attrs({
        href: AppRoute.Session.href({ params, search: place }),
        "aria-current": current ? "page" : undefined,
      })
      .class(
        "flex min-h-8 items-center rounded border border-transparent px-3 text-[0.8125rem] font-medium text-ink-muted hover:text-ink aria-[current=page]:border-line aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-xs",
      )
      .children(label);

  return h.nav
    .key("view")
    .attr("aria-label", "Session view")
    .class("flex w-fit rounded-md bg-fill-hover p-0.5")
    .children(
      view("Conversation", !timeline, inConversation(search)),
      view("Timeline", timeline, { ...search, view: "timeline" }),
    );
}
