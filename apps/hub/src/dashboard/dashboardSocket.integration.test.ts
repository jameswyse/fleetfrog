import { randomUUID } from "node:crypto";

import { Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { testCheckout } from "@fleetfrog/protocol/domain/testFleet";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { adminClient } from "../client/testFleetClient.ts";
import { execute, installation, installationWithMachine } from "../client/testInstallation.ts";
import { demoContainers } from "../demo/demoContainers.ts";
import { sessionLibrary } from "../history/testSessions.ts";

const openSocket = Effect.fnUntraced(function* (url: string, headers: Record<string, string>) {
  const address = new URL("/rpc", url);
  address.protocol = "ws:";

  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
      Layer.provide(Socket.layerWebSocket(address.href)),
      Layer.provide([
        Layer.succeed(Socket.WebSocketConstructor, (to) => new WebSocket(to, { headers })),
        RpcSerialization.layerJson,
      ]),
    ),
  );

  return yield* RpcClient.make(DashboardRpcs).pipe(Effect.provideContext(protocol));
});

const watchProjects = Effect.fnUntraced(function* (
  url: string,
  cookie: string,
  headers: Record<string, string> = {},
) {
  const socket = yield* openSocket(url, { cookie });

  const seen = yield* Queue.unbounded<{
    readonly names: ReadonlyArray<string>;
    readonly groups: ReadonlyArray<string>;
    readonly copies: number;
  }>();

  const watching = yield* socket.WatchProjects({}, { headers }).pipe(
    Stream.runForEach(({ projects, directory }) =>
      Queue.offer(seen, {
        names: projects.map(({ name }) => name),
        groups: directory?.groups.map(({ name }) => name) ?? [],
        copies: projects.flatMap(({ links }) => links.flatMap(({ copies }) => copies)).length,
      }),
    ),
    Effect.flip,
    Effect.forkScoped,
  );

  return { seen, ended: Fiber.join(watching).pipe(Effect.timeout("5 seconds")) };
});

for (const reason of ["sign-out", "demotion", "account removal"]) {
  test(
    "an active log read is cancelled on " + reason,
    liveEffect(() =>
      Effect.gen(function* () {
        const {
          hub,
          owner: cookie,
          machineId,
          next,
        } = yield* adminClient({
          reportsContainers: true,
          controlsContainers: true,
          readsContainerLogs: true,
          allowedTiers: ["containers", "container-control"],
        });

        const owner = yield* hub.signIn("other-admin");
        const asAdmin = { headers: { cookie: owner } };
        const reading = demoContainers("studio", hub.now);
        assert(reading._tag === "Ready");
        const first = reading.inventory.containers[0];
        assert(first);
        yield* hub.agent.ReportContainers({ reading }, hub.asMachine);
        const socket = yield* openSocket(hub.url, { cookie });

        const watching = yield* socket
          .WatchContainerLogs({ machine: machineId, container: first.id })
          .pipe(Stream.runHead, Effect.flip, Effect.forkScoped);

        const active = yield* next("ReadContainerLogs").pipe(Effect.timeout("5 seconds"));

        if (reason === "sign-out") {
          yield* hub.post("/auth/logout", cookie, {});
        } else {
          const users = yield* hub.dashboard
            .WatchUsers(undefined, asAdmin)
            .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

          const member = users.find((user) => user.displayName === "member");
          assert(member);

          if (reason === "demotion") {
            yield* hub.dashboard.UpdateUser(
              {
                userId: member.id,
                email: Email.make(member.email),
                displayName: member.displayName,
                role: "user",
              },
              asAdmin,
            );
          } else {
            yield* hub.dashboard.DeleteUser({ userId: member.id }, asAdmin);
          }
        }

        const ended = yield* Fiber.join(watching).pipe(Effect.timeout("5 seconds"));
        assert.equal(ended._tag, "RpcClientError");
        const cancel = yield* next("CancelContainerLogs").pipe(Effect.timeout("5 seconds"));
        assert.equal(cancel.requestId, active.requestId);
      }),
    ),
  );
}

