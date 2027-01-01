import { randomUUID } from "node:crypto";

import { Effect, Option, Redacted, Schedule, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { issueTokens } from "../client/oauth/oauthTokens.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { demoTransfers } from "../demo/demoTransfers.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";

const connect = Effect.fnUntraced(function* (legacy?: "sender" | "receiver" | "both") {
  const {
    url,
    readActivity,
    sql,
    updates,
    users,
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
        allowedTiers: ["update", machineId === machine ? "send" : "receive"],
        ...(legacy !== "both" &&
          legacy !== (machineId === machine ? "sender" : "receiver") && {
            sendsProjectFiles: true,
          }),
        policyReadable: true,
        updatesItself: true,
      },
    });

    const respond = demoTransfers();
    yield* commands.pipe(
      Stream.runForEach((command) => {
        if (command._tag !== "Transfer") {
          return Effect.void;
        }

        const { requestId, request } = command;

        if (request._tag === "Offer" && request.names.includes("app")) {
          const path = "app/.env";

          if (request.legacyReceiver) {
            return agent.ReportTransfer(
              {
                requestId,
                reply: {
                  _tag: "Failed",
                  message: `Update the receiving agent before sending. It can't receive ${path}.`,
                },
              },
              { headers },
            );
          }

          if (legacy === "sender") {
            const offered = respond({ ...request, names: ["app/readme"] });
            assert(offered._tag === "Offered");

            return agent.ReportTransfer(
              {
                requestId,
                reply: {
                  ...offered,
                  omitted: { count: 1, items: [{ path, reason: "private file" }] },
                },
              },
              { headers },
            );
          }
        }

        if (request._tag === "Check" && request.manifest.files[0]?.path === "clash") {
          return agent.ReportTransfer(
            {
              requestId,
              reply: {
                _tag: "Failed",
                message:
                  "The destination already has a folder called clash. Choose another folder.",
              },
            },
            { headers },
          );
        }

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
                request._tag === "Cancel" ? { _tag: "Complete" } : { _tag: "Running", bytes: 123 },
            },
            { headers },
          );
        }

        return agent.ReportTransfer({ requestId, reply: respond(request) }, { headers });
      }),
      Effect.forkScoped,
    );
  }

  return {
    client,
    limited: limited.client,
    cookie,
    owner,
    other,
    permitted,
    machine,
    to,
    selection,
    readActivity,
    starts,
    disconnectOnStart,
    sql,
    updates,
    users,
    url,
  };
});

const setup = connect();

test(
  "only clients with permission to transfer files see the allowed folders in the guide",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, limited, machine, to } = yield* setup;
      const guide = yield* client("Guide", {});
      assert.contains(guide, "files-send");
      assert.contains(guide, `"id":"${machine}"`);
      assert.contains(guide, `"id":"${to}"`);
      assert.contains(guide, '"send":["/Users/kit/Builds"]');
      assert.contains(guide, '"receive":["/Users/kit/FleetFrog Inbox"]');
      const restricted = yield* limited("Guide", {});
      assert.equal(restricted.includes("/Users/kit/"), false);
    }),
  ),
);

