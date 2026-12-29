import { randomUUID } from "node:crypto";

import { Effect, Redacted, Schedule, Stream } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { demoTransfers } from "../demo/demoTransfers.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";

test(
  "only the requesting client's admin can approve the reviewed replacements once",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        url,
        readActivity,
        signIn,
        grant,
        agent,
        agents,
        machines,
        machineId: machine,
        asMachine,
        now,
      } = yield* installationWithMachine;

      const cookie = yield* signIn("owner");
      const owner = yield* makeClient({ url, headers: { cookie } });
      const other = yield* makeClient({ url, headers: { cookie: yield* signIn("other") } });

      const permitted = Effect.gen(function* () {
        const { token } = yield* owner("IssueGrant", {
          id: randomUUID(),
          label: "Build runner",
          access: "read",
          projects: "all",
          fleetActions: true,
        });

        return yield* makeClient({
          url,
          headers: { authorization: "Bearer " + Redacted.value(token) },
        });
      });

      const client = yield* permitted;
      const limited = yield* grant(cookie, "edit");
      const to = MachineId.make(randomUUID());
      const { token, tokenHash } = issueAgentToken();
      const receiver = demoMachines[1];
      assert(receiver);
      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: false, sessions: false },
        id: to,
        tokenHash,
        info: machineInfo(receiver, now, "1.0.0"),
        pairedAt: now,
        discoveryRoots: [],
      });

      const selection = {
        request: {
          _tag: "Review",
          machine,
          to,
          names: ["Lilypad.zip"],
          folder: ".",
          destination: ".",
        },
      } as const;

      assert.equal((yield* Effect.flip(limited.client("TransferFiles", selection)))._tag, "Denied");
      assert.equal((yield* client("TransferFiles", selection))._tag, "Failed");
      const starts: string[] = [];
      const disconnectOnStart = new Set<string>();

      for (const [machineId, headers] of [
        [machine, asMachine.headers],
        [to, { authorization: "Bearer " + token }],
      ] as const) {
        const commands = yield* agents.connect({
          machineId,
          capabilities: {
            allowedTiers: [machineId === machine ? "send" : "receive"],
            policyReadable: true,
            updatesItself: false,
          },
        });

        const respond = demoTransfers();
        yield* commands.pipe(
          Stream.runForEach((command) => {
            if (command._tag !== "Transfer") {
              return Effect.void;
            }

            const { requestId, request } = command;

            if (request._tag === "Start") {
              starts.push(machineId);

              if (machineId === machine && disconnectOnStart.has(request.id)) {
                return agents
                  .disconnect(machine)
                  .pipe(
                    Effect.andThen(
                      agent.ReportTransfer({ requestId, reply: respond(request) }, { headers }),
                    ),
                  );
              }
            }

            if (
              machineId === to &&
              (request._tag === "Cancel" || request._tag === "Poll") &&
              disconnectOnStart.has(request.id)
            ) {
              return agent.ReportTransfer(
                {
                  requestId,
                  reply:
                    request._tag === "Cancel"
                      ? { _tag: "Complete" }
                      : { _tag: "Running", bytes: 123 },
                },
                { headers },
              );
            }

            return agent.ReportTransfer({ requestId, reply: respond(request) }, { headers });
          }),
          Effect.forkScoped,
        );
      }

      const folder = yield* client("TransferFiles", {
        request: { ...selection.request, names: ["Previous builds"] },
      });

      assert(folder._tag === "Review");
      assert.deepEqual(folder.omitted, {
        count: 2,
        items: [
          { path: "Previous builds/.DS_Store", reason: "hidden" },
          { path: "Previous builds/Latest", reason: "link" },
        ],
      });
      assert.deepEqual(
        folder.files.map((f) => f.path),
        ["Previous builds/Lilypad 1.0.zip"],
      );
      const plan = yield* client("TransferFiles", selection);
      assert(plan._tag === "Review");
      assert.equal(plan.client, "Build runner");
      assert.equal(plan.files[0]?.previous, 79000000);
      const { id } = plan;
      const send = { request: { _tag: "Send", id, replace: true } } as const;
      const approval = yield* client("TransferFiles", send);
      assert(approval._tag === "Approval");
      assert.equal(approval.url, url + "/fleet/" + machine + "?tab=files&transfer=" + id);
      assert.equal((yield* other("TransferFiles", send))._tag, "Failed");
      assert.equal((yield* (yield* permitted)("TransferFiles", send))._tag, "Failed");
      assert.equal(
        (yield* owner("TransferFiles", { request: { ...send.request, replace: false } }))._tag,
        "Failed",
      );
      assert.equal(starts.length, 0);
      yield* Effect.all([owner("TransferFiles", send), owner("TransferFiles", send)], {
        concurrency: 2,
      });
      const status = owner("TransferFiles", { request: { _tag: "Status", id } });

      const done = yield* status.pipe(
        Effect.repeat({
          while: (s) => s._tag === "Running",
          schedule: Schedule.spaced("100 millis"),
        }),
        Effect.timeout("8 seconds"),
      );

      assert.equal(done._tag, "Complete");
      assert.equal(starts.length, 2);
      const events = yield* readActivity(cookie, { filter: { machineIds: [to] } });
      assert.match(events.entries[0], {
        event: {
          _tag: "FileTransfer",
          machineId: machine,
          destinationId: to,
          files: 1,
          replacements: 1,
          names: ["Lilypad.zip"],
        },
      });
      const next = yield* owner("TransferFiles", selection);
      assert(next._tag === "Review");
      disconnectOnStart.add(next.id);
      yield* owner("TransferFiles", { request: { _tag: "Send", id: next.id, replace: true } });
      const current = owner("TransferFiles", { request: { _tag: "Status", id: next.id } });

      const reconnecting = yield* current.pipe(
        Effect.repeat({
          while: (s) => s._tag === "Running",
          schedule: Schedule.spaced("200 millis"),
        }),
        Effect.timeout("6 seconds"),
      );

      assert.equal(reconnecting._tag, "Reconnecting");
      assert.match(yield* owner("TransferFiles", { request: { _tag: "Active", machine } }), {
        id: next.id,
      });
      yield* owner("TransferFiles", { request: { _tag: "Cancel", id: next.id } });

      const final = yield* current.pipe(
        Effect.repeat({
          while: (s) =>
            s._tag === "Running" || s._tag === "Reconnecting" || s._tag === "Cancelling",
          schedule: Schedule.spaced("200 millis"),
        }),
        Effect.timeout("6 seconds"),
      );

      assert.equal(final._tag, "Complete");
    }),
  ),
);