const orchard = () => ({ projectId: randomUUID(), commandId: randomUUID() });

test(
  "the dashboard's socket shows projects and groups saved over HTTP, to their owner only",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const client = yield* makeClient({ url, headers: { cookie } });
      const owner = yield* watchProjects(url, cookie);
      const otherCookie = yield* signIn("other");
      const other = yield* watchProjects(url, otherCookie);
      const nothing = { names: [], groups: [], copies: 0 };
      assert.deepEqual(yield* Queue.take(owner.seen), nothing);
      assert.deepEqual(yield* Queue.take(other.seen), nothing);

      yield* execute(client, { _tag: "Create", ...orchard(), name: "Orchard" });
      assert.deepEqual(yield* Queue.take(owner.seen), { ...nothing, names: ["Orchard"] });

      yield* client("SaveGroup", {
        group: { id: randomUUID(), name: "Garden", icon: "flower", color: "green" },
        projects: [],
      });
      assert.deepEqual(yield* Queue.take(owner.seen), {
        ...nothing,
        names: ["Orchard"],
        groups: ["Garden"],
      });

      const otherClient = yield* makeClient({ url, headers: { cookie: otherCookie } });
      yield* execute(otherClient, { _tag: "Create", ...orchard(), name: "Meadow" });
      assert.deepEqual(yield* Queue.take(other.seen), { ...nothing, names: ["Meadow"] });
    }),
  ),
);

test(
  "a page left open after someone else signs in can't watch their projects",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url } = yield* installation;
      const cookie = yield* signIn("other");

      const { ended } = yield* watchProjects(url, cookie, {
        "x-fleetfrog-owner": randomUUID(),
      });

      assert.equal((yield* ended)._tag, "Denied");
    }),
  ),
);

test(
  "a client's token can't open the dashboard's socket",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, url } = yield* installation;
      const { env } = yield* grant(yield* signIn("owner"), "read");

      const socket = yield* openSocket(url, {
        authorization: `Bearer ${env.FLEETFROG_TOKEN}`,
      });

      const refused = yield* Effect.flip(Stream.runHead(socket.WatchProjects({})));
      assert.equal(refused._tag, "RpcClientError");
    }),
  ),
);

test(
  "signing out ends an open watch before the next change reaches it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, post, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const { client } = yield* grant(cookie, "edit");
      const { seen, ended } = yield* watchProjects(url, cookie);
      yield* Queue.take(seen);

      yield* post("/auth/logout", cookie, {});
      yield* execute(client, { _tag: "Create", ...orchard(), name: "Orchard" });

      assert.equal((yield* ended)._tag, "RpcClientError");
      assert.equal(yield* Queue.size(seen), 0);
    }),
  ),
);

test(
  "an admin made a user stops seeing archived copies, and must sign in again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, scan, sessions, dashboard, url } = yield* installationWithMachine;
      const owner = yield* signIn("owner");
      const cookie = yield* signIn("gardener");
      const client = yield* makeClient({ url, headers: { cookie } });
      const { projectId, commandId } = orchard();
      yield* scan("orchard", "Archive");
      yield* execute(client, { _tag: "Create", projectId, commandId, name: "Orchard" });
      yield* execute(client, {
        _tag: "Link",
        projectId,
        commandId: randomUUID(),
        linkId: randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const before = yield* watchProjects(url, cookie);
      assert.equal((yield* Queue.take(before.seen)).copies, 1);

      const email = Email.make("gardener@example.test");

      const [gardener] = yield* dashboard
        .WatchUsers(undefined, { headers: { cookie: owner } })
        .pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.map((all) => all.filter((user) => user.email === email)),
        );

      assert(gardener);
      yield* dashboard.UpdateUser(
        { userId: gardener.id, email, displayName: gardener.displayName, role: "user" },
        { headers: { cookie: owner } },
      );
      assert.equal((yield* before.ended)._tag, "RpcClientError");

      const refused = yield* watchProjects(url, cookie);
      assert.equal((yield* refused.ended)._tag, "RpcClientError");

      const again = `${sessions.cookie}=${yield* sessions.start(gardener.id)}`;
      const after = yield* watchProjects(url, again);
      assert.equal((yield* Queue.take(after.seen)).copies, 0);
    }),
  ),
);

