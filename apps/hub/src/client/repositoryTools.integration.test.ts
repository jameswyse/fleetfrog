import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { execute, installationWithMachine } from "./testInstallation.ts";
import { connect, reply } from "./testMcpClient.ts";

test(
  "repos-list filters working copies by key and machine within the grant",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, scan, machineId, machines, checkouts, feed, now } =
        yield* installationWithMachine;

      const owner = yield* signIn("owner");
      const { call, tools } = yield* connect((yield* grant(owner, "read")).env);
      yield* scan("orchard");
      const second = MachineId.make(randomUUID());
      const { info } = yield* machines.find(machineId);
      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: second,
        tokenHash: randomUUID(),
        info,
        pairedAt: now,
        discoveryRoots: [],
      });
      yield* checkouts.replace({
        machineId: second,
        checkouts: [...(yield* checkouts.onMachine(machineId)).values()],
      });
      yield* feed.invalidate;

      const repo = "remote:example.test/orchard";
      assert.match(reply(yield* call("repos-list", { repo })), {
        repositories: [{ key: repo, copies: [{}, {}] }],
      });
      assert.match(reply(yield* call("repos-list", { repo, machine: machineId })), {
        repositories: [{ key: repo, copies: [{ machineId }] }],
      });

      for (const filter of [{ repo: "remote:example.test/other" }, { machine: randomUUID() }]) {
        assert.deepEqual(reply(yield* call("repos-list", filter)), { repositories: [] });
      }

      const projectId = randomUUID();
      const { client } = yield* grant(owner, "edit");
      yield* execute(client, { _tag: "Create", name: "Other", projectId, commandId: randomUUID() });
      const restricted = yield* connect((yield* grant(owner, "read", [projectId])).env);
      assert.deepEqual(reply(yield* restricted.call("repos-list")), { repositories: [] });
      assert.equal((yield* call("repos-local", { pullRequests: true })).isError, true);
      assert(!tools.some(({ name }) => name === "repos"));
    }),
  ),
);
