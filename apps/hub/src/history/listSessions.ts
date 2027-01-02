import { Effect, Order, Predicate, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import {
  historyPageSize,
  LastCommand,
  SessionCounts,
  SessionId,
  SessionList,
} from "@fleetfrog/protocol/domain/history";

import { placeInTime } from "./activity/activityGroups.ts";
import { shellTools } from "./activity/shellPrograms.ts";
import { scriptTool } from "./apps/sessionApps.ts";
import { callSummary } from "./callSummary.ts";
import {
  conversationSessions,
  copyMatches,
  firstCopy,
  hasLaterCopy,
  isEarlierCopy,
  latestCopy,
  noLaterCopyMatches,
  sharesConversation,
} from "./copies/conversationCopies.ts";
import { findEdits } from "./edits/findEdits.ts";
import { findSteps } from "./edits/findSteps.ts";
import { endedBySlash, readLinkedWorktrees } from "./edits/linkedWorktrees.ts";
import {
  countableMatches,
  findNewestMatches,
  listedAfter,
  matchRows,
  newestFirst,
} from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { saidBy, saidByAnyone } from "./saidBy.ts";
import {
  firstTerm,
  separateWords,
  searchPage,
  type SearchTerms,
  hasText,
  matchedText,
  planForValues,
  runSearch,
  withoutWorkers,
} from "./searchText.ts";
import { isoTime, sessionHeader, sessionsListedUnder } from "./sessionHeader.ts";
import { canSeePlace, isMainSession, readableBy, visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead, ListedSession, ListOrder } from "@fleetfrog/protocol/domain/history";

import type { FoundEdits } from "./edits/findEdits.ts";
import type { LinkedWorktrees } from "./edits/linkedWorktrees.ts";
import type { Said } from "./saidBy.ts";
import type { HistoryReader } from "./visibleHistory.ts";

interface Narrowing {
  readonly edits: FoundEdits | null;
  readonly worktrees: LinkedWorktrees;
}

type Sessions = HistoryRead["Sessions"] & Narrowing;
type Counts = HistoryRead["SessionCounts"] & Narrowing;

const recentlyActive = 5;

const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

const byLastEdit = Order.make<{ readonly session: string; readonly at: string | null }>(
  (left, right) =>
    Order.String(right.at ?? "", left.at ?? "") || Order.String(left.session, right.session),
);

const decodeCounts = Schema.decodeUnknownEffect(SessionCounts);

function during(
  sql: SqlClient.SqlClient,
  { from, to, activeFrom, activeTo }: Counts,
  session: string,
) {
  const startedAt = sql`${sql(session)}.started_at`;
  const activeAt = sql`${sql(session)}.active_at`;

  return sql`${from ? sql`and ${startedAt}>=${from}::timestamptz` : sql``}
    ${to ? sql`and ${startedAt}<${to}::timestamptz` : sql``}
    ${activeFrom ? sql`and ${activeAt}>=${activeFrom}::timestamptz` : sql``}
    ${activeTo ? sql`and ${startedAt}<${activeTo}::timestamptz` : sql``}`;
}

function doing(
  sql: SqlClient.SqlClient,
  { folder, repository, worktrees, edits }: Counts,
  session: string,
) {
  const startedIn = sql`${sql(session)}.folder`;
  const top = folder === undefined ? undefined : endedBySlash(folder);

  return sql`${
    top
      ? sql`and starts_with(${startedIn} || '/',${top})
          and strpos(substr(${startedIn},${top.length}),'/worktrees/')=0
          ${
            worktrees.length === 0
              ? sql``
              : sql`and not exists(select 1 from unnest(${worktrees.map(({ machine }) => machine)}::text[],
                  ${worktrees.map(({ path }) => path)}::text[]) linked(machine,path)
                where linked.machine=${sql(session)}.machine
                  and starts_with(${startedIn} || '/',linked.path || '/'))`
          }`
      : sql``
  }
    ${repository === undefined ? sql`` : sql`and ${sql(session)}.repository=${repository}`}
    ${edits ? sql`and ${sql(session)}.session=any(${[...edits.keys()]}::uuid[])` : sql``}`;
}

const chosenSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { projects, machines, tools, ...others }: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return sql`${yield* visibleHistory(reader, projects, session)}
    ${during(sql, others, session)}
    ${doing(sql, others, session)}
    ${machines ? sql`and ${sql(session)}.machine=any(${machines}::text[])` : sql``}
    ${tools ? sql`and ${sql(session)}.tool=any(${tools}::text[])` : sql``}`;
});

const narrowsCopies = ({ folder, repository, edits }: Counts) =>
  folder !== undefined || repository !== undefined || edits !== null;

