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
  match: Parameters<typeof eventLink>[2],
  text: string,
) => `${eventLink(origin, session, match)}&length=${Array.from(text).length}`;

export const timelineLink = (origin: string, session: string, place: EventPlace) =>
  `${sessionLink(origin, session)}?view=timeline&${eventPlace(place)}`;
