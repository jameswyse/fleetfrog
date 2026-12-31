import { Cache, DateTime, Effect, Option, Stream, SubscriptionRef } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { HistoryRpcs, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

import { AgentSessions } from "../agents/agentSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { githubAccount, GithubReadings, readingsFrom } from "../github/githubReadings.ts";
import { GithubStore } from "../github/githubStore.ts";
import { askForLimits, readLimits, readPlanLimits } from "../limits/machineLimits.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { listProjects, selectedProjectsExist } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { withPullRequests } from "../usage/branchPullRequests.ts";
import { databaseTimeZones } from "../usage/databaseTimeZones.ts";
import { readUsage } from "../usage/readUsage.ts";
import { readActivity } from "./activity/readActivity.ts";
import { readFailedCalls } from "./activity/readFailedCalls.ts";
import { readEditedFiles } from "./edits/readEditedFiles.ts";
import { readInsightOverview } from "./insights/readInsightOverview.ts";
import {
  readInsightSection,
  readToolInsights,
  readTurnInsights,
  insightsReport,
} from "./insights/readInsights.ts";
import { readSkillInsights } from "./insights/readSkillInsights.ts";
import {
  keepPreparingInsights,
  makeInsightRefresh,
  readStoredInsights,
} from "./insights/storedInsights.ts";
import {
  readLastSuccessfulCommand,
  readRecentSessions,
  readSessionCounts,
  readSessions,
} from "./listSessions.ts";
import { lockHistory } from "./lockHistory.ts";
import { moveSession, purgeCount, purgeSession, collectionCounts } from "./manageHistory.ts";
import { repositoriesWithoutProject } from "./matchSessions.ts";
import { readConversation, readEvent, readOutline } from "./readConversation.ts";
import { findMatches, readSession, searchHistory } from "./readHistory.ts";
import { readPromptSteps } from "./timeline/readPromptSteps.ts";
import { readPromptTotals } from "./timeline/readPromptTotals.ts";
import { readStartedTotals } from "./timeline/readStartedTotals.ts";
import { readTimeline } from "./timeline/readTimeline.ts";
import { historyReader } from "./visibleHistory.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { AuditLog } from "../activity/auditLog.ts";
import type { HistoryReader } from "./visibleHistory.ts";

const denied = new Denied();

export const readSnapshot = <A, E>(
  run: (reader: HistoryReader) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  SqlClient.SqlClient.use((sql) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`set transaction isolation level repeatable read`;
          const reader = yield* historyReader(yield* CurrentCaller);

          return yield* run({ ...reader, repeatableRead: true });
        }),
      )
      .pipe(
        Effect.retry({
          times: 2,
          while: (error) =>
            error instanceof StorageUnavailable ||
            (SqlError.isSqlError(error) && error.reason._tag === "SerializationError"),
        }),
        rpcStorage,
      ),
  );

