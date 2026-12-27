import { Context, Effect } from "effect";
import { assert } from "ubqtest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { installationWithMachine } from "./testInstallation.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { Role } from "@fleetfrog/protocol/domain/user";

export const fleetClientFor = Effect.fnUntraced(function* (
  role: Role,
  capabilities: Partial<AgentCapabilities> = {},
) {
  const hub = yield* installationWithMachine;
  const owner = yield* hub.signIn("member", role);
  const grant = yield* hub.grant(owner, "read");

  const access = (revision: number, fleetActions: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      fleetActions,
    });

  assert.equal((yield* access(1, true)).outcome, "Success");
  const { machineId } = hub;

  const commands = yield* hub.agents.connect({
    machineId,
    capabilities: {
      allowedTiers: ["git"],
      policyReadable: true,
      updatesItself: false,
      reportsLiveUsage: true,
      ...capabilities,
    },
  });

  yield* hub.scan("orchard");

  const review = (area: string, target: string) =>
    grant.client("Actions", { area, target }).pipe(
      Effect.map((page) => {
        assert(page.revision);

        return page.revision;
      }),
    );

  const fetch = (revision: string) =>
    grant.client("Act", { action: "Fetch", input: { target: "all" }, revision });

  const reportDuringDispatch = Effect.fnUntraced(function* <A, E, R>(
    report: ReturnType<typeof hub.checkouts.apply>,
    action: Effect.Effect<A, E, R>,
  ) {
    const { sql } = hub;

    const [, result] = yield* overlapWrites(
      sql`lock table action_batches in access exclusive mode`,
      action,
      Effect.gen(function* () {
        const writer = yield* report.pipe(
          Effect.updateContext((context: Context.Context<never>) =>
            Context.omit(sql.transactionService)(context),
          ),
          Effect.forkScoped,
        );

        yield* sql`select 1 from pg_locks l where not l.granted and exists (
            select 1 from pg_locks blocked where not blocked.granted
            and pg_backend_pid() = any(pg_blocking_pids(blocked.pid))
            and blocked.pid = any(pg_blocking_pids(l.pid))
          )`.pipe(
          Effect.repeat({
            until: (locks) => locks.length > 0 || writer.pollUnsafe() !== undefined,
          }),
        );
      }),
    ).pipe(Effect.provide(hub.database));

    return result;
  });

  return { hub, owner, grant, commands, access, machineId, review, fetch, reportDuringDispatch };
});

export const fleetClient = fleetClientFor("user");