function hasNewerCopy(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  input: Counts,
  session: string,
  matches: (copy: string) => Statement.Fragment = () => sql``,
) {
  return narrowsCopies(input)
    ? hasLaterCopy(
        sql,
        reader,
        session,
        (copy) => sql`true ${during(sql, input, copy)} ${doing(sql, input, copy)} ${matches(copy)}`,
      )
    : isEarlierCopy(sql, reader, session);
}

function searchedCopies(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  input: Counts,
  { text, said, latestListed }: { text: SearchTerms; said: Said; latestListed: Statement.Fragment },
) {
  return {
    titles: said.titles,
    isEarlierCopy: hasNewerCopy(
      sql,
      reader,
      input,
      "s",
      (copy) => sql`and ${copyMatches(sql, copy, text, said)}`,
    ),
    shownFromEarlierCopy: narrowsCopies(input)
      ? sql`false`
      : noLaterCopyMatches(sql, reader, { text, said, latestListed }),
  };
}

const beneath = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const listedUnder = sql`${sql(session)}.listed_under`;
  const { startedBy } = input;

  if (startedBy === undefined) {
    return sql``;
  }

  if (startedBy !== null) {
    yield* openSession(reader, startedBy);

    return sql`and ${listedUnder}=any((
      select ${conversationSessions(sql, reader, "x")} from retained_history_sessions x
      where x.session=${startedBy} and ${readableBy(sql, reader, "x")}
    )::uuid[]) and ${canSeePlace(sql, reader, session)}`;
  }

  const listed = sql`${yield* chosenSessions(reader, input, "p")}
    and not ${hasNewerCopy(sql, reader, input, "p")}`;

  return sql`and not exists(select 1 from retained_history_sessions k
      join retained_history_sessions p
        on ${sharesConversation(sql, reader, { member: "p", session: "k" })}
      where k.session=${listedUnder} and ${canSeePlace(sql, reader, session)}
        and ${readableBy(sql, reader, "k")} and ${listed})`;
});

const listedSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return sql`${yield* chosenSessions(reader, input, session)} ${yield* beneath(reader, input, session)}`;
});

const selectSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    columns,
    sessions,
    from,
    order,
    most,
    counted,
    match,
  }: Record<"columns" | "from" | "order" | "counted", Statement.Fragment> & {
    readonly most: number;
    readonly sessions?: Statement.Fragment;
    readonly match?: Statement.Fragment;
  },
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with page as (
      select ${columns} from ${sessions ?? sql`retained_history_sessions`} s ${from} order by ${order} limit ${most}
    )
    select s.session,s.project,s.tool,s.machine,s.events,s.numbering,s.events<s.target as incomplete,s.ended_short as "endedShort",
      s.prompts,s.worked::double precision as worked,${firstCopy(sql, reader, "s")} as conversation,
      ${latestCopy(sql, reader, "s")} as latest,
      ${sessionHeader(sql, reader)},started_sessions.* ${match ?? sql``}
    from page s cross join ${sessionsListedUnder(sql, reader, counted)} order by ${order}`.pipe(
    Effect.map((rows) =>
      rows.map(({ match: found, ...row }) => (found ? { ...row, match: found } : row)),
    ),
    Effect.flatMap(decodeList),
  );
});

const lastEdited = Effect.fnUntraced(function* (
  visible: Statement.Fragment,
  edits: FoundEdits | null,
  before: string | undefined,
  most: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const [last, session] = before?.split("/") ?? [];

  const shown = yield* sql`select s.session from retained_history_sessions s
    where ${visible}`.pipe(Effect.flatMap(decodeSessions));

  return shown
    .flatMap((listed) => edits?.get(listed.session) ?? [])
    .filter((edit) => session === undefined || byLastEdit(edit, { at: last || null, session }) > 0)
    .toSorted(byLastEdit)
    .slice(0, most);
});

function withEditTimes(
  sql: SqlClient.SqlClient,
  edits: ReadonlyArray<{ readonly session: string; readonly at: string | null }>,
) {
  return sql`(select r.*,e.edited_at from retained_history_sessions r
    join unnest(${edits.map(({ session }) => session)}::uuid[],
      ${edits.map(({ at }) => at)}::timestamptz[]) e(session,edited_at) using(session))`;
}

function positionIn(order: ListOrder, { startedAt, activeAt, edit }: ListedSession) {
  return { started: startedAt, active: activeAt, edited: edit?.at ?? null }[order];
}

const listSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    visible,
    counted,
    latestListed,
  }: Record<"visible" | "counted" | "latestListed", Statement.Fragment>,
  input: Sessions & { readonly order: ListOrder },
  most: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const { text: phrase, saidBy: speaker, before, order, edits } = input;

  if (order === "edited") {
    const page = yield* lastEdited(visible, edits, before, most);

    const found = yield* selectSessions(reader, {
      columns: sql`s.*`,
      sessions: withEditTimes(sql, page),
      from: sql`where ${readableBy(sql, reader, "s")}`,
      order: newestFirst(sql, order),
      most,
      counted,
    });

    return { found, stoppedAfter: null, suffix: "" };
  }

  const after = (cursor?: string) =>
    cursor ? listedAfter(sql, { before: cursor, order }, sql`false`) : sql`true`;

  const list = (
    remaining: Statement.Fragment,
    columns: Statement.Fragment,
    matching: Statement.Fragment,
    match = sql``,
  ) =>
    selectSessions(reader, {
      columns,
      from: sql`${matching} where ${visible} and ${remaining}`,
      order: newestFirst(sql, order),
      most,
      counted,
      match,
    });

  if (!phrase) {
    return { found: yield* list(after(before), sql`s.*`, sql``), stoppedAfter: null, suffix: "" };
  }

  const find = Effect.fnUntraced(function* (text: SearchTerms, cursor: string | undefined) {
    const remaining = after(cursor);
    const { offset, snippet } = matchedText(sql, firstTerm(text));
    const said = speaker ? saidBy(sql, reader, speaker, text) : saidByAnyone(sql);

    const match = sql`,(select json_build_object(
      'ordinal',e.ordinal,'kind',e.kind,'offset',e.skipped+${offset},'snippet',${snippet}
      ${Predicate.isString(text) ? sql`` : sql`,'word',${text.anchor}::text`})
    from ${said.recorded} e where e.owner=s.owner and e.session=s.session
      and e.ordinal=s.first_match) as match`;

    const { matches, stoppedAfter } = yield* findNewestMatches({
      owner: reader.owner,
      visible: sql`${visible} and ${said.sessions}`,
      text,
      ...searchedCopies(sql, reader, input, { text, said, latestListed }),
      order,
      remaining: { sessions: remaining, events: said.events("e") },
      matchesPerSession: 1,
      limit: most,
    });

    const found = yield* list(
      remaining,
      sql`s.*,m.first_match`,
      sql`join ${said.among(matchRows(sql, reader.owner, matches))} m(session,first_match) using(session)`,
      match,
    ).pipe(withoutWorkers);

    return { found, stoppedAfter };
  });

  return yield* searchPage(phrase, before, find);
});

const withEdits = Effect.fnUntraced(function* (
  { owner }: HistoryReader,
  sessions: readonly ListedSession[],
  edits: FoundEdits,
) {
  const shown = sessions.flatMap(({ session }) => edits.get(session) ?? []);
  const stepOf = yield* findSteps(owner, shown);

  return sessions.map((listed) => {
    const edit = edits.get(listed.session);

    return edit
      ? {
          ...listed,
          edit: { ...Struct.pick(edit, ["path", "at"]), ordinal: stepOf(edit) },
        }
      : listed;
  });
});

const narrowed = Effect.fnUntraced(function* <Asked extends HistoryRead["SessionCounts"]>(
  reader: HistoryReader,
  asked: Asked,
) {
  const { edited, folder } = asked;

  if (edited !== undefined) {
    yield* planForValues;
  }

  return {
    ...asked,
    edits: edited === undefined ? null : yield* findEdits(reader, edited),
    worktrees: folder === undefined ? [] : yield* readLinkedWorktrees(reader, folder),
  };
});

const decodeCommands = Schema.decodeUnknownEffect(Schema.Array(LastCommand));

export const readLastSuccessfulCommand = Effect.fnUntraced(function* (
  reader: HistoryReader,
  asked: HistoryRead["Sessions"] & { readonly words?: boolean },
) {
  const { text, projects } = asked;

  if (
    !text ||
    projects?.length !== 1 ||
    !projects[0] ||
    asked.before ||
    asked.startedBy !== undefined ||
    asked.saidBy
  ) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;
  const input = yield* narrowed(reader, asked);
  const visible = yield* listedSessions(reader, input, "s");

  const terms = asked.words ? (separateWords(text) ?? text) : text;

  const [command] = yield* sql`with latest as (
      select s.owner,s.session,s.title,s.numbering,p.ordinal as prompt,c.ordinal
      from retained_history_sessions s
      join history_events p using(owner,session)
      join history_tool_calls c using(owner,session)
      where ${visible} and s.calls_prepared and p.prompt and ${hasText(sql, sql`p.body`, terms)}
        and c.tool=any(${shellTools.filter((tool) => tool !== scriptTool)}::text[]) and c.outcome='ok'
        and c.ordinal>p.ordinal and c.ordinal<coalesce((
          select later.ordinal from history_events later where later.owner=p.owner and later.session=p.session
            and later.prompt and later.ordinal>p.ordinal order by later.ordinal limit 1
        ),s.events)
        and not exists(
          select 1 from history_activity a where a.owner=s.owner and a.session=s.session
            and a.kind='tool' and a.event=c.ordinal and a.details->>'background'='true')
        and not exists (
          select 1 from history_tool_calls earlier join retained_history_sessions original using(owner,session)
          where earlier.owner=c.owner and earlier.identity=c.identity and original.calls_prepared
            and earlier.outcome is not null
            and ${readableBy(sql, reader, "original")}
            and (${placeInTime(sql, "original", sql`earlier.at`)},earlier.ordinal)
              < (${placeInTime(sql, "s", sql`c.at`)},c.ordinal))
      order by c.at desc,c.session,c.ordinal desc limit 1
    )
    select l.session,l.title,l.numbering,l.prompt,l.ordinal,${callSummary(sql)} as summary
    from latest l join history_events e using(owner,session,ordinal)`.pipe(
    Effect.flatMap(decodeCommands),
    runSearch,
  );

  return command ?? null;
});

export const readSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  asked: HistoryRead["Sessions"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { limit = historyPageSize, text } = asked;
  const narrowing = yield* narrowed(reader, asked);
  const { edits } = narrowing;

  const order: ListOrder =
    asked.order === "edited" && (text || !edits) ? "started" : (asked.order ?? "started");

  const input = { ...narrowing, order };

  const visible = sql`${yield* listedSessions(reader, input, "s")}
    ${text ? sql`` : sql`and not ${hasNewerCopy(sql, reader, input, "s")}`}`;

  const counted = sql`${yield* chosenSessions(reader, input, "c")}
    and not ${hasNewerCopy(sql, reader, input, "c")}`;

  const latestListed = yield* listedSessions(reader, input, "latest");
  const list = listSessions(reader, { visible, counted, latestListed }, input, limit + 1);
  const { found, stoppedAfter, suffix } = yield* text ? runSearch(list) : list;

  const page = found.slice(0, limit);
  const sessions = edits ? yield* withEdits(reader, page, edits) : page;
  const final = sessions.at(-1);

  const last =
    final && found.length > limit
      ? { session: final.session, at: positionIn(order, final) }
      : stoppedAfter;

  return {
    sessions,
    ...(suffix === "/words" && { words: true }),
    before: last ? `${last.at ?? ""}/${last.session}${suffix}` : null,
    ...(stoppedAfter && { searchedTo: stoppedAfter.at }),
  };
});

export const readRecentSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { project }: HistoryRead["RecentSessions"],
) {
  const sql = yield* SqlClient.SqlClient;
  const input: Sessions = { projects: [project], edits: null, worktrees: [] };
  const visible = yield* chosenSessions(reader, input, "s");

  return yield* selectSessions(reader, {
    columns: sql`s.*`,
    from: sql`where ${visible} and ${isMainSession(sql, reader)}
      and not ${isEarlierCopy(sql, reader, "s")}`,
    order: newestFirst(sql, "active"),
    most: recentlyActive,
    counted: sql`${yield* chosenSessions(reader, input, "c")}
      and not ${isEarlierCopy(sql, reader, "c")}`,
  });
});

const countSessions = Effect.fnUntraced(function* (
  visible: Statement.Fragment,
  matching: Statement.Fragment,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select project,machine,tool,count(*)::integer as sessions,
      ${isoTime(sql, sql`min(s.started_at)`)} as "startedAt",
      ${isoTime(sql, sql`max(s.active_at)`)} as "activeAt"
    from retained_history_sessions s where ${visible} ${matching}
    group by project,machine,tool order by project,machine,tool`.pipe(Effect.flatMap(decodeCounts));
});

