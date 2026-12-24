import { randomUUID } from "node:crypto";

import { Context, DateTime, Duration, Effect, Layer, PubSub, Random } from "effect";
import { RpcTest } from "effect/rpc";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { AgentAuthenticationLive } from "../agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "../agents/agentHandlers.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { demoLayout, demoMachineGroups, demoMachines, demoRepositories } from "./demoFleetData.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { buildWorld, machineInfo, repositoryKeys } from "./demoWorld.ts";
import { liven } from "./liven.ts";
import { runSimulatedAgent } from "./runSimulatedAgent.ts";
import { seedActivity } from "./seedActivity.ts";
import { seedReadings } from "./seedReadings.ts";

import type { DemoMachineKey } from "./demoFleetData.ts";
import type { DemoWorld } from "./demoWorld.ts";

const quietStart = Duration.seconds(90);

const pairDemoMachines = Effect.gen(function* () {
  const { userId: owner } = yield* DemoVisitor;
  const machines = yield* MachineStore;
  const groups = yield* MachineGroupStore;
  const layouts = yield* RepositoryLayoutStore;
  const { targetVersion } = yield* AgentUpdates;
  const now = yield* DateTime.now;
  const world = buildWorld({ machines: demoMachines, repositories: demoRepositories, now });
  const client = yield* RpcTest.makeClient(AgentRpcs);
  const worldChanged = yield* PubSub.sliding<void>(1);

  yield* layouts.save(
    owner,
    {
      sort: "name",
      groupByOwner: false,
      pinned: repositoryKeys(world, demoLayout.pinned),
      groups: demoLayout.groups.map((group) => ({
        id: RepositoryGroupId.make(group.id),
        name: group.name,
        repositories: repositoryKeys(world, group.repositories),
      })),
      collapsed: [],
    },
    0,
  );

  const machineIds = new Map<DemoMachineKey, MachineId>();

  for (const machine of world.machines) {
    const machineId = MachineId.make(randomUUID());

    machineIds.set(machine.spec.key, machineId);
    const { token, tokenHash } = issueAgentToken();

    yield* machines.create({
      owner,
      id: machineId,
      tokenHash,
      info: machineInfo(machine.spec, now, targetVersion),
      discoveryRoots: [machine.spec.roots.repositories, machine.spec.roots.work],
      purpose: machine.spec.purpose,
      features: machine.spec.features,
      pairedAt: DateTime.subtract(now, { days: machine.spec.pairedDaysAgo }),
    });
    yield* machines.setArchiveFolder({ machineId, folder: machine.spec.archive });
    yield* seedReadings({ machineId, spec: machine.spec, agentVersion: targetVersion });
    yield* runSimulatedAgent({
      client,
      token,
      world,
      machine,
      agentVersion: targetVersion,
      worldChanged,
    }).pipe(Effect.forkScoped);
  }

  for (const { group, machines: keys } of demoMachineGroups) {
    yield* groups.save({
      group,
      machines: keys.flatMap((key) => machineIds.get(key) ?? []),
    });
  }

  yield* seedActivity({ world, machineIds });

  yield* Effect.gen(function* () {
    const delay = yield* Random.nextBetween(40, 80);

    yield* Effect.sleep(Duration.seconds(delay));
    yield* liven(world);
    yield* PubSub.publish(worldChanged, undefined);
  }).pipe(Effect.forever, Effect.delay(quietStart), Effect.forkScoped);

  return { world, machineIds };
});

export class DemoFleet extends Context.Service<
  DemoFleet,
  { readonly world: DemoWorld; readonly machineIds: ReadonlyMap<DemoMachineKey, MachineId> }
>()("fleetfrog/DemoFleet") {
  static readonly layer = Layer.effect(this)(pairDemoMachines).pipe(
    Layer.provide([AgentHandlers, AgentAuthenticationLive]),
  );
}
