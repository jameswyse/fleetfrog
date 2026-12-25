import { Cache, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { HistoryRpcs, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { askForLimits, readLimits, readPlanLimits } from "../limits/machineLimits.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { projectSnapshot } from "../projects/projectSnapshot.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { databaseTimeZones } from "../usage/databaseTimeZones.ts";
import { readUsage } from "../usage/readUsage.ts";
import { readActivity } from "./activity/readActivity.ts";
import { readFailedCalls } from "./activity/readFailedCalls.ts";
import { readHandover } from "./handover/readHandover.ts";
import { sessionWorkspace } from "./handover/sessionWorkspace.ts";
import { readRecentSessions, readSessionCounts, readSessions } from "./listSessions.ts";
import { lockHistory } from "./lockHistory.ts";
import { moveSession, purgeCount, purgeSession, collectionCounts } from "./manageHistory.ts";
import { repositoriesWithoutProject } from "./matchSessions.ts";
import { readConversation, readEvent, readOutline } from "./readConversation.ts";
import { findMatches, readSession, searchHistory } from "./readHistory.ts";
import { readPromptSteps } from "./timeline/readPromptSteps.ts";
import { readPromptTotals } from "./timeline/readPromptTotals.ts";
import { readStartedTotals } from "./timeline/readStartedTotals.ts";
import { readTimeline } from "./timeline/readTimeline.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { AuditLog } from "../activity/auditLog.ts";
import type { HistoryReader } from "./visibleHistory.ts";

const denied = new Denied();

export const HistoryHandlers = HistoryRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* ProjectStore;
    const sql = yield* SqlClient.SqlClient;
    const agents = yield* AgentSessions;
    const feed = yield* FleetFeed;
    const timeZones = yield* databaseTimeZones;
    const knownTimeZone = (name: string) => Cache.get(timeZones, name).pipe(rpcStorage);

    const read = <A, E>(run: (reader: HistoryReader) => Effect.Effect<A, E, SqlClient.SqlClient>) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* CurrentCaller;
            const projects = yield* caller.history;

            return yield* run({ owner: caller.owner, projects });
          }),
        )
        .pipe(rpcStorage);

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

    return HistoryRpcs.of({
      Sessions: (input) => read((reader) => readSessions(reader, input)),
      SessionCounts: (input) => read((reader) => readSessionCounts(reader, input)),
      RecentSessions: (input) => read((reader) => readRecentSessions(reader, input)),
      Outline: (input) => read((reader) => readOutline(reader, input)),
      Conversation: (input) => read((reader) => readConversation(reader, input)),
      Event: (input) => read((reader) => readEvent(reader, input)),
      PromptTotals: (input) => read((reader) => readPromptTotals(reader, input)),
      StartedTotals: (input) => read((reader) => readStartedTotals(reader, input)),
      PromptSteps: (input) => read((reader) => readPromptSteps(reader, input)),
      Timeline: (input) => read((reader) => readTimeline(reader, input)),
      Usage: (input) =>
        knownTimeZone(input.timeZone).pipe(
          Effect.flatMap((timeZone) => read((reader) => readUsage(reader, { ...input, timeZone }))),
        ),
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
      Handover: (input) =>
        Effect.gen(function* () {
          const caller = yield* CurrentCaller;
          const handover = yield* read((reader) => readHandover(reader, input));
          const saved = yield* store.list(caller.owner);
          const fleet = yield* feed.current(caller.role);
          const selection = yield* caller.projects;

          return {
            ...handover,
            workspace: sessionWorkspace(
              fleet,
              projectSnapshot(saved, fleet, selection),
              selection,
              { machine: handover.session.machine, folder: handover.folder },
            ),
          };
        }).pipe(rpcStorage),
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
          const machines = yield* manage((owner) => askForLimits(owner, online));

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