export const HistoryHandlers = HistoryRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* ProjectStore;
    const sql = yield* SqlClient.SqlClient;
    const agents = yield* AgentSessions;
    const feed = yield* FleetFeed;
    const github = yield* GithubReadings;
    const users = yield* UserStore;
    const { connection } = yield* GithubStore;
    const timeZones = yield* databaseTimeZones;
    const knownTimeZone = (name: string) => Cache.get(timeZones, name).pipe(rpcStorage);

    const asReader = Effect.fnUntraced(function* <A, E>(
      run: (reader: HistoryReader) => Effect.Effect<A, E, SqlClient.SqlClient | CurrentCaller>,
    ) {
      const reader = yield* historyReader(yield* CurrentCaller);

      return yield* run(reader);
    });

    const read = <A, E>(
      run: (reader: HistoryReader) => Effect.Effect<A, E, SqlClient.SqlClient | CurrentCaller>,
    ) => sql.withTransaction(asReader(run)).pipe(rpcStorage);

    const readableRepositories = Effect.gen(function* () {
      const caller = yield* CurrentCaller;
      const { repositories, archive } = yield* feed.current(caller.role);
      const known = [...repositories, ...archive];
      const selection = yield* caller.projects;

      if (selection === "all") {
        return known;
      }

      const projects = yield* listProjects(caller.owner).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );

      const linked = new Set(
        projects
          .filter(({ projectId }) => selection.includes(projectId))
          .flatMap(({ links }) => links.map(({ key }) => key)),
      );

      return known.filter(({ key }) => linked.has(key));
    }).pipe(rpcStorage);

    const manage = <A, E>(
      run: (owner: UserId) => Effect.Effect<A, E, SqlClient.SqlClient | AuditLog>,
      intent: "read" | "write" = "write",
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* requireOwner;

            if (intent === "write") {
              yield* caller.write;
            }

            return yield* run(caller.owner);
          }),
        )
        .pipe(rpcStorage);

    const overview = yield* makeInsightRefresh(readInsightOverview);
    const skills = yield* makeInsightRefresh(readSkillInsights);
    const sectionReport = yield* makeInsightRefresh(readInsightSection);

    yield* keepPreparingInsights({
      overview,
      skills,
      tools: sectionReport,
      turns: sectionReport,
      filters: sectionReport,
    });

    return HistoryRpcs.of({
      Sessions: (input) => read((reader) => readSessions(reader, input)),
      LastSuccessfulCommand: (input) => read((reader) => readLastSuccessfulCommand(reader, input)),
      SessionCounts: (input) => read((reader) => readSessionCounts(reader, input)),
      RecentSessions: (input) => read((reader) => readRecentSessions(reader, input)),
      EditedFiles: (input) => read((reader) => readEditedFiles(reader, input)),
      Outline: (input) => read((reader) => readOutline(reader, input)),
      Conversation: (input) => read((reader) => readConversation(reader, input)),
      Event: (input) => read((reader) => readEvent(reader, input)),
      PromptTotals: (input) => readSnapshot((reader) => readPromptTotals(reader, input)),
      StartedTotals: (input) => read((reader) => readStartedTotals(reader, input)),
      PromptSteps: (input) => read((reader) => readPromptSteps(reader, input)),
      Timeline: (input) => readSnapshot((reader) => readTimeline(reader, input)),
      Usage: Effect.fnUntraced(function* (input) {
        const timeZone = yield* knownTimeZone(input.timeZone);
        const report = yield* read((reader) => readUsage(reader, { ...input, timeZone }));

        if (input.by !== "branch") {
          return report;
        }

        const readable = yield* readableRepositories;
        const settings = yield* SubscriptionRef.get(connection);
        const readings = readingsFrom(settings, yield* SubscriptionRef.get(github));

        const restricted = readable.some(
          ({ key }) => readings.repositories.get(key)?.details?.restricted.length,
        );

        if (!settings || !restricted) {
          return withPullRequests(report, readable, readings);
        }

        const { owner } = yield* CurrentCaller;
        const viewer = yield* Stream.runHead(users.githubViewer(owner)).pipe(rpcStorage);

        const account = githubAccount(
          Option.getOrNull(viewer),
          settings.connections,
          readings,
          yield* DateTime.now,
        );

        return withPullRequests(report, readable, readings, account);
      }),
      StoredInsights: Effect.fnUntraced(function* ({ tab, ...input }) {
        const timeZone = yield* knownTimeZone(input.timeZone);

        return yield* sql
          .withTransaction(readStoredInsights({ ...input, timeZone }, tab))
          .pipe(rpcStorage);
      }),
      InsightOverview: Effect.fnUntraced(function* (input) {
        const scope = { ...input, timeZone: yield* knownTimeZone(input.timeZone) };

        return yield* overview.read(
          scope,
          "overview",
          readSnapshot((reader) => readInsightOverview(reader, scope)),
        );
      }),
      Insights: Effect.fnUntraced(function* ({ section, ...input }) {
        const scope = { ...input, timeZone: yield* knownTimeZone(input.timeZone) };

        if (section === undefined) {
          return yield* Effect.all(
            {
              tools: read((reader) => readToolInsights(reader, scope)),
              turns: read((reader) => readTurnInsights(reader, scope)),
            },
            { concurrency: 2 },
          ).pipe(Effect.map(insightsReport));
        }

        const part = section === "skills" ? "filters" : section;

        return yield* sectionReport.read(
          scope,
          part,
          read((reader) => readInsightSection(reader, scope, part)),
        );
      }),
      SkillInsights: Effect.fnUntraced(function* (input) {
        const scope = { ...input, timeZone: yield* knownTimeZone(input.timeZone) };

        return yield* skills.read(
          scope,
          "skills",
          read((reader) => readSkillInsights(reader, scope)),
        );
      }),
      Activity: (input) =>
        knownTimeZone(input.timeZone).pipe(
          Effect.flatMap((timeZone) =>
            read((reader) => readActivity(reader, { ...input, timeZone })),
          ),
        ),
      FailedCalls: (input) =>
        knownTimeZone(input.timeZone).pipe(
          Effect.flatMap((timeZone) =>
            read((reader) => readFailedCalls(reader, { ...input, timeZone })),
          ),
        ),
      Search: (input) => read((reader) => searchHistory(reader, input)),
      SessionMatches: (input) => read((reader) => findMatches(reader, input)),
      Session: (input) => read((reader) => readSession(reader, input)),
      PurgeCount: () => manage(purgeCount, "read"),
      CollectionCounts: () => manage(collectionCounts, "read"),
      RepositoriesWithoutProject: () => manage(repositoriesWithoutProject, "read"),
      PlanLimits: () => read(readPlanLimits),
      Limits: () =>
        agents.online.pipe(
          Effect.flatMap((online) => manage((owner) => readLimits(owner, online), "read")),
        ),
      RefreshLimits: () =>
        Effect.gen(function* () {
          const online = yield* agents.online;
          const caller = yield* CurrentCaller;

          const machines = yield* caller._tag === "Owner"
            ? manage((owner) => askForLimits(owner, online))
            : read(
                Effect.fnUntraced(function* ({ owner, projects }) {
                  if (projects !== "all") {
                    return yield* new Denied();
                  }

                  return yield* askForLimits(owner, online);
                }),
              );

          yield* Effect.forEach(
            machines,
            (machine) => agents.send(machine, HubCommand.cases.RefreshLimits.make({})),
            { discard: true },
          );
        }),
      Purge: (input) => manage((owner) => purgeSession(owner, input)),
      Move: (input) =>
        Effect.gen(function* () {
          yield* requireOwner;
          yield* store.available;

          return yield* manage((owner) =>
            Effect.gen(function* () {
              yield* lockHistory(owner);

              if (!(yield* selectedProjectsExist(owner, [input.project]))) {
                return yield* denied;
              }

              return yield* moveSession(owner, input);
            }),
          );
        }),
    });
  }),
);
