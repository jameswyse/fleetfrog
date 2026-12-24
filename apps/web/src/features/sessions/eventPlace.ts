import { currentOrdinal } from "@fleetfrog/protocol/domain/eventMoves";

import { nameStep, ordinalOf } from "./timeline/timelineRows.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { SessionOutline } from "@fleetfrog/protocol/domain/history";

type SessionPlace = Extract<AppRoute, { _tag: "Session" }>["search"];

export const numbered = (numbering: number | undefined): Pick<SessionPlace, "numbering"> =>
  numbering ? { numbering } : {};

export function movedPlace(
  { numbering = 0, at, step, subagent }: SessionPlace,
  { moves, prompts }: Pick<SessionOutline, "moves" | "prompts">,
) {
  if (numbering === moves.length || (at === undefined && step === undefined)) {
    return null;
  }

  const now = (ordinal: number) => currentOrdinal(moves, numbering, ordinal);
  const place = { numbering: moves.length, ...(at !== undefined && { at: now(at) }) };

  if (step === undefined || subagent !== undefined) {
    return place;
  }

  const moved = now(ordinalOf(step));
  const prompt = prompts.findLast(({ ordinal }) => ordinal <= moved);

  return { ...place, ...(prompt && { at: prompt.ordinal }), step: nameStep(step, moved) };
}
