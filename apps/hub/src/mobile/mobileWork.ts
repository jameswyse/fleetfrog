import { Cache, DateTime, Effect, Option, Schema, Stream, SubscriptionRef } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";
import { GithubPath } from "@fleetfrog/protocol/domain/github";
import {
  HistoryRead,
  HistoryTool,
  SessionId,
  windowSize,
} from "@fleetfrog/protocol/domain/history";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { TimeZoneName, totalTokens } from "@fleetfrog/protocol/domain/usage";

import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { readAndRefreshGithub } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { pullRequestPage } from "../github/pullRequestPage.ts";
import { withPullRequestSessions } from "../history/folderSessions.ts";
import { readSessions } from "../history/listSessions.ts";
import { readPromptSenders } from "../history/promptSenders.ts";
import { readConversationPage } from "../history/readConversation.ts";
import { conversationPrompt } from "../history/sessionSummary.ts";
import { historyReader } from "../history/visibleHistory.ts";
import { HubConfig } from "../hubConfig.ts";
import { pictureIcon, withPicture } from "../icons/iconPictures.ts";
import { readPlanLimits } from "../limits/machineLimits.ts";
import { readDirectory } from "../projects/projectDirectory.ts";
import { countOpenProblems, readRankedProblems } from "../projects/projectProblems.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { readUsage } from "../usage/readUsage.ts";
import { mobileBlocks, mobileTitle } from "./mobileMarkdown.ts";
import { problemBlocks, problemPage } from "./mobileProblems.ts";
import {
  copyId,
  defaultBranches,
  projectLinks,
  pageNumber,
  projectPath,
  readProject,
} from "./mobileProjects.ts";

import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { PullRequestRow } from "@fleetfrog/protocol/dashboard/pullRequests";

import type { HistoryReader } from "../history/visibleHistory.ts";
import type { databaseTimeZones } from "../usage/databaseTimeZones.ts";

export function history<A, E>(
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
    groups: directory?.groups.map(withPicture) ?? [],
    projects: saved
      .map(({ projectId, name, links }) => ({
        id: projectId,
        groupId: appearances.get(projectId)?.groupId ?? null,
        icon: pictureIcon(appearances.get(projectId)?.icon ?? null),
        name,
        problems: counts.get(projectId) ?? 0,
        repositories: links.length,
      }))
      .toSorted((a, b) => b.problems - a.problems || a.name.localeCompare(b.name)),
  };
});

export const problems = Effect.gen(function* () {
  const input = yield* projectPath.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { owner } = yield* CurrentCaller;

  const project = (yield* ProjectStore.use((store) => store.list(owner))).find(
    (item) => item.projectId === input.value.projectId,
  );

  const page = yield* readRankedProblems({
    projectId: input.value.projectId,
    status: "open",
    limit: 100,
  });

  return {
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
        ...problemBlocks(description, workaround),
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
    page: pageNumber,
    q: Schema.optionalKey(Schema.String),
    filter: Schema.optionalKey(Schema.Literals(["all", "review", "blocked"])),
  }),
);

function blocked(row: PullRequestRow) {
  return (
    row.checks === "FAILURE" ||
    row.checks === "ERROR" ||
    row.actions === "failed" ||
    row.reviewDecision === "CHANGES_REQUESTED" ||
    row.mergeStateStatus === "BLOCKED" ||
    row.mergeStateStatus === "BEHIND" ||
    row.mergeStateStatus === "DIRTY"
  );
}

export function partialPullRequests(
  result: ReturnType<typeof pullRequestPage>,
  repositories: ReadonlyArray<string> | null,
  fleet: Fleet,
  ignored: ReadonlyArray<string>,
) {
  if (repositories?.length === 0) {
    return false;
  }

  if (repositories) {
    const active = new Set<string>(fleet.repositories.map(({ key }) => key));
    const prefix = "remote:github.com/";

    for (const key of repositories) {
      if (active.has(key) || !key.startsWith(prefix)) {
        continue;
      }

      const path = key.slice(prefix.length).toLowerCase();

      if (Schema.is(GithubPath)(path) && !ignored.includes(path.split("/")[0] ?? "")) {
        return true;
      }
    }
  }

  return (
    !result.connected ||
    Boolean(result.transferred?.length) ||
    result.limited ||
    result.stale > 0 ||
    result.failed ||
    result.partial > 0 ||
    result.unavailable > 0 ||
    Boolean(result.pending)
  );
}

