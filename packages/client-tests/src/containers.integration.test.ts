import { NodeServices } from "@effect/platform-node";
import { DateTime, Effect, Stream, Option, Redacted, Fiber } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess } from "./testCli.ts";

test(
  "containers list requires separate access and filters by machine and Compose project",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { machineId } = hub;
      const owner = yield* hub.signIn("owner");
      const { id, env } = yield* hub.grant(owner, "read");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const read = (project: string) =>
        spawner.string(
          cliProcess(
            ["containers", "list", "--machine", machineId, "--compose-project", project, "--json"],
            { env },
          ),
          { includeStderr: true },
        );

      const commands = yield* hub.agents.connect({
        machineId,
        capabilities: {
          reportsContainers: true,
          checksContainerUpdates: true,
          updatesServices: true,
          controlsContainers: true,
          readsContainerLogs: true,
          cleansContainers: true,
          allowedTiers: ["containers"],
          updatesItself: false,
          policyReadable: true,
        },
      });

      assert.match(Option.getOrThrow(yield* Stream.runHead(commands)), {
        _tag: "Configure",
        watchingContainers: false,
      });
      yield* hub.agent.ReportContainers(
        {
          reading: {
            _tag: "Ready",
            inventory: {
              containers: [
                {
                  id: "web",
                  name: "photos-web",
                  project: "photos",
                  service: "web",
                  state: "running",
                  imageId: "i",
                  image: "web:1",
                  update: {
                    status: "available",
                    checkedAt: DateTime.makeUnsafe(0),
                    managedBy: "Watchtower",
                  },
                  created: 1,
                  ports: [],
                  networks: [],
                  volumes: [],
                  health: null,
                },
              ],
              images: [],
              volumes: [],
              networks: [
                { id: "old", name: "photos_old", driver: "bridge" },
                { id: "cache", name: "photos_cache", driver: "bridge" },
              ],
            },
          },
        },
        hub.asMachine,
      );
      assert.match(yield* read("photos"), /doesn't have access/);
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        label: "CLI",
        projects: "all",
        containersRead: true,
        historyRead: false,
      });
      assert.match(JSON.parse(yield* read("photos")), {
        kind: "containers",
        items: [{ machineId, name: "photos-web", status: "running" }],
      });
      assert.match(JSON.parse(yield* read("garden")), { items: [] });

      const control = () =>
        spawner.string(
          cliProcess(
            [
              "containers",
              "control",
              "restart",
              "--machine",
              machineId,
              "--container",
              "web",
              "--json",
            ],
            { env },
          ),
          { includeStderr: true },
        );

      const check = () =>
        spawner.string(cliProcess(["containers", "check-updates", machineId, "--json"], { env }), {
          includeStderr: true,
        });

      assert.match(yield* check(), /doesn't have access/);
      assert.match(yield* control(), /doesn't have access/);
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 2,
        label: "CLI",
        projects: "all",
        containersRead: true,
        containerControl: true,
        historyRead: false,
      });
      assert.match(yield* control(), /Turn on “Control containers” on the machine/);
      yield* hub.agent.Advertise(
        {
          capabilities: {
            reportsContainers: true,
            checksContainerUpdates: true,
            controlsContainers: true,
            readsContainerLogs: true,
            cleansContainers: true,
            allowedTiers: ["containers", "container-control", "container-cleanup"],
            updatesItself: false,
            policyReadable: true,
          },
        },
        hub.asMachine,
      );
      assert.match(JSON.parse(yield* check()), { requested: true });

      const updates = yield* spawner.string(
        cliProcess(["containers", "list", "--status", "update"], { env }),
      );

      assert.match(JSON.parse(updates), {
        items: [{ container: { update: { status: "available", managedBy: "Watchtower" } } }],
      });

      const managed = yield* spawner.string(
        cliProcess(
          ["containers", "update", "--machine", machineId, "--container", "web", "--json"],
          { env },
        ),
        { includeStderr: true },
      );

      assert.match(managed, /Use Watchtower/);

      const restarting = yield* control().pipe(Effect.forkScoped);

      const restart = Option.getOrThrow(
        yield* commands.pipe(
          Stream.filter((command) => command._tag === "ControlContainers"),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        ),
      );

      const problem =
        "FleetFrog couldn't confirm what changed. Check the containers before trying again.";

      yield* hub.agent.ReportContainerControl(
        { requestId: restart.requestId, result: { changed: [], problem } },
        hub.asMachine,
      );
      assert.match(yield* Fiber.join(restarting), /Check the containers before trying again/);
      const at = "2026-01-01T00:00:00.000000001Z";

      const logs = yield* spawner
        .string(
          cliProcess(
            [
              "containers",
              "logs",
              "--machine",
              machineId,
              "--container",
              "web",
              "--lines",
              "100",
              "--since",
              at,
              "--json",
            ],
            { env },
          ),
        )
        .pipe(Effect.forkScoped);

      const request = Option.getOrThrow(
        yield* commands.pipe(
          Stream.filter((c) => c._tag === "ReadContainerLogs"),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        ),
      );

      assert.match(request.window, { lines: 100, since: at, container: "web" });

      const entries = [
        { at, stderr: false, text: "KEY=orchard_sample_27" },
        { at, stderr: true, text: "Authorization: Bearer orchard_sample_29" },
        { at, stderr: false, text: "https://user:orchard_sample_30@example.test/path" },
      ];

      yield* hub.agent.ReportContainerLogs(
        {
          requestId: request.requestId,
          page: { entries: Redacted.make(entries), limited: false, problem: null, running: true },
        },
        hub.asMachine,
      );
      assert.match(JSON.parse(yield* Fiber.join(logs)), { entries });

      const cleanup = () =>
        spawner.string(
          cliProcess(
            [
              "containers",
              "cleanup",
              "--machine",
              machineId,
              "--kind",
              "networks",
              "--ids",
              "old,cache",
              "--json",
            ],
            { env },
          ),
          { includeStderr: true },
        );

      assert.match(yield* cleanup(), /doesn't have access/);
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 3,
        label: "CLI",
        projects: "all",
        containersRead: true,
        containerCleanup: true,
        historyRead: false,
      });
      assert.match(JSON.parse(yield* cleanup()), {
        applied: "ApprovalRequested",
        result: { state: "Waiting", link: /\/approve\// },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
