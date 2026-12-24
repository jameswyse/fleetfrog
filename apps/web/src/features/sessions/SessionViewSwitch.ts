import { Schema } from "effect";

import { AppRoute } from "#/app/routes.ts";

import { openedFrom } from "../projects/openedFrom.ts";
import { numbered } from "./eventPlace.ts";
import { ordinalOf } from "./timeline/timelineRows.ts";

import type { Html } from "effect/ui/html";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionPlace = SessionRoute["search"];

export const SessionView = Schema.Literals(["conversation", "timeline", "sessions"]);

export function viewOf({ search }: SessionRoute): typeof SessionView.Type {
  return search.view ?? "conversation";
}

function inConversation({ step, subagent, view: _, ...place }: SessionPlace): SessionPlace {
  return step === undefined || subagent !== undefined
    ? place
    : { at: ordinalOf(step), ...numbered(place.numbering), ...openedFrom(place.project) };
}

const whole = new Intl.NumberFormat();

export function SessionViewSwitch<M>(
  h: Html.H<M>,
  route: SessionRoute,
  { started }: { readonly started: number },
) {
  const { params, search } = route;
  const shown = viewOf(route);

  const view = (label: string, current: boolean, place: SessionPlace, count = 0) =>
    h.a
      .key(label)
      .attrs({
        href: AppRoute.Session.href({ params, search: place }),
        "aria-current": current ? "page" : undefined,
      })
      .class(
        "flex min-h-8 items-center rounded border border-transparent px-2 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted hover:text-ink aria-[current=page]:border-line aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-xs sm:px-3",
      )
      .children(
        label,
        count > 0 && [
          " ",
          h.span
            .class("ms-1 font-normal text-ink-muted tabular-nums")
            .children(whole.format(count)),
        ],
      );

  return h.nav
    .key("view")
    .attr("aria-label", "Session view")
    .class("flex w-fit flex-wrap rounded-md bg-fill-hover p-0.5")
    .children(
      view("Conversation", shown === "conversation", inConversation(search)),
      view("Timeline", shown === "timeline", { ...search, view: "timeline" }),
      (started > 0 || shown === "sessions") &&
        view("Sessions", shown === "sessions", { ...search, view: "sessions" }, started),
    );
}