const pullPage = Effect.fnUntraced(function* (
  project: SavedProject | null,
  { page = 0, q = "", filter = "all" }: Effect.Success<typeof pullRequestQuery>,
) {
  const { owner, role } = yield* CurrentCaller;
  const fleet = yield* FleetFeed.use((feed) => feed.current(role));
  const viewer = yield* UserStore.use((users) => Stream.runHead(users.githubViewer(owner)));
  const settings = yield* GithubStore.use((github) => SubscriptionRef.get(github.connection));
  const readings = yield* readAndRefreshGithub;
  const repositories = project?.links.map(({ key }) => RepositoryKey.make(key)) ?? null;

  const result = pullRequestPage(
    fleet,
    { query: q, filter: "all", machine: null, page, repositories },
    Option.getOrNull(viewer),
    settings,
    readings,
    yield* DateTime.now,
    {
      demo: (yield* HubConfig).demo,
      watched: true,
      include: (row) =>
        filter === "all" || (filter === "review" ? row.section === "review" : blocked(row)),
    },
  );

  return {
    fleet,
    page: result,
    partial: partialPullRequests(result, repositories, fleet, settings?.ignored ?? []),
  };
});

export const overview = Effect.gen(function* () {
  const path = yield* projectPath.pipe(Effect.option);

  if (Option.isNone(path)) {
    return null;
  }

  const { projectId } = path.value;
  const project = yield* readProject(projectId);

  const {
    rows,
    problems: totalProblems,
    openProblems,
    workarounds,
  } = yield* problemPage(projectId, "open", 0, 1);

  const { page, partial } = yield* pullPage(project, {});

  return {
    links: projectLinks(project),
    counts: {
      repositories: project.links.length,
      pullRequests: partial ? null : page.total,
      problems: totalProblems,
      openProblems,
      workarounds,
    },
    pullRequestsPartial: partial,
    openProblem: rows[0] ?? null,
  };
});

export const pullRequests = (scope: "all" | "project") =>
  Effect.gen(function* () {
    const input = yield* pullRequestQuery.pipe(Effect.option);

    if (Option.isNone(input)) {
      return null;
    }

    const scoped = scope === "project";
    const route = scoped ? yield* projectPath.pipe(Effect.option) : Option.none();

    if (scoped && Option.isNone(route)) {
      return null;
    }

    const project = Option.isSome(route) ? yield* readProject(route.value.projectId) : null;
    const details = scoped || input.value.q !== undefined || input.value.filter !== undefined;
    const { page, fleet, partial } = yield* pullPage(project, input.value);
    const defaultBranch = defaultBranches(fleet);

    const linked = yield* history((reader) =>
      SqlClient.SqlClient.use((sql) => withPullRequestSessions(sql, reader, page)),
    );

    const order = { review: 0, opened: 1, other: 2 };
    const rows = linked.rows.toSorted((a, b) => order[a.section] - order[b.section]);

    return {
      rows: rows.map(
        ({
          repository,
          createdAt,
          readAt,
          comments,
          reviewDecision,
          mergeStateStatus,
          reviewers,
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
          ...(details && {
            repository,
            defaultBranch: defaultBranch(repository),
            openedAt: createdAt && DateTime.formatIso(createdAt),
            readAt: DateTime.formatIso(readAt),
            comments,
            reviewDecision,
            mergeStateStatus,
            reviewers,
          }),
          status,
          additions,
          deletions,
          updatedAt: updatedAt && DateTime.formatIso(updatedAt),
          copies: copies.map(
            ({ machine, path, name, parked, unavailable, awaitingScan, lastSession }) => ({
              ...(details && { id: copyId(machine, path), machineId: machine }),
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
            }),
          ),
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
      partial,
    };
  });