test(
  "Local work binds folder sessions to the account the tab opened and shows its inferred thread title",
  liveEffect(() =>
    Effect.gen(function* () {
      const { account, owner, record, machineId, checkouts, feed, sql, url, signIn, users } =
        yield* sessionLibrary;

      const [session] = yield* record([{ machine: machineId, at: "2026-10-05T00:00:00Z" }]);
      assert(session);
      yield* sql`insert into history_threads (owner, thread, session, current, inferred, title)
        values (${account}, 't3-code:orchard', ${session}, true, true, 'Prune the orchard')`;
      const none = { items: [], total: 0 };
      yield* checkouts.replace({
        machineId,
        checkouts: [
          {
            ...testCheckout("/pond", { _tag: "Remote", host: "example.test", path: "pond" }),
            status: {
              _tag: "Read",
              git: {
                head: { _tag: "Branch", name: "work", upstream: null },
                operation: null,
                lastCommit: null,
                changed: none,
                untracked: none,
                stashes: none,
                branches: none,
                defaultBranch: "main",
                deletedBranches: none,
                droppedStashes: none,
                worktrees: [],
                lastFetchedAt: null,
              },
            },
          },
        ],
      });
      yield* feed.invalidate;
      const headers = { "x-fleetfrog-owner": account };
      const input = { query: "", machine: null, filter: null, repositories: null, page: 0 };
      const socket = yield* openSocket(url, { cookie: owner });
      const page = yield* Stream.runHead(socket.WatchLocalWork(input, { headers }));
      assert.equal(Option.getOrThrow(page).rows[0]?.lastSession?.title, "Prune the orchard");

      const other = yield* openSocket(url, { cookie: yield* signIn("other") });
      const member = Option.getOrThrow(yield* users.findByEmail(Email.make("other@example.test")));

      const visible = yield* Stream.runHead(
        other.WatchLocalWork(input, {
          headers: { "x-fleetfrog-owner": member.id },
        }),
      );

      assert.equal(Option.getOrThrow(visible).rows[0]?.lastSession, null);

      const wrongAccount = yield* Effect.flip(
        other.SetPreferences({ patch: { repositoryView: "grid" } }, { headers }),
      );

      assert.equal(wrongAccount._tag, "NotSignedIn");

      const saved = yield* other.SetPreferences(
        { patch: { colorScheme: "dark" } },
        { headers: { "x-fleetfrog-owner": member.id } },
      );

      assert.equal(saved.repositoryView, "local-work");

      const refused = yield* Effect.flip(Stream.runHead(other.WatchLocalWork(input, { headers })));
      assert.equal(refused._tag, "NotSignedIn");
    }),
  ),
);

test(
  "a Mac's menu opens the dashboard at the address its owner last used",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url, agent, asMachine, sql, machineId } = yield* installationWithMachine;
      const { origin } = new URL(url);
      const owner = yield* signIn("owner");
      yield* sql`update machines set owner=(select id from users where display_name='owner'), has_sessions=false
        where id=${machineId}`;

      const visit = Effect.fnUntraced(function* (headers: Record<string, string>) {
        const socket = yield* openSocket(url, headers);
        yield* socket.WatchProjects({}).pipe(Stream.runHead);

        return (yield* agent.ReadMenuBar({ refresh: false }, asMachine)).dashboard;
      });

      assert.equal(yield* visit({ cookie: yield* signIn("other"), origin }), null);
      assert.equal(yield* visit({ cookie: owner }), null);
      assert.equal(yield* visit({ cookie: owner, origin: `${origin}/projects?from=menu` }), origin);
    }),
  ),
);
