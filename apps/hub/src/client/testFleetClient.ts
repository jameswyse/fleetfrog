import { Context, Effect, Option, Predicate, Stream, type Schema } from "effect";
import { assert } from "ubqtest";

import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { installationWithMachine } from "./testInstallation.ts";

import type { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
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

export const adminClient = Effect.fnUntraced(function* (
  capabilities: Partial<AgentCapabilities> = {},
) {
  const client = yield* fleetClientFor("admin", capabilities);
  const { grant, commands, hub } = client;

  const next = <T extends HubCommand["_tag"]>(tag: T) =>
    commands.pipe(
      Stream.filter((command): command is Extract<HubCommand, { _tag: T }> => command._tag === tag),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );

  const act = (action: string, input: Schema.JsonObject, revision: string) =>
    grant.client("Act", { action, input, revision });

  const list = (area: string, target?: string) =>
    grant.client("Actions", { area, ...(target !== undefined && { target }) });

  const setRoots = (roots: ReadonlyArray<string>) =>
    hub.machines
      .setDiscoveryRoots({ machineId: client.machineId, roots })
      .pipe(Effect.andThen(hub.feed.invalidate));

  return { ...client, next, act, list, setRoots };
});

export const checkoutPath = "/private-path/backend";
export const orchard = repositoryKey({ _tag: "Remote", host: "example.test", path: "orchard" });

export const startInspection = Effect.fnUntraced(function* (
  { act, review, machineId }: Effect.Success<ReturnType<typeof adminClient>>,
  path: string = checkoutPath,
) {
  const { result } = yield* act(
    "Inspect",
    { target: orchard, machineId, path },
    yield* review("inspect", orchard),
  );

  assert(Predicate.hasProperty(result, "inspectionId"));
  assert(Predicate.isString(result.inspectionId));

  return result.inspectionId;
});
