import { Cache, DateTime, Effect, Option, Schema, Stream, SubscriptionRef } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  HistoryRead,
  HistoryTool,
  ProjectId,
  SessionId,
  windowSize,
} from "@fleetfrog/protocol/domain/history";
import { TimeZoneName, totalTokens } from "@fleetfrog/protocol/domain/usage";

import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { GithubReadings } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { pullRequestPage } from "../github/pullRequestPage.ts";
import { withPullRequestSessions } from "../history/folderSessions.ts";
import { readSessions } from "../history/listSessions.ts";
import { readPromptSenders } from "../history/promptSenders.ts";
import { readConversationPage } from "../history/readConversation.ts";
import { conversationPrompt } from "../history/sessionSummary.ts";
import { historyReader } from "../history/visibleHistory.ts";
import { HubConfig } from "../hubConfig.ts";
import { readPlanLimits } from "../limits/machineLimits.ts";
import { readDirectory } from "../projects/projectDirectory.ts";
import { countOpenProblems, readRankedProblems } from "../projects/projectProblems.ts";
import { readRecords } from "../projects/projectRecords.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { readUsage } from "../usage/readUsage.ts";
import { mobileBlocks, mobileTitle } from "./mobileMarkdown.ts";

import type { HistoryReader } from "../history/visibleHistory.ts";
import type { databaseTimeZones } from "../usage/databaseTimeZones.ts";

function history<A, E>(
  read: (reader: HistoryReader) => Effect.Effect<A, E, SqlClient.SqlClient | CurrentCaller>,
) {
  return SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        const reader = yield* historyReader(yield* CurrentCaller);

        return yield* read(reader);
      }),
    ),
  );
}

const fixedZone = /^(?:GMT|UTC)([+-])(0\d|1[0-7]):?([0-5]\d)$/;

export const mobileZone = Schema.Union([
  TimeZoneName,
  Schema.String.check(Schema.isPattern(fixedZone)),
]);

export function mobileOffset(name: string) {
  const match = fixedZone.exec(name);

  if (!match) {
    return null;
  }

  const [, sign, hours, minutes] = match;
  const offset = (Number(hours) * 60 + Number(minutes)) * (sign === "+" ? 1 : -1);

  return {
    postgres: `UTC${sign === "+" ? "-" : "+"}${hours}:${minutes}`,
    zone: DateTime.zoneMakeOffset(offset * 60_000),
  };
}

const usageQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ timeZone: Schema.optionalKey(mobileZone) }),
);

export const usage = Effect.fnUntraced(function* (zones: Effect.Success<typeof databaseTimeZones>) {
  const input = yield* usageQuery.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const requested = input.value.timeZone ?? "UTC";
  const fixed = mobileOffset(requested);
  const timeZone = fixed?.postgres ?? (yield* Cache.get(zones, requested));

  const now = DateTime.setZone(
    yield* DateTime.now,
    fixed?.zone ?? DateTime.zoneMakeNamedUnsafe(timeZone),
  );

  const day = (days: number) => DateTime.formatIsoDate(DateTime.subtract(now, { days }));

  return yield* history((reader) =>
    Effect.gen(function* () {
      const plans = yield* readPlanLimits(reader);

      const report = yield* readUsage(reader, {
        from: day(6),
        to: day(0),
        timeZone,
        by: "agent",
      });

      const previous = yield* readUsage(reader, {
        from: day(13),
        to: day(7),
        timeZone,
        by: "agent",
      });

      return {
        through: day(0),
        cost: report.total.cost,
        unpriced: report.total.unpriced,
        previous: {
          tokens: totalTokens(previous.total),
          cost: previous.total.cost,
          unpriced: previous.total.unpriced,
        },
        daily: report.series.map(({ start, id, tokens, cost, unpriced }) => ({
          day: start,
          tool: id,
          tokens,
          cost,
          unpriced,
        })),
        plans: plans.map(({ tool, plan, accountNumber, readAt, windows }) => ({
          tool,
          plan,
          account: accountNumber,
          readAt: DateTime.formatIso(readAt),
          windows: windows.map(({ name, minutes, usedPercent, resetsAt }) => ({
            name,
            minutes,
            remaining:
              resetsAt && resetsAt.epochMilliseconds <= now.epochMilliseconds
                ? null
                : Math.max(0, 100 - usedPercent),
            resetsAt: resetsAt && DateTime.formatIso(resetsAt),
          })),
        })),
        sessions: report.total.sessions,
        tokens: totalTokens(report.total),
        uncounted: report.uncounted,
        agents: report.agents.map((agent) => ({
          tool: agent.id,
          cost: agent.cost,
          unpriced: agent.unpriced,
          sessions: agent.sessions,
          tokens: totalTokens(agent),
        })),
      };
    }),
  );
});

const sessionQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ tool: Schema.optionalKey(HistoryTool) }),
);

export const sessions = Effect.gen(function* () {
  const input = yield* sessionQuery.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { tool: filter } = input.value;
  const { role } = yield* CurrentCaller;
  const fleet = yield* FleetFeed.use((feed) => feed.current(role));

  const names = new Map<string, string>(
    fleet.machines.map((machine) => [machine.id, machineLabel(machine)]),
  );

  const page = yield* history((reader) =>
    readSessions(reader, {
      order: "active",
      startedBy: null,
      limit: 30,
      ...(filter && { tools: [filter] }),
    }),
  );

  return {
    sessions: page.sessions.map(({ session, title, tool, machine, activeAt }) => ({
      id: session,
      title: title && mobileTitle(title),
      tool,
      machine: names.get(machine) ?? "Unknown machine",
      activeAt,
    })),
  };
});

function checkoutState(parked: boolean | null | undefined) {
  if (parked === true) {
    return "Parked";
  }

  return parked === false ? "Checked out" : null;
}

const cursor = Schema.FiniteFromString.pipe(Schema.decodeTo(HistoryRead.Conversation.fields.from));

const conversationPath = HttpRouter.schemaPathParams(
  Schema.Union([
    Schema.Struct({ session: SessionId, from: cursor }),
    Schema.Struct({
      session: SessionId,
      through: Schema.Union([Schema.Literal("latest"), cursor]),
    }),
  ]),
);

export const conversation = Effect.gen(function* () {
  const input = yield* conversationPath.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { page, senders, parentTool } = yield* history((reader) =>
    Effect.gen(function* () {
      const { page: part, header } = yield* readConversationPage(reader, input.value, true);

      const sources = yield* readPromptSenders(
        reader,
        part.entries.flatMap((entry) =>
          entry.kind === "user" ? [{ ordinal: entry.ordinal, at: entry.at, body: entry.text }] : [],
        ),
      );

      return {
        page: part,
        senders: sources,
        parentTool: header.startedBy?.kind === "subagent" ? header.tool : null,
      };
    }),
  );

  return {
    steps: page.entries.flatMap((entry) =>
      entry.kind === "call"
        ? [
            {
              ordinal: entry.ordinal,
              name: entry.name,
              summary: entry.summary,
              failed: entry.failure !== null,
            },
          ]
        : [],
    ),
    messages: page.entries.flatMap((entry) => {
      if (entry.kind !== "user" && entry.kind !== "assistant") {
        return [];
      }

      const from = senders.get(entry.ordinal);
      const prompt = entry.kind === "user" ? conversationPrompt(entry.text) : "";
      const characters = Array.from(prompt && prompt !== entry.text.trim() ? prompt : entry.text);
      const text = characters.slice(0, windowSize).join("");

      const fallback = entry.kind === "user" && parentTool ? { senderTool: parentTool } : {};

      const sender =
        from?.kind === "agent"
          ? from.session
            ? { senderTool: from.session.tool }
            : { sender: "an agent in " + from.app }
          : from
            ? { sender: from.app }
            : fallback;

      return [
        {
          ordinal: entry.ordinal,
          speaker: entry.kind,
          ...sender,
          text,
          ...mobileBlocks(text),
          truncated: characters.length > windowSize || entry.length > Array.from(entry.text).length,
        },
      ];
    }),
    next: "from" in input.value ? page.next : null,
    previous: "through" in input.value ? page.next : null,
    canJump: true,
  };
});

export const projects = Effect.gen(function* () {
  const { owner } = yield* CurrentCaller;
  const saved = yield* ProjectStore.use((store) => store.list(owner));

  const directory = yield* readDirectory(owner);
  const appearances = new Map(directory?.appearances.map((item) => [item.projectId, item]));

  const counts = new Map(
    (yield* countOpenProblems()).map((item) => [item.projectId, item.problems]),
  );

  return {
    groups: directory?.groups ?? [],
    projects: saved
      .map(({ projectId, name, links }) => ({
        id: projectId,
        groupId: appearances.get(projectId)?.groupId ?? null,
        icon: appearances.get(projectId)?.icon ?? null,
        name,
        problems: counts.get(projectId) ?? 0,
        repositories: links.length,
      }))
      .toSorted((a, b) => b.problems - a.problems || a.name.localeCompare(b.name)),
  };
});

