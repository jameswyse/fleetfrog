import type { ListedSession } from "@fleetfrog/protocol/domain/history";

interface EventPlace {
  readonly ordinal: number;
  readonly numbering: number | undefined;
}

const eventPlace = ({ ordinal, numbering }: EventPlace) =>
  `at=${ordinal}${numbering ? `&numbering=${numbering}` : ""}`;

export const sessionLink = (origin: string, session: string) => `${origin}/sessions/${session}`;

export const eventLink = (
  origin: string,
  session: string,
  place: EventPlace & { readonly offset: number },
) => `${sessionLink(origin, session)}?${eventPlace(place)}&offset=${place.offset}`;

export const matchLink = (
  origin: string,
  session: string,
  match: Parameters<typeof eventLink>[2] & { readonly word?: string },
  text: string,
) => `${eventLink(origin, session, match)}&length=${Array.from(match.word ?? text).length}`;

export function foundLink(
  origin: string,
  { session, numbering, match, edit }: ListedSession,
  text: string | undefined,
) {
  if (match !== undefined && text !== undefined) {
    return matchLink(origin, session, { ...match, numbering }, text);
  }

  const ordinal = edit?.ordinal ?? null;

  return ordinal === null
    ? sessionLink(origin, session)
    : eventLink(origin, session, { ordinal, numbering, offset: 0 });
}

export const timelineLink = (origin: string, session: string, place: EventPlace) =>
  `${sessionLink(origin, session)}?view=timeline&${eventPlace(place)}`;
