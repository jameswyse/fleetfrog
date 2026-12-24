import { Equal, Schema } from "effect";

import { SessionList } from "@fleetfrog/protocol/domain/history";

import { ListedBy, type Day } from "./sessionQueries.ts";
import { dayOf } from "./sessionsView.ts";

import type { ListedSession, SessionOrder } from "@fleetfrog/protocol/domain/history";

type Listing = typeof ListedBy.Type;

interface LoadedList {
  readonly pages: ReadonlyArray<typeof SessionList.Type>;
  readonly items: ReadonlyArray<ListedSession>;
}

export const HeldRows = Schema.Struct({
  listing: ListedBy,
  sessions: SessionList.fields.sessions,
});
type HeldRows = typeof HeldRows.Type;

export function holdRows(held: HeldRows | null, listing: Listing, { pages }: LoadedList) {
  return held !== null && held.sessions.length > 0 && Equal.equals(held.listing, listing)
    ? held
    : { listing, sessions: pages[0]?.sessions ?? [] };
}

const orderedAt = ({ startedAt, activeAt }: ListedSession, order: SessionOrder) =>
  order === "active" ? activeAt : startedAt;

function byDay(
  rows: ReadonlyArray<{ readonly item: ListedSession; readonly placed: ListedSession }>,
  order: SessionOrder,
  { zone }: Day,
) {
  const days = Map.groupBy(rows, ({ placed }) => dayOf(orderedAt(placed, order), zone));

  return [...days].map(([date, dated]) => ({ date, items: dated.map(({ item }) => item) }));
}

const places = (sections: ReturnType<typeof byDay>) =>
  sections.map(({ date, items }) => ({ date, items: items.map((item) => item.conversation) }));

export function arrangeRows(
  held: ReadonlyArray<ListedSession>,
  { pages, items }: LoadedList,
  order: SessionOrder,
  day: Day,
) {
  const [first] = pages;
  const latest = new Map(items.map((item) => [item.conversation, item]));
  const placed = new Set(held.map(({ conversation }) => conversation));

  const kept = held.flatMap((session) => {
    const item = latest.get(session.conversation) ?? (first?.before ? session : null);

    return item === null ? [] : [{ item, placed: session }];
  });

  const own = (sessions: ReadonlyArray<ListedSession>) =>
    sessions.map((item) => ({ item, placed: item }));

  const later = own(items.slice(first?.sessions.length ?? 0)).filter(
    ({ item }) => !placed.has(item.conversation),
  );

  return {
    sections: byDay([...kept, ...later], order, day),
    outdated: !Equal.equals(
      places(byDay(kept, order, day)),
      places(byDay(own(first?.sessions ?? []), order, day)),
    ),
  };
}
