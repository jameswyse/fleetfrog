import { DateTime, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { noText } from "./sessionList.ts";
import { arrangeRows, holdRows, narrowRows } from "./sessionRows.ts";
import { listed } from "./testSessions.ts";

const order = "active" as const;
const zone = Option.getOrThrow(DateTime.zoneMakeNamed("Australia/Brisbane"));
const day = { zone, today: "2026-09-01" };

const activeAt = (minute: number) => {
  const number = String(minute).padStart(2, "0");

  return listed({
    session: SessionId.make(`a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c30${number}`),
    title: `Active at ${minute}`,
    project: null,
    activeAt: `2026-09-01T03:${number}:00.000Z`,
  });
};

const [oldest, older, newer, newest] = [activeAt(10), activeAt(20), activeAt(30), activeAt(40)];

const holding = (...sessions: ReadonlyArray<ReturnType<typeof listed>>) => ({
  pages: 1,
  listing: { owner: "tester", purges: 0, text: noText, filter: {}, order },
  sessions,
});

const listOf = (before: string | null, ...sessions: ReadonlyArray<ReturnType<typeof listed>>) => ({
  pages: [{ sessions, before }],
  items: sessions,
});

const beyond = ({ activeAt: at, session }: ReturnType<typeof listed>) => `${at ?? ""}/${session}`;

const titles = (...arranged: Parameters<typeof arrangeRows>) =>
  arrangeRows(...arranged).flatMap(({ items }) => items.map(({ title }) => title));

test("a held session pushed onto the next page keeps its row", () => {
  const list = listOf(beyond(newer), newest, newer);

  assert.deepEqual(titles(holding(newer, older), list, order, day), [newer.title, older.title]);
});

test("a held session that left the results loses its row, even with more pages to load", () => {
  const list = listOf(beyond(older), newer, older);

  assert.deepEqual(titles(holding(newest, newer, older), list, order, day), [
    newer.title,
    older.title,
  ]);
});

test("held sessions without a time keep their rows only when they sort after the last one loaded", () => {
  const undated = (session: ReturnType<typeof listed>) => ({ ...session, activeAt: null });
  const [first, second, third] = [undated(oldest), undated(older), undated(newer)];

  assert.deepEqual(titles(holding(first, third), listOf(beyond(second), second), order, day), [
    third.title,
  ]);
});

test("a range of days keeps a session that overlaps it, as the hub does", () => {
  const during = (title: string, startedAt: string, lastActive: string) =>
    listed({
      session: SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c3050"),
      title,
      project: null,
      startedAt,
      activeAt: lastActive,
    });

  const items = [
    during("Before", "2026-09-01T01:00:00.000Z", "2026-09-01T02:00:00.000Z"),
    during("Into it", "2026-09-01T01:00:00.000Z", "2026-09-02T02:00:00.000Z"),
    during("Out of it", "2026-09-02T01:00:00.000Z", "2026-09-04T02:00:00.000Z"),
    during("After", "2026-09-03T00:00:00.000Z", "2026-09-04T02:00:00.000Z"),
  ];

  const kept = narrowRows(items, {
    activeFrom: "2026-09-02T00:00:00.000Z",
    activeTo: "2026-09-03T00:00:00.000Z",
  });

  assert.deepEqual(
    kept.map(({ title }) => title),
    ["Into it", "Out of it"],
  );
});

const loaded = (list: ReturnType<typeof listOf>) => AsyncResult.success(list);

test("the rows are held until every one of them has left the results", () => {
  const held = holding(older);
  const pushedDown = loaded(listOf(beyond(newer), newest, newer));
  assert.deepEqual(holdRows(held, held.listing, pushedDown), held);

  const left = loaded(listOf(null, newest, newer));
  assert.deepEqual(holdRows(held, held.listing, left)?.sessions, [newest, newer]);
});

test("a session that left the results stays out when later activity moves the list's end", () => {
  const held = holding(newer, older, oldest);
  const left = loaded(listOf(beyond(oldest), newer, oldest));
  const afterwards = listOf(beyond(newer), newest, newer);
  const kept = holdRows(held, held.listing, left);

  assert.deepEqual(titles(kept, afterwards, order, day), [newer.title, oldest.title]);
});

test("a session that left a paused search loses its row once the search has passed it", () => {
  const list = listOf(beyond(oldest), newer);

  assert.deepEqual(titles(holding(newer, older), list, order, day), [newer.title]);
});

test("loading another page extends a hold, but a late arrival on that page waits", () => {
  const held = holding(newest);
  const first = listOf(beyond(newest), newest);

  const next = (items: typeof first.items) =>
    AsyncResult.success({
      pages: [...first.pages, ...listOf(null, ...items).pages],
      items: [...first.items, ...items],
    });

  const extended = holdRows(held, held.listing, next([older, oldest]));
  assert.deepEqual(extended?.sessions, [newest, older, oldest]);
  const refreshed = holdRows(extended, held.listing, next([newer, older, oldest]));
  assert.deepEqual(refreshed?.sessions, [newest, older, oldest]);
});

test("a held row targets the latest copy of its conversation, even after it leaves the page", () => {
  const held = holding(older, oldest);
  const copy = { ...newest, conversation: oldest.conversation };
  const changed = holdRows(held, held.listing, loaded(listOf(null, copy, older)));
  assert.deepEqual(
    changed?.sessions.map(({ session }) => session),
    [older.session, copy.session],
  );
  const later = listOf(beyond(newer), newer);
  assert.deepEqual(titles(changed, later, order, day), [older.title, copy.title]);
});
