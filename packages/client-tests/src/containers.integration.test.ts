import { NodeServices } from "@effect/platform-node";
import { Effect, Stream, Option } from "effect";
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
          controlsContainers: true,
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
                  created: 1,
                  ports: [],
                  networks: [],
                  volumes: [],
                  health: null,
                },
              ],
              images: [],
              volumes: [],
              networks: [],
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
      assert.match(yield* control(), /Allow container control on the machine/);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
