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

  const list = sessions.value;

  if (
    held !== null &&
    Equal.equals(held.listing, listing) &&
    keptRows(held.sessions, list, listing.order).length > 0
  ) {
    return held;
  }

  return sessions.waiting ? null : { listing, sessions: list.pages[0]?.sessions ?? [] };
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
  const first = list.pages[0]?.sessions ?? [];
  const kept = keptRows(held?.sessions ?? first, list, order);
  const placed = new Set(kept.map(({ item }) => item.conversation));
  const own = (item: ListedSession) => ({ item, placed: item });
  const later = list.items.slice(first.length).filter((item) => !placed.has(item.conversation));

  return {
    sections: byDay([...kept, ...later.map(own)], order, day),
    outdated: !Equal.equals(
      places(byDay(kept, order, day)),
      places(byDay(first.map(own), order, day)),
    ),
  };
}
