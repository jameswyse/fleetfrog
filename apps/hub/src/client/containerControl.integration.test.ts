import { Effect, Fiber } from "effect";
import { assert, test } from "ubqtest";

import { protectedContainers } from "@fleetfrog/protocol/domain/containerControl";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoContainers } from "../demo/demoContainers.ts";
import { adminClient, fleetClient } from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

test(
  "control requires an admin, all projects and inventory access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant } = yield* fleetClient;

      const change = {
        _tag: "Update",
        id: grant.id,
        revision: 2,
        label: "Workshop",
        historyRead: false,
        projects: "all",
        containerControl: true,
      } as const;

      assert.equal(
        (yield* hub.rpc(owner, { ...change, containersRead: true })).outcome,
        "InvalidSelection",
      );
      const admin = yield* adminClient();
      assert.equal(
        (yield* admin.hub.rpc(admin.owner, { ...change, id: admin.grant.id })).outcome,
        "InvalidSelection",
      );
    }),
  ),
);

test(
  "inventory access alone cannot control a project and revocation takes effect immediately",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, machineId, next } = yield* adminClient({
        reportsContainers: true,
        controlsContainers: true,
        allowedTiers: ["containers", "container-control"],
      });

      const access = (revision: number, containerControl: boolean) =>
        hub.rpc(owner, {
          _tag: "Update",
          id: grant.id,
          revision,
          label: "Workshop",
          historyRead: false,
          projects: "all",
          containersRead: true,
          containerControl,
        });

      const reading = demoContainers("studio", hub.now);
      assert(reading._tag === "Ready");
      const inventory = reading.inventory;
      yield* hub.agent.ReportContainers(
        {
          reading: {
            ...reading,
            inventory: {
              ...inventory,
              containers: inventory.containers.map((c) =>
                c.name === "lilypad-mail-1" ? { ...c, oneOff: true } : c,
              ),
            },
          },
        },
        hub.asMachine,
      );
      const input = { machine: machineId, action: "restart", composeProject: "lilypad" } as const;
      const run = () => grant.client("ControlDocker", input);
      assert.equal((yield* access(2, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(run()))._tag, "Denied");
      assert.equal((yield* access(3, true)).outcome, "Success");
      const { call } = yield* connect(grant.env);
      const running = yield* call("containers-control", input).pipe(Effect.forkScoped);
      const command = yield* next("ControlContainers").pipe(Effect.timeout("5 seconds"));
      assert.equal(command.change.action, "restart");
      assert.equal(command.change.project, "lilypad");
      assert.equal(command.change.members.length, 5);
      assert.equal(
        command.change.members.some((c) => c.name === "lilypad-mail-1"),
        false,
      );
      const result = { changed: ["lilypad-api-1"], problem: "Docker stopped responding." };
      yield* hub.agent.ReportContainerControl(
        { requestId: command.requestId, result },
        hub.asMachine,
      );
      const partial = yield* Fiber.join(running);
      assert.equal(partial.isError, true);
      assert.match(reply(partial), result);
      const retry = yield* call("containers-control", input).pipe(Effect.forkScoped);
      const { requestId } = yield* next("ControlContainers").pipe(Effect.timeout("5 seconds"));

      const problem =
        "FleetFrog couldn't confirm what changed. Check the containers before trying again.";

      yield* hub.agent.ReportContainerControl(
        { requestId, result: { changed: [], problem } },
        hub.asMachine,
      );
      const unknown = yield* Fiber.join(retry);
      assert.equal(unknown.isError, true);
      assert.match(reply(unknown), { message: problem, changed: [], problem });
      assert.equal((yield* access(4, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(run()))._tag, "Denied");
    }),
  ),
);

test(
  "the hub protects a renamed hub's Compose neighbours and refuses stale targets",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, machineId } = yield* adminClient({
        reportsContainers: true,
        controlsContainers: true,
        allowedTiers: ["containers", "container-control"],
      });

      yield* hub.rpc(owner, {
        _tag: "Update",
        id: grant.id,
        revision: 2,
        label: "Workshop",
        historyRead: false,
        projects: "all",
        containersRead: true,
        containerControl: true,
      });
      const reading = demoContainers("studio", hub.now);
      assert(reading._tag === "Ready");
      const inventory = reading.inventory;
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              ...inventory,
              containers: inventory.containers.map((c, i) =>
                i === 0 ? { ...c, image: "ghcr.io/jameswyse/fleetfrog-hub:1" } : c,
              ),
            },
          },
        },
        hub.asMachine,
      );

      const run = (container: string) =>
        grant.client("ControlDocker", { machine: machineId, action: "stop", container });

      assert.match((yield* run("studio-lilypad-db-1")).problem ?? "", /FleetFrog needs/);
      assert.match((yield* run("studio-lilypad")).problem ?? "", /changed/);
      yield* hub.agent.ReportContainers({ reading: { _tag: "Unavailable" } }, hub.asMachine);
      assert.match((yield* run("studio-recipe-box-api-1")).problem ?? "", /current Docker reading/);
    }),
  ),
);

test(
  "the hub database host does not reserve a service name on other projects or machines",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* adminClient();
      const reading = demoContainers("studio", hub.now);
      assert(reading._tag === "Ready");
      const template = reading.inventory.containers[0];
      assert(template);
      const database = { ...template, service: "postgres", name: "photos-postgres-1" };
      const standalone = { ...database, id: "database", name: "postgres", project: null };
      const host = "123456789abc";
      const localHub = { ...template, id: host + "00", project: "control", name: "control-hub" };
      assert.deepEqual([...protectedContainers([database, standalone], host, "postgres")], []);
      assert.deepEqual(
        [...protectedContainers([localHub, database, standalone], host, "postgres")].toSorted(),
        [localHub.id, standalone.id],
      );
    }),
  ),
);
