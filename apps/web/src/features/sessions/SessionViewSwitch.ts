import { Schema } from "effect";

import { AppRoute } from "#/app/routes.ts";
import { ViewSwitch } from "#/ui/ViewSwitch.ts";

import { numbered } from "./eventPlace.ts";
import { originOf } from "./sessionOrigin.ts";
import { ordinalOf } from "./timeline/timelineRows.ts";

import type { Html } from "effect/ui/html";

type SessionRoute = Extract<AppRoute, { _tag: "Session" }>;
type SessionPlace = SessionRoute["search"];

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
    : { at: ordinalOf(step), ...numbered(place.numbering), ...originOf(place) };
}

export function wholeSession({ step: _, subagent: __, ...place }: SessionPlace): SessionPlace {
  return { ...place, view: "sessions" };
}

export function SessionViewSwitch<M>(
  h: Html.H<M>,
  route: SessionRoute,
  {
    started,
    saves,
    onTimeline,
  }: {
    readonly started: number;
    readonly saves: number;
    readonly onTimeline: (view: "timeline" | "sessions") => M;
  },
) {
  const { params, search } = route;
  const shown = viewOf(route);

  const opensWhole =
    shown === "sessions" || (!isTimed(shown) && started > 0 && search.at === undefined);

  const view = (label: string, isShown: boolean, place: SessionPlace) => ({
    label,
    isShown,
    href: AppRoute.Session.href({ params, search: place }),
  });

  return ViewSwitch(h, {
    label: "Session view",
    views: [
      view("Conversation", shown === "conversation", inConversation(search)),
      {
        ...view(
          "Timeline",
          isTimed(shown),
          opensWhole ? wholeSession(search) : { ...search, view: "timeline" },
        ),
        onFollow:
          shown === "conversation" ? onTimeline(opensWhole ? "sessions" : "timeline") : undefined,
      },
      ...(saves > 0 || shown === "saved"
        ? [
            {
              ...view("Saved", shown === "saved", { ...inConversation(search), view: "saved" }),
              count: saves,
            },
          ]
        : []),
    ],
  });
}
