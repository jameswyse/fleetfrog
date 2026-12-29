import { DateTime, Effect, Option, Schema, Stream, SubscriptionRef } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryRead, ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";
import { TimeZoneName, totalTokens } from "@fleetfrog/protocol/domain/usage";

import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { GithubReadings } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { pullRequestPage } from "../github/pullRequestPage.ts";
import { readSessions } from "../history/listSessions.ts";
import { readConversation } from "../history/readConversation.ts";
import { historyReader } from "../history/visibleHistory.ts";
import { HubConfig } from "../hubConfig.ts";
import { readPlanLimits } from "../limits/machineLimits.ts";
import { readDirectory } from "../projects/projectDirectory.ts";
import { countOpenProblems, readRankedProblems } from "../projects/projectProblems.ts";
import { readRecords } from "../projects/projectRecords.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { readUsage } from "../usage/readUsage.ts";

import type { HistoryReader } from "../history/visibleHistory.ts";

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

const usageQuery = HttpServerRequest.schemaSearchParams(
  Schema.Struct({ timeZone: Schema.optionalKey(TimeZoneName) }),
);

export const usage = Effect.gen(function* () {
  const input = yield* usageQuery.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const timeZone = input.value.timeZone ?? "UTC";
  const now = DateTime.setZone(yield* DateTime.now, DateTime.zoneMakeNamedUnsafe(timeZone));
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

export const sessions = Effect.gen(function* () {
  const { role } = yield* CurrentCaller;
  const fleet = yield* FleetFeed.use((feed) => feed.current(role));

  const names = new Map<string, string>(
    fleet.machines.map((machine) => [machine.id, machineLabel(machine)]),
  );

  const page = yield* history((reader) =>
    readSessions(reader, { order: "active", startedBy: null, limit: 30 }),
  );

  return {
    sessions: page.sessions.map(({ session, title, tool, machine, activeAt }) => ({
      id: session,
      title,
      tool,
      machine: names.get(machine) ?? "Unknown machine",
      activeAt,
    })),
  };
});

const conversationPath = HttpRouter.schemaPathParams(
  Schema.Struct({
    session: SessionId,
    from: Schema.FiniteFromString.pipe(Schema.decodeTo(HistoryRead.Conversation.fields.from)),
  }),
);

export const conversation = Effect.gen(function* () {
  const input = yield* conversationPath.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const page = yield* history((reader) => readConversation(reader, input.value));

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
    messages: page.entries.flatMap((entry) =>
      entry.kind === "user" || entry.kind === "assistant"
        ? [
            {
              ordinal: entry.ordinal,
              speaker: entry.kind,
              text: entry.text,
              truncated: Array.from(entry.text).length < entry.length,
            },
          ]
        : [],
    ),
    next: page.next,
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
    records: records.map(({ recordId, kind, title, explanation }) => ({
      id: recordId,
      kind,
      title,
      explanation: explanation ?? null,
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
    problems: page.problems.map(({ problemId, title, description, workaround, reports }) => ({
      id: problemId,
      title,
      description: description ?? null,
      workaround,
      reports,
    })),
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

  return {
    rows: page.rows.map(
      ({ label, number, title, author, branch, checks, draft, stale, section, url }) => ({
        label,
        number,
        title,
        author,
        branch,
        checks,
        draft,
        stale,
        section,
        url: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/u.test(url) ? url : null,
      }),
    ),
    total: page.total,
    partial:
      !page.connected ||
      page.limited ||
      page.stale > 0 ||
      page.failed ||
      page.partial > 0 ||
      page.unavailable > 0 ||
      Boolean(page.pending),
  };
});
