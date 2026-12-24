import { DateTime, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { noText } from "./sessionList.ts";
import { arrangeRows, holdRows } from "./sessionRows.ts";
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
  listing: { owner: "tester", purges: 0, text: noText, filter: {}, order },
  sessions,
});

const listOf = (before: string | null, ...sessions: ReadonlyArray<ReturnType<typeof listed>>) => ({
  pages: [{ sessions, before }],
  items: sessions,
});

const titles = (...arranged: Parameters<typeof arrangeRows>) =>
  arrangeRows(...arranged).sections.flatMap(({ items }) => items.map(({ title }) => title));

test("a held session pushed onto the next page keeps its row", () => {
  const list = listOf("more", newest, newer);

  assert.deepEqual(titles(holding(newer, older), list, order, day), [newer.title, older.title]);
  assert.equal(arrangeRows(holding(newer, older), list, order, day).outdated, true);
});

test("a held session that left the results loses its row, even with more pages to load", () => {
  const list = listOf("more", newer, older);

  assert.deepEqual(titles(holding(newest, newer, older), list, order, day), [
    newer.title,
    older.title,
  ]);
});

test("held sessions without a time keep their rows only when they sort after the last one loaded", () => {
  const undated = (session: ReturnType<typeof listed>) => ({ ...session, activeAt: null });
  const [first, second, third] = [undated(oldest), undated(older), undated(newer)];

  assert.deepEqual(titles(holding(first, third), listOf("more", second), order, day), [
    third.title,
  ]);
});

const loaded = (list: ReturnType<typeof listOf>) => AsyncResult.success(list);

test("the rows are held until every one of them has left the results", () => {
  const held = holding(older);
  const pushedDown = loaded(listOf("more", newest, newer));
  assert.equal(holdRows(held, held.listing, pushedDown), held);

  const left = loaded(listOf(null, newest, newer));
  assert.deepEqual(holdRows(held, held.listing, left)?.sessions, [newest, newer]);
});
