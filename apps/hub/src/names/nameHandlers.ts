import { Array, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { NameRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { wordsIn } from "@fleetfrog/protocol/domain/wordsIn";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { limitReads } from "../history/searchText.ts";
import { findSessions, readNamedSessions } from "../history/sessionNames.ts";
import { historyReader } from "../history/visibleHistory.ts";
import { findItems, readNamedItems } from "../library/itemNames.ts";
import { transaction } from "../persistence/transaction.ts";
import { findOpenProblems } from "../projects/projectProblems.ts";
import { exactMatch, nearMatch } from "./titleMatch.ts";

import type { TitleMatch } from "./titleMatch.ts";

const longestLook = 3000;

const findNames = Effect.fn("Names.find")(function* (text: string) {
  const { owner } = yield* historyReader(yield* requireOwner);
  const words = wordsIn(text);

  if (words.length === 0) {
    return { sessions: [], items: [], problems: [] };
  }

  const sql = yield* SqlClient.SqlClient;
  yield* limitReads(longestLook);

  const closest = <A, E, R>(find: (match: TitleMatch) => Effect.Effect<ReadonlyArray<A>, E, R>) =>
    find(exactMatch(sql, { text, words })).pipe(
      Effect.filterOrElse(Array.isReadonlyArrayNonEmpty, () =>
        find(nearMatch(sql, { text, words })),
      ),
    );

  return {
    sessions: yield* closest((match) => findSessions(owner, match)),
    items: yield* closest((match) => findItems(owner, match)),
    problems: yield* closest((match) => findOpenProblems(owner, match)).pipe(
      Effect.catchTag("ProjectsUnavailable", () => Effect.succeed([])),
    ),
  };
}, transaction);

export const NameHandlers = NameRpcs.toLayer({
  FindNames: ({ text }) => findNames(text),
  ReadNames: Effect.fn("Names.read")(function* ({ sessions, items }) {
    const { owner } = yield* historyReader(yield* requireOwner);

    return {
      sessions: yield* readNamedSessions(owner, sessions),
      items: yield* readNamedItems(owner, items),
      problems: [],
    };
  }, transaction),
});
