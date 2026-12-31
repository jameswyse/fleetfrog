import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoContainers } from "../demo/demoContainers.ts";
import { adminClient } from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

const setup = Effect.fnUntraced(function* (control: boolean) {
  const client = yield* adminClient({
    reportsContainers: true,
    checksContainerUpdates: true,
    allowedTiers: control ? ["containers", "container-control"] : ["containers"],
  });

  const { hub, owner, grant, machineId } = client;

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

  const reading = demoContainers("nas", hub.now);
  assert(reading._tag === "Ready");
  yield* hub.agent.ReportContainers({ reading }, hub.asMachine);

  return { ...client, access, input: { machine: machineId } };
});

test(
  "the dashboard asks the agent for a fresh image check",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, input, next } = yield* setup(true);

      const check = yield* hub.dashboard.CheckContainerUpdates(input, {
        headers: { cookie: owner },
      });

      assert.equal(check, null);
      yield* next("CheckContainerUpdates").pipe(Effect.timeout("5 seconds"));
    }),
  ),
);

test(
  "a machine that only allows collection refuses a manual image check",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, input } = yield* setup(false);

      const check = yield* hub.dashboard.CheckContainerUpdates(input, {
        headers: { cookie: owner },
      });

      assert.match(check ?? "", /“Control containers”/);
    }),
  ),
);

test(
  "clients can filter collected updates with read access but need control to request a check",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, input, next, access } = yield* setup(true);
      assert.equal((yield* access(2, false)).outcome, "Success");
      const page = yield* grant.client("ReadContainers", { ...input, status: "update" });
      assert(page.items.length > 0);
      assert(page.items.every((item) => item.container?.update?.status === "available"));
      assert(page.items.some((item) => item.container?.update?.managedBy === "Arcane"));
      const run = () => grant.client("CheckDockerUpdates", input);
      assert.equal((yield* Effect.flip(run()))._tag, "Denied");
      assert.equal((yield* access(3, true)).outcome, "Success");
      const { call } = yield* connect(grant.env);
      assert.match(reply(yield* call("containers-check-updates", input)), { requested: true });
      yield* next("CheckContainerUpdates").pipe(Effect.timeout("5 seconds"));
    }),
  ),
);

test(
  "a client stops waiting for image checks when Docker stops reporting",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, input, access } = yield* setup(true);
      yield* access(2, false);
      const read = () => grant.client("ReadContainers", input);
      const reading = demoContainers("nas", hub.now);
      assert(reading._tag === "Ready");
      yield* hub.agent.ReportContainers(
        {
          reading: { ...reading, inventory: { ...reading.inventory, checkingUpdates: true } },
        },
        hub.asMachine,
      );
      assert.equal((yield* read()).machines[0]?.checkingUpdates, true);
      yield* hub.agent.ReportContainers({ reading: { _tag: "Unavailable" } }, hub.asMachine);
      const after = yield* read();
      assert.equal(after.machines[0]?.status, "Unavailable");
      assert.equal(after.machines[0]?.checkingUpdates, undefined);
    }),
  ),
);
