import { DateTime, Effect, Layer, Redacted, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { logProblem, logProblems } from "@fleetfrog/protocol/domain/containerLogs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live, machine, offline, takeRequest } from "../fleet/testFleet.ts";
import { ContainersPage } from "./ContainersPage.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const search = HtmlLocator.role("searchbox", { name: "Find in logs" });

const openLogs = Effect.gen(function* () {
  const { sent, write, hub, state } = yield* controlledHub;
  const now = yield* DateTime.now;

  const connect = (status: "online" | "offline" | "revoked") =>
    SubscriptionRef.set(
      state,
      live({
        ...fleet,
        machines: [
          {
            ...machine,
            connection:
              status === "offline"
                ? offline.connection
                : {
                    _tag: "Online",
                    since: now,
                    capabilities: {
                      allowedTiers:
                        status === "revoked" ? ["containers"] : ["containers", "container-control"],
                      controlsContainers: true,
                      readsContainerLogs: true,
                      reportsContainers: true,
                      updatesItself: true,
                      policyReadable: true,
                    },
                  },
          },
        ],
      }),
    ).pipe(Effect.andThen(TestHost.settle));

  yield* connect("online");

  const play = yield* HtmlPlay.make(ContainersPage, {
    route: AppRoute.Containers({
      search: { kind: "containers", on: machine.id, item: "web", logs: "panel" },
    }),
    admin: true,
  }).pipe(Effect.provide(yield* Layer.build(hub)));

  const watch = yield* takeRequest(sent, "WatchContainers");
  yield* write({
    _tag: "Chunk",
    clientId: 0,
    requestId: watch.id,
    values: [
      [
        {
          machineId: machine.id,
          status: "Ready",
          sampledAt: now,
          inventory: {
            images: [],
            networks: [],
            volumes: [],
            containers: [
              {
                id: "web",
                name: "web",
                image: "demo",
                imageId: "one",
                created: 1,
                state: "running",
                health: null,
                project: null,
                service: null,
                ports: [],
                volumes: [],
                networks: [],
              },
            ],
          },
        },
      ],
    ],
  });
  yield* TestHost.settle;
  const { host } = yield* TestHost.TestHost;
  const viewer = () => host.mounts().find(({ mount }) => mount.name === "ContainerLogs");
  let n = 0;

  const page = Effect.fnUntraced(function* (
    length: number,
    running: boolean = true,
    limited: boolean = false,
    text?: string,
  ) {
    const current = viewer();
    assert(current);

    const entries = Array.from({ length }, () => ({
      at: new Date(++n * 1000).toISOString(),
      text: text ?? "line " + String(n),
      stderr: false,
    }));

    current.answer({
      _tag: "Received",
      earlier: false,
      page: { entries: Redacted.make(entries), running, limited, problem: null },
    });
    yield* TestHost.settle;
  });

  return { play, connect, page, viewer };
});

test(
  "jumping back to stopped output keeps earlier lines available",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page } = yield* openLogs;
      yield* page(3, false, true);
      yield* play.expect(button("Load earlier lines")).toExist();
      yield* play.type(search, "line");
      yield* play.click(button("Jump to latest"));
      yield* page(0, false);
      yield* play.expect(button("Load earlier lines")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the marker for skipped output lasts until the gap leaves the buffer",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page } = yield* openLogs;
      yield* page(2);
      yield* page(1, true, true);
      const warning = Locator.text("Some output was shortened.");
      yield* play.expect(warning).toExist();
      yield* page(1);
      yield* play.expect(warning).toExist();

      for (let i = 0; i < 5; i++) {
        yield* page(7, true, false, "x".repeat(32000));
      }

      yield* play.expect(warning).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "offline logs keep a paused search until access is withdrawn",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page, connect, viewer } = yield* openLogs;
      yield* page(3, true, true);
      yield* play.type(search, "line");
      yield* play.click(button("Next match"));
      const match = Locator.text("2 of 3");
      yield* play.expect(match).toExist();
      yield* connect("offline");
      yield* play.expect(match).toExist();
      yield* play.expect(button("Load earlier lines")).toHaveAttribute("disabled", "");
      assert.match(viewer()?.mount.args, { active: false });
      yield* connect("online");
      yield* play.expect(match).toExist();
      assert.match(viewer()?.mount.args, { active: false });
      yield* connect("revoked");
      yield* play.expect(search).toBeAbsent();
      assert.equal(viewer(), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "live logs stop reading offline, resume on reconnect and clear on denial",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page, connect, viewer } = yield* openLogs;
      yield* page(1);
      const line = Locator.text("line 1", { exact: true });
      yield* play.expect(line).toExist();
      yield* connect("offline");
      assert.match(viewer()?.mount.args, { active: false });
      yield* play.expect(line).toExist();
      yield* connect("online");
      assert.match(viewer()?.mount.args, { active: true });
      const current = viewer();
      assert(current);
      current.answer({ _tag: "Received", earlier: false, page: logProblem("Interrupted") });
      yield* TestHost.settle;
      assert.match(viewer()?.mount.args, { active: true });
      yield* page(0);
      yield* play.expect(Locator.text(logProblems.Interrupted)).toBeAbsent();
      current.answer({ _tag: "Received", earlier: false, page: logProblem("Denied") });
      yield* TestHost.settle;
      yield* play.expect(line).toBeAbsent();
      assert.match(viewer()?.mount.args, { active: false });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "earlier lines fill the gap at the start of a limited page",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page, viewer } = yield* openLogs;
      yield* page(2, true, true);
      yield* play.click(button("Load earlier lines"));
      const mount = viewer();
      assert(mount);
      mount.answer({
        _tag: "Received",
        earlier: true,
        page: {
          entries: Redacted.make([
            { at: "1970-01-01T00:00:00.000Z", text: "before", stderr: false },
          ]),
          limited: false,
          running: true,
          problem: null,
        },
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("before")).toExist();
      yield* play.expect(Locator.text("Some output was shortened.")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an offline log link shows why it is waiting, and pausing stops reconnecting",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page, viewer, connect } = yield* openLogs;
      yield* connect("offline");
      yield* play.expect(Locator.text("Loading logs…")).toBeAbsent();
      yield* play.expect(Locator.text("Machine offline.")).toExist();
      yield* connect("online");
      yield* page(1);
      const current = viewer();
      assert(current);
      current.answer({ _tag: "Received", earlier: false, page: logProblem("Interrupted") });
      yield* TestHost.settle;
      yield* play.type(search, "line");
      yield* play.expect(button("Jump to latest")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a burst after an empty log offers earlier lines",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, page } = yield* openLogs;
      yield* page(0);
      yield* page(2, true, true);
      yield* play.expect(button("Load earlier lines")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
