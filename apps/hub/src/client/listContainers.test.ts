import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoContainers } from "../demo/demoContainers.ts";
import { adminClient, fleetClient } from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

test(
  "only an admin can give a client Docker access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant } = yield* fleetClient;
      assert.equal(
        (yield* hub.rpc(owner, {
          _tag: "Update",
          id: grant.id,
          revision: 2,
          label: "Workshop",
          historyRead: false,
          projects: "all",
          containersRead: true,
        })).outcome,
        "InvalidSelection",
      );
      assert.equal((yield* Effect.flip(grant.client("ReadContainers", {})))._tag, "Denied");
    }),
  ),
);

test(
  "a former admin can rename a client without keeping Docker access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant } = yield* adminClient();

      const change = {
        _tag: "Update",
        id: grant.id,
        label: "Workshop",
        projects: "all",
        historyRead: false,
      } as const;

      assert.equal(
        (yield* hub.rpc(owner, { ...change, revision: 2, containersRead: true })).outcome,
        "Success",
      );
      yield* hub.sql`update users set role='user' where id=(select owner from project_grants where id=${grant.id})`;
      assert.equal((yield* Effect.flip(grant.client("ReadContainers", {})))._tag, "Denied");
      const before = yield* hub.rpc(owner, { _tag: "ListGrants" });
      const rename = yield* hub.rpc(owner, { ...change, revision: 3, label: "Renamed" });
      assert.equal(rename.outcome, "Success");
      assert.match(before.value, [{ id: grant.id, containersRead: false }]);
      assert.match((yield* hub.rpc(owner, { _tag: "ListGrants" })).value, [
        { id: grant.id, label: "Renamed", containersRead: false },
      ]);
    }),
  ),
);

test(
  "a granted client sees paged resources and loses access when the machine or owner withdraws it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, machineId } = yield* adminClient({
        reportsContainers: true,
        allowedTiers: ["containers"],
      });

      const read = () => grant.client("ReadContainers", { machine: machineId });

      const access = (revision: number, containersRead: boolean) =>
        hub.rpc(owner, {
          _tag: "Update",
          id: grant.id,
          revision,
          label: "Workshop",
          historyRead: false,
          projects: "all",
          containersRead,
        });

      const reading = demoContainers("studio", hub.now);
      const report = () => hub.agent.ReportContainers({ reading }, hub.asMachine);
      yield* report();
      assert.equal((yield* Effect.flip(read()))._tag, "Denied");
      assert.equal((yield* access(2, true)).outcome, "Success");

      const { call } = yield* connect(grant.env);
      assert.match(reply(yield* call("containers-list", { kind: "images", limit: 1 })), {
        kind: "images",
        machines: [{ imageBytes: 1085000000 }],
        items: [{ name: "ghcr.io/lilypad/api:2.4" }],
        nextOffset: 1,
      });

      const page = yield* grant.client("ReadContainers", {
        composeProject: "lilypad",
        limit: 2,
        offset: 1,
      });

      assert.match(page, {
        machines: [{ machineId, status: "Ready" }],
        items: [{ name: "lilypad-worker-1" }, { name: "lilypad-db-1" }],
        nextOffset: 3,
      });
      assert(page.machines[0]?.sampledAt);

      const volumes = yield* grant.client("ReadContainers", {
        kind: "volumes",
        composeProject: "lilypad",
        status: "used",
      });

      assert.match(volumes, {
        items: [{ name: "lilypad_data", containers: ["studio-lilypad-db-1"] }],
        nextOffset: null,
      });
      yield* hub.agent.ReportContainers({ reading: { _tag: "Unavailable" } }, hub.asMachine);
      assert.match((yield* read()).machines, [{ status: "Unavailable" }]);
      assert.equal((yield* read()).items.length, 12);
      yield* hub.agent.Advertise(
        {
          capabilities: {
            reportsContainers: true,
            policyReadable: true,
            updatesItself: false,
            allowedTiers: [],
          },
        },
        hub.asMachine,
      );
      yield* report();
      assert.deepEqual((yield* read()).items, []);
      assert.match(yield* hub.sql`select inventory_json,sampled_at from container_snapshots`, [
        { inventory_json: null, sampled_at: null },
      ]);
      assert.equal((yield* access(3, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(read()))._tag, "Denied");
    }),
  ),
);