const countMatches = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { visible, latestListed }: Record<"visible" | "latestListed", Statement.Fragment>,
  input: Counts,
  text: SearchTerms,
) {
  const sql = yield* SqlClient.SqlClient;
  const said = saidByAnyone(sql);

  const matches = yield* countableMatches({
    owner: reader.owner,
    visible,
    text,
    ...searchedCopies(sql, reader, input, { text, said, latestListed }),
  });

  return matches
    ? yield* countSessions(
        visible,
        sql`and s.session in (select session from ${matches} m(session,ordinal))`,
      )
    : null;
}, runSearch);

export const readSessionCounts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  asked: HistoryRead["SessionCounts"],
) {
  const sql = yield* SqlClient.SqlClient;
  const input = yield* narrowed(reader, asked);
  const visible = yield* chosenSessions(reader, input, "s");
  const latestListed = yield* chosenSessions(reader, input, "latest");

  if (!input.text) {
    return yield* countSessions(visible, sql`and not ${hasNewerCopy(sql, reader, input, "s")}`);
  }

  const count = (terms: SearchTerms) =>
    countMatches(reader, { visible, latestListed }, input, terms);

  const exact = yield* count(input.text);
  const terms = exact?.length === 0 && separateWords(input.text);

  return terms ? yield* count(terms) : exact;
});
