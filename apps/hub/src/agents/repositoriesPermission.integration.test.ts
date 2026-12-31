import { Effect, Fiber, Stream } from "effect";
import { assert, test } from "ubqtest";

import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { TrashedCheckout } from "@fleetfrog/protocol/domain/trash";

const capabilities: AgentCapabilities = {
  allowedTiers: [],
  permissions: { repositories: true },
  policyReadable: true,
  updatesItself: false,
};

test(
  "turning Repositories off on the machine hides its repos, and turning it on brings them back",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { agent, agents, asMachine, dashboard, feed, machineId, machines, scan, now } = hub;
      const admin = { headers: { cookie: yield* hub.signIn("admin") } };
      const roots = ["~/Projects"];
      yield* machines.setDiscoveryRoots({ machineId, roots });
      yield* machines.setArchiveFolder({ machineId, folder: "~/Archive" });
      yield* scan("orchard");

      const commands = yield* agents.connect({ machineId, capabilities });

      const configured = yield* commands.pipe(
        Stream.flatMap((command) =>
          command._tag === "Configure"
            ? Stream.make([...command.discoveryRoots, command.archiveFolder])
            : Stream.empty,
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );

      const allow = (repositories: boolean) =>
        agent.Advertise(
          { capabilities: { ...capabilities, permissions: { repositories } } },
          asMachine,
        );

      const shown = feed.current("admin", true).pipe(
        Effect.map((fleet) => ({
          repositories: fleet.repositories.length,
          machine: fleet.machines.find(({ id }) => id === machineId),
        })),
      );

      assert.match(yield* shown, {
        repositories: 1,
        machine: { allowsRepositories: true, features: { repositories: true } },
      });

      yield* allow(false);

      const off = {
        repositories: 0,
        machine: {
          allowsRepositories: false,
          features: { repositories: false },
          discoveryRoots: [],
          archiveFolder: null,
        },
      };

      assert.match(yield* shown, off);

      yield* agent.Report(
        { report: { _tag: "Discovery", roots: [], completedAt: now, checkouts: [] } },
        asMachine,
      );

      const change = { machineId, feature: "repositories", enabled: true } as const;
      const refused = yield* Effect.flip(dashboard.SetMachineFeature(change, admin));
      assert.equal(refused._tag, "FeatureOffOnMachine");
      assert.match(yield* shown, off);

      yield* allow(true);
      yield* scan("orchard");

      assert.match(yield* shown, {
        repositories: 1,
        machine: {
          allowsRepositories: true,
          features: { repositories: true },
          discoveryRoots: [{ path: "~/Projects" }],
          archiveFolder: "~/Archive",
        },
      });

      const all = ["~/Projects", "~/Archive"] as const;
      assert.deepEqual([...(yield* Fiber.join(configured))], [[...all], [null], [...all]]);
    }),
  ),
);

test(
  "the hub hides a machine's Trash while the machine has its repos off, and keeps it when the policy can't be read",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { agent, agents, asMachine, feed, machineId, machines, scan, now } = hub;
      yield* machines.setDiscoveryRoots({ machineId, roots: ["~/Projects"] });
      yield* scan("orchard");
      yield* Effect.asVoid(agents.connect({ machineId, capabilities }));

      const trashed: TrashedCheckout = {
        id: TrashId.make("11111111-1111-4111-8111-111111111111"),
        originalPath: "/home/dev/Projects/old",
        identity: { _tag: "RootCommit", sha: "abc" },
        directoryName: "old",
        branch: "main",
        lastCommit: null,
        trashedAt: now,
        sizeBytes: 0,
        worktrees: [],
      };

      yield* agent.Report({ report: { _tag: "Trash", items: [trashed] } }, asMachine);

      const shown = feed.current("admin", true).pipe(
        Effect.map((fleet) => ({
          repositories: fleet.repositories.length,
          trash: fleet.machines.find(({ id }) => id === machineId)?.trash.length,
        })),
      );

      const reportsNothingFound = agent.Report(
        { report: { _tag: "Discovery", roots: [], completedAt: now, checkouts: [] } },
        asMachine,
      );

      const advertise = (change: Partial<AgentCapabilities>) =>
        agent.Advertise({ capabilities: { ...capabilities, ...change } }, asMachine);

      yield* advertise({ policyReadable: false, permissions: { repositories: false } });
      yield* reportsNothingFound;
      assert.deepEqual(yield* shown, { repositories: 1, trash: 1 });

      yield* advertise({ permissions: { repositories: false } });
      yield* reportsNothingFound;
      assert.deepEqual(yield* shown, { repositories: 0, trash: 0 });

      yield* advertise({});
      assert.deepEqual(yield* shown, { repositories: 1, trash: 1 });
    }),
  ),
);

test(
  "an admin can turn Repositories off on the hub while the machine has it off",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { agent, agents, asMachine, dashboard, feed, machineId, machines, scan } = hub;
      const admin = { headers: { cookie: yield* hub.signIn("admin") } };
      yield* machines.setDiscoveryRoots({ machineId, roots: ["~/Projects"] });
      yield* scan("orchard");
      yield* Effect.asVoid(agents.connect({ machineId, capabilities }));

      const allow = (repositories: boolean) =>
        agent.Advertise(
          { capabilities: { ...capabilities, permissions: { repositories } } },
          asMachine,
        );

      yield* allow(false);

      yield* dashboard.SetMachineFeature(
        { machineId, feature: "repositories", enabled: false },
        admin,
      );

      yield* allow(true);

      const fleet = yield* feed.current("admin", true);
      assert.equal(fleet.repositories.length, 0);
      assert.match(
        fleet.machines.find(({ id }) => id === machineId),
        { allowsRepositories: true, features: { repositories: false } },
      );
    }),
  ),
);

test(
  "turning Sessions off on the machine forgets its coding agents and T3 Code version",
  liveEffect(() =>
    Effect.gen(function* () {
      const { agent, agents, asMachine, machineId, machines } = yield* installationWithMachine;
      const sharing: AgentCapabilities = { ...capabilities, allowedTiers: ["sessions"] };
      yield* Effect.asVoid(agents.connect({ machineId, capabilities: sharing }));

      yield* machines.recordCodingAgents({
        machineId,
        programs: [{ _tag: "Installed", tool: "codex", version: "1" }],
      });

      yield* machines.recordT3CodeVersion({ machineId, version: "0.1.17" });
      yield* agent.Advertise({ capabilities: { ...sharing, allowedTiers: [] } }, asMachine);

      assert.match(yield* machines.find(machineId), { codingAgents: [], t3CodeVersion: null });
    }),
  ),
);
