import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { SessionList } from "@fleetfrog/protocol/domain/history";

import { listArgs, settled } from "./sessionList.ts";
import { ListedBy, type Day } from "./sessionQueries.ts";
import { dayOf } from "./sessionsView.ts";

import type { ListedSession, SessionOrder } from "@fleetfrog/protocol/domain/history";

interface LoadedList {
  readonly pages: ReadonlyArray<typeof SessionList.Type>;
  readonly items: ReadonlyArray<ListedSession>;
}

export const HeldRows = Schema.Struct({
  listing: ListedBy,
  sessions: SessionList.fields.sessions,
});
type HeldRows = typeof HeldRows.Type;

export function loadedRows({
  props,
  queries,
}: {
  readonly props: Parameters<typeof settled>[0];
  readonly queries: Parameters<typeof listArgs>[1] & {
    readonly typed: Parameters<typeof settled>[1];
    readonly sessions: AsyncResult.AsyncResult<LoadedList, unknown>;
  };
}): HeldRows | null {
  const { typed, sessions } = queries;
  const listing = listArgs(settled(props, typed), queries);

  return listing === undefined || !AsyncResult.isSuccess(sessions) || sessions.waiting
    ? null
    : { listing, sessions: sessions.value.pages[0]?.sessions ?? [] };
}

export function keepHeld(held: HeldRows | null, loaded: HeldRows | null) {
  return held !== null &&
    held.sessions.length > 0 &&
    (loaded === null || Equal.equals(held.listing, loaded.listing))
    ? held
    : loaded;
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
  rows: HeldRows | null,
  { pages, items }: LoadedList,
  order: SessionOrder,
  day: Day,
) {
  const [first] = pages;
  const held = rows?.sessions ?? first?.sessions ?? [];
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
