import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { displayedMachineIcon } from "../icons/dashboardIcons.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { MachineImageRoute } from "./machineImageRoute.ts";
import { MachineStore } from "./machineStore.ts";

const png = (pixel: number) => Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, pixel);

test(
  "a machine's picture is served until another icon replaces it",
  liveEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const http = yield* HttpRouter.toHttpEffect(MachineImageRoute);
      const machineId = MachineId.make(randomUUID());
      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: "hash",
        info: {
          hostname: "studio",
          prettyName: null,
          platform: "linux",
          homeDirectory: "/home/dev",
          agentVersion: "1.0.0",
          agentRuntime: "rust",
          githubCli: { _tag: "Unavailable", reason: "" },
          system: null,
        },
        discoveryRoots: [],
        pairedAt: yield* DateTime.now,
      });

      const upload = Effect.fnUntraced(function* (data: Uint8Array) {
        yield* machines.setIcon({
          machineId,
          icon: { _tag: "Upload", image: { mediaType: "image/png", data } },
        });

        const { customIcon } = yield* machines.find(machineId);
        assert(customIcon?._tag === "Image");

        return customIcon.id;
      });

      const get = (id: string) =>
        http.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request(`http://hub/machine-icons/${id}`)),
          ),
          Effect.map((response) => HttpServerResponse.toWeb(response)),
        );

      const device = displayedMachineIcon({ _tag: "Device", name: "apple-tv" });
      assert(device?._tag === "Image");
      const picture = yield* get(device.id);
      const bytes = yield* Effect.promise(() => picture.arrayBuffer());

      assert.equal(picture.headers.get("content-type"), "image/png");
      assert.equal(device.id, "device:apple-tv");
      assert.equal(new DataView(bytes).getUint32(16), 64);
      assert.equal(new DataView(bytes).getUint32(20), 64);
      assert.equal((yield* get("device:missing")).status, 404);

      const first = yield* upload(png(1));
      const served = yield* get(first);
      assert.equal(served.headers.get("content-type"), "image/png");
      assert.deepEqual(new Uint8Array(yield* Effect.promise(() => served.arrayBuffer())), png(1));

      const second = yield* upload(png(2));
      assert.equal((yield* get(first)).status, 404);
      assert.equal((yield* get(second)).status, 200);

      yield* machines.setIcon({ machineId, icon: { _tag: "Device", name: "nas-4" } });
      assert.equal((yield* get(second)).status, 404);
      assert.deepEqual((yield* machines.find(machineId)).customIcon, {
        _tag: "Device",
        name: "nas-4",
      });
    }).pipe(Effect.scoped, Effect.provide(MachineStore.layer.pipe(Layer.provide(TestDatabase)))),
  ),
);
