import { Clock, Context, Layer, Effect, Redacted, Schedule, Stream, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import {
  advanceLogCursor,
  logProblem,
  type LogCursor,
  type LogPage,
  type LogQuery,
} from "@fleetfrog/protocol/domain/containerLogs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { makeAgentQueries } from "../agents/makeAgentQueries.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { readContainers, reportsContainers } from "./containers.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const logAccessRecorder = Effect.gen(function* () {
  const expiry = new Map<string, number>();
  const writer = yield* Semaphore.make(1);

  return <E>(key: string, record: Effect.Effect<void, E>) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;

      if ((expiry.get(key) ?? 0) > now) {
        return;
      }

      for (const [id, until] of expiry) {
        if (until > now) {
          break;
        }

        expiry.delete(id);
      }

      yield* record;
      expiry.set(key, now + 3_600_000);
    }).pipe(writer.withPermits(1));
});

const makeContainerLogs = Effect.gen(function* () {
  const sessions = yield* AgentSessions;
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const audit = yield* AuditLog;
  const recordAccess = yield* logAccessRecorder;

  const queries = makeAgentQueries<LogPage>({
    timeout: "7 seconds",
    unanswered: () => logProblem("Timeout"),
  });

  const open = Effect.fnUntraced(function* (
    {
      machine: id,
      container,
      lines,
      since: initial,
      overlap,
      until,
    }: LogQuery & LogCursor & { readonly until?: string },
    owner: UserId,
    grant?: string,
  ) {
    const session = (yield* sessions.online).get(id);

    if (!session) {
      return Stream.succeed(logProblem("Interrupted"));
    }

    if (!session.capabilities.readsContainerLogs) {
      return Stream.succeed(logProblem("Update"));
    }

    const accessProblem = Effect.map(sessions.online, (online) => {
      const current = online.get(id);

      if (current?.sessionId !== session.sessionId) {
        return "Interrupted" as const;
      }

      return reportsContainers(current.capabilities) &&
        current.capabilities.allowedTiers.includes("container-control")
        ? null
        : ("Denied" as const);
    });

    const problem = yield* accessProblem;

    if (problem) {
      return Stream.succeed(logProblem(problem));
    }

    const machine = (yield* feed.current("admin")).machines.find((m) => m.id === id);
    const [snapshot] = yield* readContainers(sql, [id]);
    const target = snapshot?.inventory?.containers.find((c) => c.id === container);

    if (!machine || !target) {
      return Stream.succeed(logProblem("Missing"));
    }

    yield* recordAccess(
      JSON.stringify([owner, grant, id, container]),
      Effect.flatMap(audit.person(owner), (person) =>
        audit.record(
          {
            _tag: "ContainerLogsOpened",
            machineId: id,
            machineName: machineLabel(machine),
            container: target.name,
          },
          person,
          grant,
        ),
      ),
    );
    let cursor: LogCursor = initial ? { since: initial, ...(overlap && { overlap }) } : {};
    let received = false;

    const read = Effect.gen(function* () {
      const before = yield* accessProblem;

      if (before) {
        return logProblem(before);
      }

      const page = yield* queries.ask(
        id,
        (requestId) =>
          sessions.send(
            id,
            HubCommand.cases.ReadContainerLogs.make({
              requestId,
              window: {
                container,
                lines: lines ?? (grant ? 100 : 500),
                since: cursor.overlap?.tail ?? cursor.since ?? null,
                until: until ?? null,
              },
            }),
            session.since,
          ),
        (requestId) =>
          sessions.send(
            id,
            HubCommand.cases.CancelContainerLogs.make({ requestId }),
            session.since,
          ),
      );

      const after = yield* accessProblem;

      if (after) {
        return logProblem(after);
      }

      if (grant || until || page.problem) {
        return page;
      }

      let entries = Redacted.value(page.entries);

      if (cursor.overlap) {
        const peak = entries.findLastIndex((line) => line.at === cursor.since);

        if (peak >= 0) {
          const end = peak + cursor.overlap.rows;
          entries = entries.slice(entries[end]?.at === cursor.overlap.tail ? end + 1 : peak + 1);
        }
      }

      cursor = advanceLogCursor(cursor, entries);

      return { ...page, entries: Redacted.make(entries) };
    });

    return Stream.fromEffect(read).pipe(
      Stream.repeat(Schedule.spaced("2 seconds")),
      Stream.filter((page) => {
        if (received && page.problem === "Busy") {
          return false;
        }

        received = true;

        return true;
      }),
      Stream.takeUntil((page) => Boolean(grant) || Boolean(until) || page.problem !== null),
    );
  });

  return { open, answer: queries.answer };
});

export class ContainerLogs extends Context.Service<
  ContainerLogs,
  Effect.Success<typeof makeContainerLogs>
>()("fleetfrog/ContainerLogs") {
  static readonly layer = Layer.effect(this, makeContainerLogs);
}
