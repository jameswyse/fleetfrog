import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { SessionList } from "@fleetfrog/protocol/domain/history";

import { ListedBy, type Day } from "./sessionQueries.ts";
import { dayOf } from "./sessionsView.ts";

import type { ListedSession, SessionOrder } from "@fleetfrog/protocol/domain/history";

import type { listArgs } from "./sessionList.ts";

interface LoadedList {
  readonly pages: ReadonlyArray<typeof SessionList.Type>;
  readonly items: ReadonlyArray<ListedSession>;
}

export const HeldRows = Schema.Struct({
  listing: ListedBy,
  sessions: SessionList.fields.sessions,
});
type HeldRows = typeof HeldRows.Type;

const orderedAt = ({ startedAt, activeAt }: ListedSession, order: SessionOrder) =>
  (order === "active" ? activeAt : startedAt) ?? "";

function keptRows(
  sessions: HeldRows["sessions"],
  { pages, items }: LoadedList,
  order: SessionOrder,
) {
  const last = pages.at(-1)?.before ? items.at(-1) : undefined;
  const latest = new Map(items.map((item) => [item.conversation, item]));

  const isFurtherDown = (session: ListedSession) => {
    if (last === undefined) {
      return false;
    }

    const [at, lastAt] = [orderedAt(session, order), orderedAt(last, order)];

    return at === lastAt ? session.session > last.session : at < lastAt;
  };

  return sessions.flatMap((placed) => {
    const item = latest.get(placed.conversation) ?? (isFurtherDown(placed) ? placed : null);

    return item === null ? [] : [{ item, placed }];
  });
}

export function holdRows(
  held: HeldRows | null,
  listing: ReturnType<typeof listArgs>,
  sessions: AsyncResult.AsyncResult<LoadedList, unknown>,
): HeldRows | null {
  if (listing === undefined || !AsyncResult.isSuccess(sessions)) {
    return held;
  }

  const { pages, items } = sessions.value;

  if (
    held === null ||
    !Equal.equals(held.listing, listing) ||
    keptRows(held.sessions, sessions.value, listing.order).length === 0
  ) {
    return sessions.waiting ? null : { listing, sessions: items };
  }

  const placed = new Set(held.sessions.map(({ conversation }) => conversation));

  const added = items
    .slice(pages[0]?.sessions.length)
    .filter(({ conversation }) => !placed.has(conversation));

  return added.length === 0 ? held : { listing, sessions: [...held.sessions, ...added] };
}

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
  held: HeldRows | null,
  list: LoadedList,
  order: SessionOrder,
  day: Day,
) {
  const sections = byDay(keptRows(held?.sessions ?? list.items, list, order), order, day);

  const latest = byDay(
    list.items.map((item) => ({ item, placed: item })),
    order,
    day,
  );

  return { sections, outdated: !Equal.equals(places(sections), places(latest)) };
}
