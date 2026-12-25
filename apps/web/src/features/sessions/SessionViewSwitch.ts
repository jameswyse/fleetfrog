import { Schema } from "effect";

import { AppRoute } from "#/app/routes.ts";

import { openedFrom } from "../projects/openedFrom.ts";
import { numbered } from "./eventPlace.ts";
import { ordinalOf } from "./timeline/timelineRows.ts";

import type { Html } from "effect/ui/html";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionPlace = SessionRoute["search"];

const whole = new Intl.NumberFormat();

export const SessionView = Schema.Literals(["conversation", "timeline", "sessions", "saved"]);
export type SessionView = typeof SessionView.Type;

export function viewOf({ search }: SessionRoute): SessionView {
  return search.view ?? "conversation";
}

export const isTimed = (view: SessionView) => view === "timeline" || view === "sessions";

export function shownView(route: SessionRoute, started: number) {
  const view = viewOf(route);

  return view === "sessions" && started === 0 ? "timeline" : view;
}

function inConversation({ step, subagent, view: _, ...place }: SessionPlace): SessionPlace {
  return step === undefined || subagent !== undefined
    ? place
    : { at: ordinalOf(step), ...numbered(place.numbering), ...openedFrom(place.project) };
}

export function wholeSession({ step: _, subagent: __, ...place }: SessionPlace): SessionPlace {
  return { ...place, view: "sessions" };
}

export function SessionViewSwitch<M>(
  h: Html.H<M>,
  route: SessionRoute,
  { started, saves }: { readonly started: number; readonly saves: number },
) {
  const { params, search } = route;
  const shown = viewOf(route);

  const opensWhole =
    shown === "sessions" || (!isTimed(shown) && started > 0 && search.at === undefined);

  const view = (label: string, current: boolean, place: SessionPlace) =>
    h.a
      .key(label)
      .attrs({
        href: AppRoute.Session.href({ params, search: place }),
        "aria-current": current ? "page" : undefined,
      })
      .class(
        "flex min-h-8 items-center rounded border border-transparent px-2 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted hover:text-ink aria-[current=page]:border-line aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-xs sm:px-3",
      )
      .children(label);

  return h.nav
    .key("view")
    .attr("aria-label", "Session view")
    .class("flex w-fit flex-wrap rounded-md bg-fill-hover p-0.5")
    .children(
      view("Conversation", shown === "conversation", inConversation(search)),
      view(
        "Timeline",
        isTimed(shown),
        opensWhole ? wholeSession(search) : { ...search, view: "timeline" },
      ),
      (saves > 0 || shown === "saved") &&
        view(saves > 0 ? `Saved ${whole.format(saves)}` : "Saved", shown === "saved", {
          ...inConversation(search),
          view: "saved",
        }).key("Saved"),
    );
}