const projectPath = HttpRouter.schemaPathParams(Schema.Struct({ projectId: ProjectId }));

export const problems = Effect.gen(function* () {
  const input = yield* projectPath.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { owner } = yield* CurrentCaller;
  const records = yield* readRecords({ projectId: input.value.projectId });

  const project = (yield* ProjectStore.use((store) => store.list(owner))).find(
    (item) => item.projectId === input.value.projectId,
  );

  const page = yield* readRankedProblems({
    projectId: input.value.projectId,
    status: "open",
    limit: 100,
  });

  return {
    records: records.map(({ recordId, kind, title, explanation, recordedAt, confirmedAt }) => ({
      recordedAt,
      id: recordId,
      kind: kind === "result" && confirmedAt === null ? "claimed" : kind,
      title,
      explanation: explanation ?? null,
      ...mobileBlocks(explanation ?? ""),
    })),
    links: [
      ...(project?.links ?? []).map(({ linkId, key, title, purpose }) => ({
        id: linkId,
        label: title ?? key,
        detail: purpose,
      })),
      ...(project?.references ?? []).map(({ linkId, label, purpose }) => ({
        id: linkId,
        label,
        detail: purpose,
      })),
    ],
    problems: page.problems.map(
      ({ problemId, title, description, workaround, reports, reportedAt }) => ({
        reportedAt,
        descriptionBlocks: description ? (mobileBlocks(description).blocks ?? []) : [],
        workaroundBlocks: workaround ? (mobileBlocks(workaround).blocks ?? []) : [],
        id: problemId,
        title,
        description: description ?? null,
        workaround,
        reports,
      }),
    ),
    more: page.more,
  };
});

const pullRequestQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    page: Schema.optionalKey(
      Schema.FiniteFromString.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 0, maximum: 1000000 }),
      ),
    ),
  }),
);

export const pullRequests = Effect.gen(function* () {
  const input = yield* pullRequestQuery.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { owner, role } = yield* CurrentCaller;
  const fleet = yield* FleetFeed.use((feed) => feed.current(role));
  const viewer = yield* UserStore.use((users) => Stream.runHead(users.githubViewer(owner)));
  const settings = yield* GithubStore.use((github) => SubscriptionRef.get(github.connection));
  const readings = yield* SubscriptionRef.get(yield* GithubReadings);

  const page = pullRequestPage(
    fleet,
    { query: "", filter: "all", machine: null, page: input.value.page ?? 0, repositories: null },
    Option.getOrNull(viewer),
    settings,
    readings,
    yield* DateTime.now,
    { demo: (yield* HubConfig).demo, watched: false },
  );

  const linked = yield* history((reader) =>
    SqlClient.SqlClient.use((sql) => withPullRequestSessions(sql, reader, page)),
  );

  const order = { review: 0, opened: 1, other: 2 };
  const rows = linked.rows.toSorted((a, b) => order[a.section] - order[b.section]);

  return {
    rows: rows.map(
      ({
        label,
        number,
        title,
        author,
        branch,
        checks,
        actions,
        draft,
        stale,
        section,
        url,
        status,
        additions,
        deletions,
        updatedAt,
        copies,
      }) => ({
        status,
        additions,
        deletions,
        updatedAt: updatedAt && DateTime.formatIso(updatedAt),
        copies: copies.map(({ name, parked, unavailable, awaitingScan, lastSession }) => ({
          machine: name,
          state: unavailable
            ? "Unavailable"
            : awaitingScan
              ? "Waiting for a scan"
              : checkoutState(parked),
          session: lastSession
            ? {
                id: lastSession.session,
                tool: lastSession.tool,
                title: lastSession.title && mobileTitle(lastSession.title),
                activeAt: DateTime.formatIso(lastSession.activeAt),
                machine: name,
              }
            : null,
        })),
        label,
        number,
        title,
        author,
        branch,
        checks,
        ...(actions && { actions }),
        draft,
        stale,
        section,
        url: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/u.test(url) ? url : null,
      }),
    ),
    total: page.total,
    partial:
      !page.connected ||
      Boolean(page.transferred?.length) ||
      page.limited ||
      page.stale > 0 ||
      page.failed ||
      page.partial > 0 ||
      page.unavailable > 0 ||
      Boolean(page.pending),
  };
});