for (const legacy of ["sender", "receiver", "both"] as const) {
  test(
    `review with 1.5.0 on ${legacy}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { client, selection, starts } = yield* connect(legacy);
        const result = yield* client("TransferFiles", selection);

        assert.equal(result._tag, "Review");

        const review = (name: string) =>
          client("TransferFiles", { request: { ...selection.request, names: [name] } });

        if (legacy === "sender") {
          const mixed = yield* review("app");
          assert(mixed._tag === "Review");
          assert.equal(mixed.files[0]?.path, "app/readme");
          assert.equal(mixed.omitted?.items[0]?.path, "app/.env");
        }

        if (legacy === "receiver") {
          assert.deepEqual(yield* review("app"), {
            _tag: "Failed",
            message: "Update the receiving agent before sending. It can't receive app/.env.",
          });
          assert.deepEqual(yield* review("clash"), {
            _tag: "Failed",
            message: "The destination already has a folder called clash. Choose another folder.",
          });
        }

        assert.deepEqual(starts, []);
      }),
    ),
  );
}

test(
  "automatic updates wait for both ends of a file transfer",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, machine, to, selection, updates } = yield* setup;
      const review = yield* owner("TransferFiles", selection);
      assert(review._tag === "Review");
      const send = { request: { _tag: "Send", id: review.id, replace: true } } as const;
      assert.equal((yield* owner("TransferFiles", send))._tag, "Running");

      for (const machineId of [machine, to]) {
        const result = yield* Effect.flip(updates.start({ machineId, automatic: true }));
        assert.match(result, { _tag: "AgentNotUpdatable", busy: true });
      }
    }),
  ),
);

test(
  "a transfer waits if an agent started updating during review",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, to, selection, updates, starts } = yield* setup;
      const review = yield* owner("TransferFiles", selection);
      assert(review._tag === "Review");
      yield* updates.start({ machineId: to, automatic: true });

      const result = yield* owner("TransferFiles", {
        request: { _tag: "Send", id: review.id, replace: true },
      });

      assert.equal(result._tag, "Failed");
      assert.equal(starts.length, 0);
    }),
  ),
);

test(
  "a review outlives the access token but requires the current grant and an admin",
  liveEffect(() =>
    Effect.gen(function* () {
      const { owner, selection, sql, users, url, starts } = yield* setup;
      const user = Option.getOrThrow(yield* users.findByEmail(Email.make("owner@example.test")));
      const id = randomUUID();
      yield* owner("IssueGrant", {
        id,
        label: "Build runner",
        access: "read",
        projects: "all",
        fleetActions: true,
      });

      const tokens = yield* issueTokens(user.id, id, "runner").pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );

      const client = yield* makeClient({
        url,
        headers: { authorization: "Bearer " + tokens.access_token },
      });

      const review = yield* client("TransferFiles", selection);
      assert(review._tag === "Review");
      const send = { request: { _tag: "Send", id: review.id, replace: true } } as const;
      assert.equal((yield* client("TransferFiles", send))._tag, "Approval");
      const approve = owner("TransferFiles", send);
      yield* sql`update project_grants set fleet_actions=false where id=${id}`;
      assert.equal((yield* Effect.flip(approve))._tag, "Denied");
      yield* sql`update project_grants set fleet_actions=true where id=${id}`;
      yield* sql`update users set role='user' where id=${user.id}`;
      assert.equal((yield* Effect.flip(approve))._tag, "Denied");
      yield* sql`update users set role='admin' where id=${user.id}`;
      yield* sql`update oauth_tokens set issued_at=now() - interval '16 minutes' where grant_id=${id}`;
      assert.equal((yield* Effect.flip(client("TransferFiles", send)))._tag, "Denied");
      assert.equal(starts.length, 0);
      assert.equal((yield* approve)._tag, "Running");
    }),
  ),
);

test(
  "revoking the requesting client invalidates a pending approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, owner, selection, sql, starts } = yield* setup;
      const review = yield* client("TransferFiles", selection);
      assert(review._tag === "Review");
      yield* sql`delete from project_grants where label='Build runner'`;
      const send = { request: { _tag: "Send", id: review.id, replace: true } } as const;
      assert.equal((yield* Effect.flip(owner("TransferFiles", send)))._tag, "Denied");
      assert.equal(starts.length, 0);
    }),
  ),
);

test(
  "revoking a client stops the transfer it started",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, owner, selection, sql, starts } = yield* setup;

      const review = yield* client("TransferFiles", {
        request: { ...selection.request, names: ["Previous builds"] },
      });

      assert(review._tag === "Review");
      const { id } = review;

      const sent = yield* client("TransferFiles", {
        request: { _tag: "Send", id, replace: false },
      });

      assert.equal(sent._tag, "Running");
      yield* Effect.sync(() => starts.length).pipe(
        Effect.repeat({ until: (count) => count === 2, schedule: Schedule.spaced("10 millis") }),
        Effect.timeout("5 seconds"),
      );
      yield* sql`delete from project_grants where label='Build runner'`;

      const final = yield* owner("TransferFiles", { request: { _tag: "Status", id } }).pipe(
        Effect.repeat({
          while: ({ _tag }) => _tag === "Running" || _tag === "Cancelling",
          schedule: Schedule.spaced("100 millis"),
        }),
        Effect.timeout("15 seconds"),
      );

      assert.equal(final._tag, "Cancelled");
    }),
  ),
);

test(
  "only the requesting client's admin can approve the reviewed replacements once",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        url,
        client,
        cookie,
        owner,
        other,
        permitted,
        machine,
        to,
        selection,
        readActivity,
        starts,
        disconnectOnStart,
      } = yield* setup;

      const folder = yield* client("TransferFiles", {
        request: { ...selection.request, names: ["Previous builds"] },
      });

      assert(folder._tag === "Review");
      assert.deepEqual(folder.omitted, {
        count: 2,
        items: [
          { path: "Previous builds/node_modules", reason: "build folder" },
          { path: "Previous builds/Latest", reason: "symbolic link" },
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
